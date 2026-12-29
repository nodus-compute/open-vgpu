"""Submit and monitor jobs on the Nodus platform directly from open-vgpu.

Lets teams running open-vgpu locally burst overflow training or inference
jobs to Nodus from the same CLI, and flip idle-capacity sharing on/off with one
command (`open-vgpu share on --token nodus_et_...`).
"""
from __future__ import annotations

import errno
import json
import os
import stat
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .crypto import (
    atomic_write_0600,
    ensure_secure_dir,
    load_or_create_host_master_key,
    open_secret_envelope,
    seal_secret_envelope,
)
from .errors import Error
from .extension import DEFAULT_EXTENSION_SOCKET, prepare_connect, probe_extension
from .license import resolve_entitlement
from .net_client import (
    _DenyAllRedirects as _NoRedirect,
    build_hardened_opener,
    validate_endpoint_url,
    validate_namespace,
)

DEFAULT_API_URL = "https://api.nodus-compute.ai"
PLATFORM_AUTH_PURPOSE = "platform_auth.api_key.v1"


def _read_private_json(path: Path, *, error_code: str) -> dict[str, Any]:
    if path.is_symlink():
        raise Error(error_code, f"refusing symlinked path {path}", 400)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(path), flags)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error(error_code, f"refusing symlinked path {path}", 400) from None
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise Error(error_code, f"{path} must be a regular file", 400)
        if info.st_uid not in {0, os.geteuid()}:
            raise Error(error_code, f"{path} is owned by unexpected UID {info.st_uid}", 400)
        raw = os.read(fd, 131072).decode("utf-8")
    finally:
        os.close(fd)
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise Error(error_code, f"invalid JSON in {path}: {exc}", 400) from None
    if not isinstance(data, dict):
        raise Error(error_code, f"{path} must contain a JSON object", 400)
    return data


