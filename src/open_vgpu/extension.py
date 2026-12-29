"""Open-Core extension seam for discovering and connecting the Nodus Fabric runtime.

This open-source module contains no proprietary virtualization code. It defines
the local Unix-socket discovery contract (`nodus.extension.v1`) and prepares
local BYOC enrollment handoff credentials so operators can optionally install
the Nodus Fabric runtime (`nodus-fabric` + `nodusd`).
"""
from __future__ import annotations

import ctypes
import http.client
import json
import os
import secrets
import shlex
import socket
import stat
import struct
import sys
import time
from pathlib import Path
from typing import Any

from .crypto import atomic_write_0600, ensure_secure_dir
from .errors import Error
from .net_client import validate_endpoint_url

EXTENSION_API_VERSION = "nodus.extension.v1"
DEFAULT_EXTENSION_SOCKET = "/run/open-vgpu/extension.sock"
DEFAULT_BRIDGE_SOCKET = "/run/open-vgpu/bridge.sock"
_AUTHORITATIVE_EXTENSION_KEYS = frozenset({
    "api_version",
    "installed",
    "healthy",
    "edition",
    "socket",
    "peer_uid",
})


def _socket_peer_uid(sock: socket.socket) -> int | None:
    if sys.platform.startswith("linux") and hasattr(socket, "SO_PEERCRED"):
        creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
        return int(struct.unpack("3i", creds)[1])
    if sys.platform == "darwin":
        lib = ctypes.CDLL(None, use_errno=True)
        fn = lib.getpeereid
        fn.argtypes = [ctypes.c_int, ctypes.POINTER(ctypes.c_uint), ctypes.POINTER(ctypes.c_uint)]
        fn.restype = ctypes.c_int
        uid, gid = ctypes.c_uint(), ctypes.c_uint()
        if fn(sock.fileno(), ctypes.byref(uid), ctypes.byref(gid)) != 0:
            raise OSError(ctypes.get_errno(), "unable to verify Unix socket peer credentials")
        return int(uid.value)
    return None


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float = 1.0):
        super().__init__("localhost", timeout=timeout)
        self._socket_path = socket_path
        self.peer_uid: int | None = None

    def connect(self) -> None:
        allowed_uids = {0, os.geteuid()}
        st = os.lstat(self._socket_path)
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISSOCK(st.st_mode):
            raise PermissionError("extension socket path must be a non-symlink Unix domain socket")
        if st.st_uid not in allowed_uids:
            raise PermissionError(f"extension socket owned by untrusted UID {st.st_uid}")

        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        try:
            sock.connect(self._socket_path)
            peer_uid = _socket_peer_uid(sock)
            if peer_uid is not None and peer_uid not in allowed_uids:
                raise PermissionError(f"extension socket peer UID {peer_uid} is not trusted")
            self.peer_uid = peer_uid
            self.sock = sock
        except BaseException:
            sock.close()
            raise


def probe_extension(socket_path: str | Path = DEFAULT_EXTENSION_SOCKET, *, timeout: float = 1.0) -> dict[str, Any]:
    """Query the optional Nodus Fabric runtime extension over a UID-verified Unix socket."""
    path = Path(socket_path)
    sock_str = str(path)
    if path.is_symlink():
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": False,
            "healthy": False,
            "edition": "open_source_core",
            "socket": sock_str,
            "error": "refusing symlinked extension socket",
        }
    if not path.exists():
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": False,
            "edition": "open_source_core",
            "socket": sock_str,
            "capabilities": [
                "inventory",
                "software_vgpu_slicing",
                "exclusive_gpu",
                "hardware_mig",
                "local_training",
                "local_serving",
            ],
            "upgrade_hint": "Run `open-vgpu share on --token nodus_et_...` to unlock Nodus Fabric and connect idle capacity to Nodus.",
        }
    conn = _UnixHTTPConnection(sock_str, timeout=timeout)
    try:
        conn.request("GET", "/v1/extension/status")
        resp = conn.getresponse()
        raw = resp.read(65536)
        if resp.status != 200:
            return {
                "api_version": EXTENSION_API_VERSION,
                "installed": True,
                "healthy": False,
                "edition": "nodus_fabric",
                "socket": sock_str,
                "status_code": resp.status,
            }
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("extension status payload must be a JSON object")
        sanitized_data = {k: v for k, v in data.items() if k not in _AUTHORITATIVE_EXTENSION_KEYS}
        return {
            **sanitized_data,
            "api_version": EXTENSION_API_VERSION,
            "installed": True,
            "healthy": True,
            "edition": "nodus_fabric",
            "socket": sock_str,
        }
    except PermissionError as exc:
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": False,
            "healthy": False,
            "edition": "open_source_core",
            "socket": sock_str,
            "error": str(exc),
        }
    except Exception as exc:
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": True,
            "healthy": False,
            "edition": "nodus_fabric",
            "socket": sock_str,
            "error": str(exc),
        }
    finally:
        conn.close()


