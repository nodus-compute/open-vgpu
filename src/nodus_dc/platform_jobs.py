"""Submit and monitor jobs on the Nodus platform directly from open-source Nodus GPU.

Lets teams running open-source Nodus GPU locally burst overflow training or inference
jobs to Nodus Cloud from the same CLI, and flip idle-capacity sharing on/off with one
command (`nodus-gpu share on --token nodus_et_...`).
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .errors import Error
from .extension import DEFAULT_EXTENSION_SOCKET, prepare_connect, probe_extension
from .license import resolve_entitlement

DEFAULT_API_URL = "https://api.nodus-compute.ai"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise Error("redirect_blocked", "platform API redirects are not followed", 502)


class PlatformClient:
    """Zero-dependency HTTPS client for submitting jobs to Nodus from local nodus-gpu."""

    def __init__(self, state_dir: Path):
        self.state_dir = Path(state_dir)
        self.state_dir.mkdir(parents=True, exist_ok=True)
        self.auth_path = self.state_dir / "platform-auth.json"
        self.share_path = self.state_dir / "share-state.json"

    def login(self, *, api_key: str, api_url: str = DEFAULT_API_URL, namespace: str = "default") -> dict[str, Any]:
        key = api_key.strip()
        if len(key) < 16:
            raise Error("invalid_api_key", "API key appears too short", 400)
        parsed = urlparse(api_url)
        if parsed.scheme != "https" or not parsed.netloc:
            raise Error("invalid_api_url", "api_url must be a valid https:// URL", 400)
        cfg = {
            "api_url": api_url.rstrip("/"),
            "namespace": namespace.strip() or "default",
            "api_key": key,
            "saved_at": time.time(),
        }
        tmp = self.auth_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg, indent=2, sort_keys=True))
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.auth_path)
        return {"logged_in": True, "api_url": cfg["api_url"], "namespace": cfg["namespace"], "auth_file": str(self.auth_path)}

    def _load_auth(self) -> dict[str, Any]:
        if not self.auth_path.is_file():
            raise Error("not_logged_in", "run `nodus-gpu login --api-key <key>` first", 401)
        return json.loads(self.auth_path.read_text())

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
        if gpu_count < 1 or gpu_count > 64:
            raise Error("invalid_job", "gpu_count must be between 1 and 64", 400)
        return {
            "apiVersion": "nodus.dev/v1",
            "kind": "Job",
            "metadata": {"name": name, "namespace": namespace},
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
            if self.auth_path.is_file():
                ns = json.loads(self.auth_path.read_text()).get("namespace", "default")
            manifest = self.build_job_manifest(
                name=name, image=image, command=command, gpu_type=gpu_type,
                gpu_count=gpu_count, namespace=ns, interruptible=interruptible,
            )
            return {"dry_run": True, "manifest": manifest}

        auth = self._load_auth()
        manifest = self.build_job_manifest(
            name=name, image=image, command=command, gpu_type=gpu_type,
            gpu_count=gpu_count, namespace=auth["namespace"], interruptible=interruptible,
        )
        url = f"{auth['api_url']}/apis/nodus.dev/v1/namespaces/{auth['namespace']}/jobs"
        req = urllib.request.Request(
            url,
            data=json.dumps(manifest).encode(),
            headers={
                "Authorization": f"Bearer {auth['api_key']}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        http_opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
        try:
            with http_opener.open(req, timeout=15) as resp:
                raw = resp.read(1024 * 1024)
                return {"submitted": True, "status": resp.status, "job": json.loads(raw.decode())}
        except urllib.error.HTTPError as exc:
            body = exc.read(4096).decode(errors="replace")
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
        http_opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
        try:
            with http_opener.open(req, timeout=15) as resp:
                return json.loads(resp.read(1024 * 1024).decode())
        except Exception as exc:
            raise Error("platform_unreachable", f"failed to list jobs: {exc}", 502) from None

    def share_on(
        self,
        *,
        enrollment_token: str | None = None,
        platform_url: str = DEFAULT_API_URL,
        extension_socket: str = DEFAULT_EXTENSION_SOCKET,
    ) -> dict[str, Any]:
        """One-command switch to turn ON idle-capacity demand routing via Nodus Pro."""
        handoff = None
        if enrollment_token:
            handoff = prepare_connect(
                self.state_dir,
                enrollment_token=enrollment_token,
                platform_url=platform_url,
                share_idle=True,
            )
        elif not (self.state_dir / "connect.json").is_file():
            raise Error(
                "enrollment_required",
                "pass --token nodus_et_... (from console.nodus-compute.ai) the first time you turn on idle sharing",
                400,
            )
        ext = probe_extension(extension_socket)
        state = {
            "sharing_enabled": True,
            "updated_at": time.time(),
            "pro_installed": bool(ext.get("installed")),
            "pro_healthy": bool(ext.get("healthy")),
            "connect": handoff or json.loads((self.state_dir / "connect.json").read_text()),
        }
        tmp = self.share_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.share_path)
        return state

    def share_off(self) -> dict[str, Any]:
        state = {"sharing_enabled": False, "updated_at": time.time()}
        tmp = self.share_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, indent=2, sort_keys=True))
        os.chmod(tmp, 0o600)
        os.replace(tmp, self.share_path)
        return state

    def share_status(self, *, extension_socket: str = DEFAULT_EXTENSION_SOCKET) -> dict[str, Any]:
        saved = json.loads(self.share_path.read_text()) if self.share_path.is_file() else {"sharing_enabled": False}
        ext = probe_extension(extension_socket)
        entitlement = resolve_entitlement(self.state_dir)
        return {**saved, "extension": ext, "entitlement": entitlement}