class PlatformClient:
    """Zero-dependency HTTPS client for submitting jobs to Nodus from local open-vgpu."""

    def __init__(self, state_dir: Path, *, allow_loopback_http: bool = False):
        self.state_dir = ensure_secure_dir(Path(state_dir))
        self.allow_loopback_http = bool(allow_loopback_http)
        self.auth_path = self.state_dir / "platform-auth.json"
        self.share_path = self.state_dir / "share-state.json"

    def login(self, *, api_key: str, api_url: str = DEFAULT_API_URL, namespace: str = "default") -> dict[str, Any]:
        credential = api_key.strip()
        if len(credential) < 16:
            raise Error("invalid_api_key", "API key appears too short", 400)
        clean_url = validate_endpoint_url(
            api_url,
            allow_loopback_http=self.allow_loopback_http,
            cleartext_error_code="invalid_api_url",
            invalid_error_code="invalid_api_url",
        )
        clean_ns = validate_namespace(namespace.strip() or "default")
        if self.auth_path.is_symlink():
            raise Error("insecure_auth_file", "refusing symlinked auth path", 400)
        ensure_secure_dir(self.state_dir)

        master_key = load_or_create_host_master_key(self.state_dir)
        api_key_envelope = seal_secret_envelope(
            credential.encode("utf-8"),
            purpose=PLATFORM_AUTH_PURPOSE,
            master_key=master_key,
        )
        cfg = {
            "api_url": clean_url,
            "namespace": clean_ns,
            "api_key_envelope": api_key_envelope,
            "saved_at": time.time(),
        }
        atomic_write_0600(
            self.auth_path,
            (json.dumps(cfg, indent=2, sort_keys=True) + "\n").encode("utf-8"),
            secure_parent=True,
            error_code="insecure_auth_file",
        )
        return {
            "logged_in": True,
            "api_url": clean_url,
            "namespace": clean_ns,
            "auth_file": str(self.auth_path),
        }

    def _load_auth(self) -> dict[str, Any]:
        if self.auth_path.is_symlink():
            raise Error("insecure_auth_file", "refusing symlinked auth path", 400)
        env_token = os.environ.get("NODUS_API_KEY", "").strip()
        if env_token and not self.auth_path.exists():
            raw_url = os.environ.get("NODUS_API_URL", DEFAULT_API_URL)
            raw_ns = os.environ.get("NODUS_NAMESPACE", "default").strip() or "default"
            clean_url = validate_endpoint_url(
                raw_url,
                allow_loopback_http=self.allow_loopback_http,
            )
            clean_ns = validate_namespace(raw_ns)
            return {
                "api_url": clean_url,
                "namespace": clean_ns,
                "api_key": env_token,
            }
        if not self.auth_path.exists():
            raise Error("not_logged_in", "run `open-vgpu login --api-key <key>` or set NODUS_API_KEY first", 401)

        data = _read_private_json(self.auth_path, error_code="insecure_auth_file")
        st = os.lstat(self.auth_path)
        if stat.S_IMODE(st.st_mode) & 0o077:
            raise Error("insecure_auth_file", "platform-auth.json must have 0600 permissions", 503)

        clean_url = validate_endpoint_url(
            str(data.get("api_url") or DEFAULT_API_URL),
            allow_loopback_http=self.allow_loopback_http,
        )
        clean_ns = validate_namespace(str(data.get("namespace") or "default").strip() or "default")

        envelope = data.get("api_key_envelope")
        if isinstance(envelope, dict):
            master_key = load_or_create_host_master_key(self.state_dir)
            secret_bytes = open_secret_envelope(
                envelope,
                expected_purpose=PLATFORM_AUTH_PURPOSE,
                master_key=master_key,
            )
            credential = secret_bytes.decode("utf-8").strip()
        else:
            # Backward-compatible loading for pre-v0.4.0 plaintext platform-auth.json files.
            credential = str(data.get("api_key") or "").strip()

        if len(credential) < 16:
            raise Error("invalid_api_key", "stored API key is invalid or empty", 401)

        return {
            "api_url": clean_url,
            "namespace": clean_ns,
            "api_key": credential,
        }

    def build_job_manifest(
        self,
        *,
        name: str,
        image: str,
        command: list[str],
        gpu_type: str = "a100",
        gpu_count: int = 1,
        namespace: str = "default",
        interruptible: bool = False,
    ) -> dict[str, Any]:
        if not name or not image or not command:
            raise Error("invalid_job", "job requires name, image, and command", 400)
        if isinstance(gpu_count, bool) or not isinstance(gpu_count, int) or gpu_count < 1 or gpu_count > 64:
            raise Error("invalid_job", "gpu_count must be between 1 and 64", 400)
        clean_ns = validate_namespace(namespace)
        return {
            "apiVersion": "nodus.dev/v1",
            "kind": "Job",
            "metadata": {"name": name, "namespace": clean_ns},
            "spec": {
                "image": image,
                "command": command,
                "resources": {"accelerator": gpu_type, "count": gpu_count},
                "placement": {"interruptible": "Prefer" if interruptible else "Never"},
            },
        }

    def submit_job(
        self,
        *,
        name: str,
        image: str,
        command: list[str],
        gpu_type: str = "a100",
        gpu_count: int = 1,
        interruptible: bool = False,
        dry_run: bool = False,
        opener: Any = None,
    ) -> dict[str, Any]:
        if dry_run:
            ns = "default"
            if self.auth_path.exists() and not self.auth_path.is_symlink():
                ns = str(_read_private_json(self.auth_path, error_code="insecure_auth_file").get("namespace") or "default")
            manifest = self.build_job_manifest(
                name=name,
                image=image,
                command=command,
                gpu_type=gpu_type,
                gpu_count=gpu_count,
                namespace=validate_namespace(ns),
                interruptible=interruptible,
            )
            return {"dry_run": True, "manifest": manifest}

        auth = self._load_auth()
        manifest = self.build_job_manifest(
            name=name,
            image=image,
            command=command,
            gpu_type=gpu_type,
            gpu_count=gpu_count,
            namespace=auth["namespace"],
            interruptible=interruptible,
        )
        url = f"{auth['api_url']}/apis/nodus.dev/v1/namespaces/{auth['namespace']}/jobs"
        req = urllib.request.Request(
            url,
            data=json.dumps(manifest).encode("utf-8"),
            headers={
                "Authorization": f"Bearer {auth['api_key']}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        http_opener = opener if opener is not None else build_hardened_opener()
        try:
            with http_opener.open(req, timeout=15) as resp:
                raw = resp.read(1024 * 1024)
                return {"submitted": True, "status": resp.status, "job": json.loads(raw.decode("utf-8"))}
        except Error:
            raise
        except urllib.error.HTTPError as exc:
            body = exc.read(4096).decode("utf-8", errors="replace")
            raise Error("platform_submit_failed", f"platform returned HTTP {exc.code}: {body}", exc.code) from None
        except Exception as exc:
            raise Error("platform_unreachable", f"failed to reach Nodus platform: {exc}", 502) from None

    def list_jobs(self, *, opener: Any = None) -> dict[str, Any]:
        auth = self._load_auth()
        url = f"{auth['api_url']}/apis/nodus.dev/v1/namespaces/{auth['namespace']}/jobs"
        req = urllib.request.Request(
            url,
            headers={"Authorization": f"Bearer {auth['api_key']}", "Accept": "application/json"},
            method="GET",
        )
        http_opener = opener if opener is not None else build_hardened_opener()
        try:
            with http_opener.open(req, timeout=15) as resp:
                return json.loads(resp.read(1024 * 1024).decode("utf-8"))
        except Error:
            raise
        except urllib.error.HTTPError as exc:
            body = exc.read(4096).decode("utf-8", errors="replace")
            raise Error("platform_list_failed", f"platform returned HTTP {exc.code}: {body}", exc.code) from None
        except Exception as exc:
            raise Error("platform_unreachable", f"failed to list jobs: {exc}", 502) from None

    def share_on(
        self,
        *,
        enrollment_token: str | None = None,
        platform_url: str = DEFAULT_API_URL,
        extension_socket: str = DEFAULT_EXTENSION_SOCKET,
    ) -> dict[str, Any]:
        """One-command switch to turn ON idle-capacity demand routing via Nodus Fabric."""
        connect_path = self.state_dir / "connect.json"
        handoff = None
        if enrollment_token:
            handoff = prepare_connect(
                self.state_dir,
                enrollment_token=enrollment_token,
                platform_url=platform_url,
                share_idle=True,
            )
        elif not connect_path.exists() or connect_path.is_symlink():
            raise Error(
                "enrollment_required",
                "pass --token nodus_et_... (from console.nodus-compute.ai) the first time you turn on idle sharing",
                400,
            )
        ext = probe_extension(extension_socket)
        state = {
            "sharing_enabled": True,
            "updated_at": time.time(),
            "fabric_installed": bool(ext.get("installed")),
            "fabric_healthy": bool(ext.get("healthy")),
            "connect": handoff or _read_private_json(connect_path, error_code="insecure_connect_file"),
        }
        atomic_write_0600(
            self.share_path,
            (json.dumps(state, indent=2, sort_keys=True) + "\n").encode("utf-8"),
            secure_parent=True,
            error_code="insecure_share_file",
        )
        return state

    def share_off(self) -> dict[str, Any]:
        state = {"sharing_enabled": False, "updated_at": time.time()}
        atomic_write_0600(
            self.share_path,
            (json.dumps(state, indent=2, sort_keys=True) + "\n").encode("utf-8"),
            secure_parent=True,
            error_code="insecure_share_file",
        )
        return state

    def share_status(self, *, extension_socket: str = DEFAULT_EXTENSION_SOCKET) -> dict[str, Any]:
        if self.share_path.is_symlink():
            raise Error("insecure_share_file", "refusing symlinked share-state.json", 503)
        saved = (
            _read_private_json(self.share_path, error_code="insecure_share_file")
            if self.share_path.exists()
            else {"sharing_enabled": False}
        )
        ext = probe_extension(extension_socket)
        entitlement = resolve_entitlement(self.state_dir)
        return {**saved, "extension": ext, "entitlement": entitlement}
