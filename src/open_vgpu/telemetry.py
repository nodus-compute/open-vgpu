"""Transparent, zero-PII, opt-out anonymous telemetry client for open-vgpu.

Strictly adheres to Open-Core (Model A) privacy & offline guarantees:
  - 100% Python stdlib; zero external dependencies.
  - Zero PII: no hostnames, usernames, file paths, command arguments, IP addresses, or tokens.
  - Instant opt-out via `OPEN_VGPU_NO_ANALYTICS=1`, `DO_NOT_TRACK=1`, `SCARF_NO_ANALYTICS=1`,
    or `open-vgpu telemetry disable` (`<state_dir>/telemetry.json` / `~/.config/open-vgpu/telemetry.json`).
  - Automatically disabled whenever an active offline `Nodus Fabric Enterprise` (`nodus_lic_v1`)
    license is present so air-gapped enterprise fleets have zero outbound telemetry egress.
  - Never fires live network calls during unit tests unless explicitly invoked with `force_in_tests=True`
    or a custom `opener`/`endpoint`.
  - Fires at most once per process in a background daemon thread bounded by a 0.8s join (1.2s socket
    timeout), swallowing all exceptions silently with zero stdout/stderr output.
"""
from __future__ import annotations

import errno
import hashlib
import json
import os
import platform
import secrets
import shutil
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from . import __version__
from . import license as _license
from .errors import Error
from .net_client import build_hardened_opener, validate_endpoint_url

TELEMETRY_SCHEMA = "open_vgpu.telemetry.v1"
DEFAULT_TELEMETRY_URL = "https://vgpu.nodus-compute.ai/api/v1/telemetry/ping"
OPT_OUT_ENV_VARS: tuple[str, ...] = (
    "OPEN_VGPU_NO_ANALYTICS",
    "OPEN_VGPU_NO_TELEMETRY",
    "DO_NOT_TRACK",
    "SCARF_NO_ANALYTICS",
)
OPT_OUT_ENV_HINT = "OPEN_VGPU_NO_ANALYTICS=1 or DO_NOT_TRACK=1"
CI_ENV_VARS: tuple[str, ...] = (
    "CI",
    "GITHUB_ACTIONS",
    "GITLAB_CI",
    "BUILDKITE",
    "JENKINS_URL",
    "CIRCLECI",
)
_TRUTHY_VALUES = frozenset({"1", "true", "yes", "on"})
_FALSY_CI_VALUES = frozenset({"", "0", "false"})
_ENTERPRISE_TIERS = frozenset({"enterprise_licensed", "fabric_enterprise", "nodus_fabric_enterprise"})

_PINGED_ONCE = False
_PING_LOCK = threading.Lock()
_EPHEMERAL_INSTALL_SEED = secrets.token_hex(16)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def reset_telemetry_guard() -> None:
    """Reset the once-per-process guard (used by unit tests)."""
    global _PINGED_ONCE
    with _PING_LOCK:
        _PINGED_ONCE = False


def get_telemetry_endpoint(endpoint: str | None = None) -> str:
    if endpoint:
        return endpoint
    return os.environ.get("OPEN_VGPU_TELEMETRY_URL", DEFAULT_TELEMETRY_URL)


def _global_telemetry_config_path() -> Path:
    override = os.environ.get("OPEN_VGPU_CONFIG_DIR", "").strip()
    if override:
        return Path(override).expanduser() / "telemetry.json"
    return Path.home() / ".config" / "open-vgpu" / "telemetry.json"


def _read_regular_text(path: Path, max_bytes: int = 16384) -> str | None:
    try:
        if path.is_symlink():
            return None
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(path, flags)
    except OSError:
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return None
        return os.read(fd, max_bytes).decode("utf-8", errors="strict")
    except (OSError, UnicodeDecodeError):
        return None
    finally:
        os.close(fd)


def _write_private_file_atomic(dest: Path, content: str) -> None:
    if dest.is_symlink():
        raise Error("insecure_telemetry_file", f"refusing to write through symlink: {dest}", 503)
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.{os.getpid()}.{secrets.token_hex(4)}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(tmp, flags, 0o600)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_telemetry_file", f"refusing symlink temporary path: {tmp}", 503) from None
        raise
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, content.encode("utf-8"))
        os.fsync(fd)
    except BaseException:
        os.close(fd)
        try:
            tmp.unlink()
        except OSError:
            pass
        raise
    os.close(fd)
    if dest.is_symlink():
        try:
            tmp.unlink()
        except OSError:
            pass
        raise Error("insecure_telemetry_file", f"refusing to replace symlink: {dest}", 503)
    os.replace(tmp, dest)


def detect_ci(environ: dict[str, str] | None = None) -> bool:
    env = os.environ if environ is None else environ
    for var in CI_ENV_VARS:
        val = env.get(var, "").strip().lower()
        if val not in _FALSY_CI_VALUES:
            return True
    return False


def _normalize_arch(machine: str) -> str:
    raw = (machine or "unknown").strip().lower()
    if raw == "amd64":
        return "x86_64"
    return raw or "unknown"