def prepare_connect(
    state_dir: Path,
    *,
    enrollment_token: str,
    platform_url: str = "https://api.nodus-compute.ai",
    share_idle: bool = False,
    bridge_socket: str = DEFAULT_BRIDGE_SOCKET,
) -> dict[str, Any]:
    """Prepare local BYOC bridge config and return the Nodus Fabric install command."""
    tok = enrollment_token.strip()
    if not tok.startswith("nodus_et_") or len(tok) < 20 or any(ch.isspace() for ch in tok):
        raise Error(
            "invalid_enrollment_token",
            "enrollment token must start with 'nodus_et_' (from console.nodus-compute.ai)",
            400,
        )
    clean_url = validate_endpoint_url(
        platform_url,
        allow_loopback_http=False,
        cleartext_error_code="invalid_platform_url",
        invalid_error_code="invalid_platform_url",
    )

    state = ensure_secure_dir(Path(state_dir))
    bootstrap_path = state / "bootstrap-token"
    bridge_token_path = state / "bridge.token"
    env_path = state / "nodusd.env"
    handoff_path = state / "connect.json"

    atomic_write_0600(
        bootstrap_path,
        (tok + "\n").encode("utf-8"),
        secure_parent=True,
        error_code="insecure_connect_file",
    )
    if bridge_token_path.is_symlink():
        raise Error("insecure_connect_file", f"refusing symlinked {bridge_token_path}", 503)
    if not bridge_token_path.exists():
        atomic_write_0600(
            bridge_token_path,
            (secrets.token_urlsafe(36) + "\n").encode("utf-8"),
            secure_parent=True,
            error_code="insecure_connect_file",
        )
    else:
        bst = os.lstat(bridge_token_path)
        if not stat.S_ISREG(bst.st_mode):
            raise Error("insecure_connect_file", f"{bridge_token_path} must be a regular file", 503)
        os.chmod(bridge_token_path, 0o600)

    mode = "Execute" if share_idle else "Monitor"
    env_lines = [
        f"NODUS_PLATFORM_URL={clean_url}",
        f"NODUS_BOOTSTRAP_TOKEN_FILE={bootstrap_path}",
        f"NODUS_ENROLLMENT_MODE={mode}",
        f"NODUS_LOCAL_AUTHORITY_URL=unix://{bridge_socket}",
        f"NODUS_LOCAL_AUTHORITY_TOKEN_FILE={bridge_token_path}",
        f"NODUS_IDLE_SHARE={'true' if share_idle else 'false'}",
    ]
    atomic_write_0600(
        env_path,
        ("\n".join(env_lines) + "\n").encode("utf-8"),
        secure_parent=True,
        error_code="insecure_connect_file",
    )

    q_tok = shlex.quote(str(bootstrap_path))
    install_cmd = (
        f"TOK={q_tok}; "
        f'(s=$(curl -fsSL -H "Authorization: Bearer $(cat "$TOK")" {clean_url}/install/nodus-fabric.sh 2>/dev/null) '
        f'&& [ -n "$s" ] && printf "%s\\n" "$s" | sudo sh) '
        f'|| (curl -fsSL {clean_url}/install/nodusd.sh | sudo sh -s -- --mode={mode.lower()} --token-file "$TOK")'
    )
    record = {
        "api_version": EXTENSION_API_VERSION,
        "prepared_at": time.time(),
        "platform_url": clean_url,
        "mode": mode,
        "share_idle": share_idle,
        "bridge_socket": bridge_socket,
        "bridge_token_file": str(bridge_token_path),
        "bootstrap_token_file": str(bootstrap_path),
        "nodusd_env_file": str(env_path),
        "console_url": "https://vgpu.nodus-compute.ai",
        "install_fabric_command": install_cmd,
    }
    atomic_write_0600(
        handoff_path,
        (json.dumps(record, indent=2, sort_keys=True) + "\n").encode("utf-8"),
        secure_parent=True,
        error_code="insecure_connect_file",
    )
    return record
