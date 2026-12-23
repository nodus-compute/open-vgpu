"""Open-Core extension seam for discovering and connecting the Nodus Fabric runtime.

This open-source module contains no proprietary virtualization code. It defines
the local Unix-socket discovery contract (`nodus.extension.v1`) and prepares
local BYOC enrollment handoff credentials so operators can optionally install
the Nodus Fabric runtime (`nodus-fabric` + `nodusd`).
"""
from __future__ import annotations

import http.client
import json
import os
import secrets
import shlex
import socket
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .errors import Error

EXTENSION_API_VERSION = "nodus.extension.v1"
DEFAULT_EXTENSION_SOCKET = "/run/open-vgpu/extension.sock"
DEFAULT_BRIDGE_SOCKET = "/run/open-vgpu/bridge.sock"


class _UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path: str, timeout: float = 1.0):
        super().__init__("localhost", timeout=timeout)
        self._socket_path = socket_path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self._socket_path)
        self.sock = sock


def probe_extension(socket_path: str = DEFAULT_EXTENSION_SOCKET, *, timeout: float = 1.0) -> dict[str, Any]:
    """Query the optional Nodus Fabric runtime extension over Unix socket."""
    path = Path(socket_path)
    if not path.exists():
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": False,
            "edition": "open_source_core",
            "socket": socket_path,
            "capabilities": ["inventory", "software_vgpu_slicing", "exclusive_gpu", "hardware_mig", "local_training", "local_serving"],
            "upgrade_hint": "Run `open-vgpu share on --token nodus_et_...` to unlock Nodus Fabric and connect idle capacity to Nodus.",
        }
    conn = _UnixHTTPConnection(socket_path, timeout=timeout)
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
                "socket": socket_path,
                "status_code": resp.status,
            }
        data = json.loads(raw.decode())
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": True,
            "healthy": True,
            "edition": "nodus_fabric",
            "socket": socket_path,
            **data,
        }
    except Exception as exc:
        return {
            "api_version": EXTENSION_API_VERSION,
            "installed": True,
            "healthy": False,
            "edition": "nodus_fabric",
            "socket": socket_path,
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
    if not tok.startswith("nodus_et_") or len(tok) < 20:
        raise Error("invalid_enrollment_token", "enrollment token must start with 'nodus_et_' (from console.nodus-compute.ai)", 400)
    parsed = urlparse(platform_url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise Error("invalid_platform_url", "platform_url must be a valid https:// URL", 400)

    state = Path(state_dir)
    state.mkdir(parents=True, exist_ok=True)
    bootstrap_path = state / "bootstrap-token"
    bridge_token_path = state / "bridge.token"
    env_path = state / "nodusd.env"
    handoff_path = state / "connect.json"

    bootstrap_path.write_text(tok + "\n")
    os.chmod(bootstrap_path, 0o600)
    if not bridge_token_path.is_file():
        bridge_token_path.write_text(secrets.token_urlsafe(36) + "\n")
        os.chmod(bridge_token_path, 0o600)

    mode = "Execute" if share_idle else "Monitor"
    env_lines = [
        f"NODUS_PLATFORM_URL={platform_url}",
        f"NODUS_BOOTSTRAP_TOKEN_FILE={bootstrap_path}",
        f"NODUS_ENROLLMENT_MODE={mode}",
        f"NODUS_LOCAL_AUTHORITY_URL=unix://{bridge_socket}",
        f"NODUS_LOCAL_AUTHORITY_TOKEN_FILE={bridge_token_path}",
        f"NODUS_IDLE_SHARE={'true' if share_idle else 'false'}",
    ]
    env_path.write_text("\n".join(env_lines) + "\n")
    os.chmod(env_path, 0o600)

    base_url = platform_url.rstrip("/")
    q_tok = shlex.quote(str(bootstrap_path))
    install_cmd = (
        f'TOK={q_tok}; '
        f'(s=$(curl -fsSL -H "Authorization: Bearer $(cat "$TOK")" {base_url}/install/nodus-fabric.sh 2>/dev/null) '
        f'&& [ -n "$s" ] && printf "%s\\n" "$s" | sudo sh) '
        f'|| (curl -fsSL {base_url}/install/nodusd.sh | sudo sh -s -- --mode={mode.lower()} --token-file "$TOK")'
    )
    record = {
        "api_version": EXTENSION_API_VERSION,
        "prepared_at": time.time(),
        "platform_url": platform_url,
        "mode": mode,
        "share_idle": share_idle,
        "bridge_socket": bridge_socket,
        "bridge_token_file": str(bridge_token_path),
        "bootstrap_token_file": str(bootstrap_path),
        "nodusd_env_file": str(env_path),
        "console_url": "https://data-center.nodus-compute.ai",
        "install_fabric_command": install_cmd,
    }
    tmp = handoff_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(record, indent=2, sort_keys=True))
    os.chmod(tmp, 0o600)
    os.replace(tmp, handoff_path)
    return record