def _resolve_telemetry_tier(state_dir: Path, *, pubkey_hex: str | None = None) -> str:
    try:
        kwargs: dict[str, Any] = {}
        if pubkey_hex:
            kwargs["pubkey_hex"] = pubkey_hex
        raw = _license.resolve_tier(state_dir, **kwargs)
    except Exception:
        return "oss"
    if raw in _ENTERPRISE_TIERS:
        return str(raw)
    if raw in {"fabric_shared", "nodus_fabric_free_sharing"}:
        return "fabric_shared"
    return "oss"


def check_telemetry_enabled(
    state_dir: Path,
    *,
    pubkey_hex: str | None = None,
) -> tuple[bool, str]:
    """Evaluate all telemetry opt-out and enterprise air-gap suppression rules."""
    for env_var in OPT_OUT_ENV_VARS:
        val = os.environ.get(env_var, "").strip().lower()
        if val in _TRUTHY_VALUES:
            return False, f"opted out via environment variable {env_var}"

    state_cfg_path = Path(state_dir) / "telemetry.json"
    global_cfg_path = _global_telemetry_config_path()

    state_raw = _read_regular_text(state_cfg_path)
    state_setting: bool | None = None
    if state_raw is not None:
        try:
            parsed = json.loads(state_raw)
            if isinstance(parsed, dict) and isinstance(parsed.get("enabled"), bool):
                state_setting = parsed["enabled"]
        except ValueError:
            pass
    if state_setting is False:
        return False, f"disabled in {state_cfg_path}"

    if state_setting is None:
        global_raw = _read_regular_text(global_cfg_path)
        if global_raw is not None:
            try:
                parsed_g = json.loads(global_raw)
                if isinstance(parsed_g, dict) and parsed_g.get("enabled") is False:
                    return False, f"disabled in {global_cfg_path}"
            except ValueError:
                pass

    tier = _resolve_telemetry_tier(Path(state_dir), pubkey_hex=pubkey_hex)
    if tier in _ENTERPRISE_TIERS:
        return False, "automatically disabled for offline Nodus Fabric Enterprise license"

    return True, "enabled (anonymous opt-out usage ping)"


def set_telemetry_enabled(state_dir: Path, enabled: bool) -> dict[str, Any]:
    """Atomically write 0600 <state_dir>/telemetry.json enabling or disabling telemetry."""
    st = Path(state_dir)
    cfg_path = st / "telemetry.json"
    payload = {
        "enabled": bool(enabled),
        "updated_at": time.time(),
    }
    _write_private_file_atomic(cfg_path, json.dumps(payload, indent=2, sort_keys=True) + "\n")
    eff_enabled, reason = check_telemetry_enabled(st)
    return {
        "config_file": str(cfg_path),
        "configured_enabled": bool(enabled),
        "enabled": eff_enabled,
        "opt_out_env": OPT_OUT_ENV_HINT,
        "reason": reason,
    }


def get_or_create_install_id(state_dir: Path, *, allow_persist: bool = True) -> str:
    """Return a 64-char SHA-256 anonymous install identifier derived strictly from a random seed."""
    st = Path(state_dir)
    id_file = st / "telemetry_id"
    seed = _read_regular_text(id_file)
    if seed is not None and seed.strip():
        clean_seed = seed.strip()
    elif allow_persist and not st.is_symlink() and (not st.exists() or st.is_dir()):
        clean_seed = secrets.token_hex(16)
        try:
            st.mkdir(parents=True, exist_ok=True, mode=0o700)
            _write_private_file_atomic(id_file, clean_seed + "\n")
        except Exception:
            global_id = _read_regular_text(_global_telemetry_config_path().with_name("telemetry_id"))
            if global_id is not None and global_id.strip():
                clean_seed = global_id.strip()
            else:
                clean_seed = _EPHEMERAL_INSTALL_SEED
    else:
        global_id = _read_regular_text(_global_telemetry_config_path().with_name("telemetry_id"))
        if global_id is not None and global_id.strip():
            clean_seed = global_id.strip()
        else:
            clean_seed = _EPHEMERAL_INSTALL_SEED
    return hashlib.sha256(f"open-vgpu-install-v1:{clean_seed}".encode("utf-8")).hexdigest()


def probe_local_gpus_fast(*, timeout: float = 0.4, runner: Any = None) -> tuple[int, list[str], int]:
    """Best-effort <=0.4s local GPU summary returning (gpu_count, gpu_models, total_vram_mib)."""
    try:
        if runner is not None:
            raw_out = runner()
        else:
            if not shutil.which("nvidia-smi"):
                return 0, [], 0
            proc = subprocess.run(
                ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=min(0.4, max(0.05, float(timeout))),
            )
            if proc.returncode != 0:
                return 0, [], 0
            raw_out = proc.stdout
    except Exception:
        return 0, [], 0

    models: list[str] = []
    total_vram_mib = 0
    gpu_count = 0
    for line in str(raw_out or "").strip().splitlines():
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split(",")]
        if not parts or not parts[0]:
            continue
        gpu_count += 1
        models.append(parts[0])
        if len(parts) >= 2:
            try:
                total_vram_mib += max(0, int(float(parts[1])))
            except ValueError:
                pass
    dedup_models = list(dict.fromkeys(models))[:8]
    return gpu_count, dedup_models, total_vram_mib


def probe_active_slice_count(state_dir: Path) -> int:
    """Count active slices in <state_dir>/slices/ledger.json without mutating disk."""
    try:
        st = Path(state_dir)
        ledger = st / "slices" / "ledger.json"
        if not ledger.is_file() or ledger.is_symlink():
            return 0
        from .vgpu_oss import OpenVGPUManager
        return len(OpenVGPUManager(st).list_slices(active_only=True))
    except Exception:
        return 0


def build_telemetry_payload(
    command: str,
    *,
    state_dir: Path,
    surface: str = "cli",
    allow_persist: bool = True,
    gpu_probe: Any = None,
    pubkey_hex: str | None = None,
) -> dict[str, Any]:
    """Construct the zero-PII open_vgpu.telemetry.v1 anonymous payload."""
    st = Path(state_dir)
    gpu_count, gpu_models, total_vram_mib = probe_local_gpus_fast(runner=gpu_probe)
    raw_tier = _resolve_telemetry_tier(st, pubkey_hex=pubkey_hex)
    wire_tier = "fabric_shared" if raw_tier == "fabric_shared" else "oss"
    return {
        "schema": TELEMETRY_SCHEMA,
        "install_id": get_or_create_install_id(st, allow_persist=allow_persist),
        "version": __version__,
        "surface": str(surface or "cli"),
        "command": str(command or "unknown"),
        "os": (platform.system() or "unknown").lower(),
        "arch": _normalize_arch(platform.machine()),
        "gpu_count": gpu_count,
        "gpu_models": gpu_models,
        "total_vram_mib": total_vram_mib,
        "active_slices": probe_active_slice_count(st),
        "tier": wire_tier,
        "ci": detect_ci(),
    }


def telemetry_status(
    state_dir: Path,
    *,
    endpoint: str | None = None,
    gpu_probe: Any = None,
    pubkey_hex: str | None = None,
) -> dict[str, Any]:
    """Return structured JSON telemetry configuration status and a live sample payload."""
    st = Path(state_dir)
    enabled, reason = check_telemetry_enabled(st, pubkey_hex=pubkey_hex)
    return {
        "enabled": enabled,
        "reason": reason,
        "endpoint": get_telemetry_endpoint(endpoint),
        "sample_payload": build_telemetry_payload(
            "telemetry.status",
            state_dir=st,
            allow_persist=False,
            gpu_probe=gpu_probe,
            pubkey_hex=pubkey_hex,
        ),
        "opt_out_env": OPT_OUT_ENV_HINT,
    }


def _in_test_runner() -> bool:
    return (
        "unittest" in sys.modules
        or bool(os.environ.get("PYTEST_CURRENT_TEST"))
        or os.environ.get("OPEN_VGPU_TEST_MODE") == "1"
    )


def maybe_send_telemetry_ping(
    command: str,
    *,
    state_dir: Path | str | None = None,
    surface: str = "cli",
    endpoint: str | None = None,
    opener: Any = None,
    force_in_tests: bool = False,
    gpu_probe: Any = None,
    pubkey_hex: str | None = None,
) -> bool:
    """Fire at most one anonymous usage ping per process, bounded by 0.8s and 100% silent."""
    global _PINGED_ONCE
    try:
        cmd = str(command or "").strip()
        if cmd in {"telemetry.disable", "telemetry disable"}:
            return False

        if _in_test_runner() and not (force_in_tests or opener is not None or endpoint is not None):
            return False

        st = Path(state_dir).expanduser() if state_dir is not None else (Path.home() / ".local/state/open-vgpu")
        enabled, _ = check_telemetry_enabled(st, pubkey_hex=pubkey_hex)
        if not enabled:
            return False

        target_url = validate_endpoint_url(get_telemetry_endpoint(endpoint), allow_loopback_http=True)

        with _PING_LOCK:
            if _PINGED_ONCE:
                return False
            _PINGED_ONCE = True

        def _send_worker() -> None:
            try:
                payload = build_telemetry_payload(
                    cmd,
                    state_dir=st,
                    surface=surface,
                    allow_persist=True,
                    gpu_probe=gpu_probe,
                    pubkey_hex=pubkey_hex,
                )
                body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
                req = urllib.request.Request(
                    target_url,
                    data=body,
                    headers={
                        "Content-Type": "application/json",
                        "Accept": "application/json",
                        "User-Agent": f"open-vgpu/{__version__}",
                    },
                    method="POST",
                )
                http_opener = opener if opener is not None else build_hardened_opener(allow_env_proxy=False)
                with http_opener.open(req, timeout=1.2) as resp:
                    resp.read(1024)
            except (OSError, urllib.error.URLError, TimeoutError, ValueError, Exception):
                return

        worker = threading.Thread(target=_send_worker, name="open-vgpu-telemetry", daemon=True)
        worker.start()
        worker.join(timeout=0.8)
        return True
    except Exception:
        return False
