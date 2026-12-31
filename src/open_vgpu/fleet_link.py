"""Live multi-node fleet sync (`open-vgpu link`) and standalone local UI (`open-vgpu ui`).

100% Python standard library implementation providing:
  - `collect_local_fleet_node`: builds `open_vgpu.fleet.node.v1` hardware + fractional slice snapshot
    with automatic offline/virtual GPU synthesis when `nvidia-smi` is absent on dev workstations.
  - `fleet_link_sync` / `fleet_link_status` / `fleet_link_unlink`: 0600 symlink-safe credential
    management (`<state_dir>/fleet_link.json`) and HTTPS/loopback sync to `vgpu.nodus-compute.ai`.
  - `create_local_ui_server` / `run_local_ui`: zero-token local loopback console (`127.0.0.1:8484`).
"""
from __future__ import annotations

import errno
import json
import os
import platform
import shutil
import socket
import stat
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from . import __version__
from . import license as _license
from .crypto import (
    atomic_write_0600,
    ensure_secure_dir,
    load_or_create_host_master_key,
    open_aead_envelope,
    seal_aead_envelope,
)
from .errors import Error
from .net_client import (
    LOOPBACK_HOSTS as _LOOPBACK_HOSTS,
    _DenyAllRedirects as _NoRedirect,
    build_hardened_opener,
    is_loopback_host,
    is_loopback_host_header,
    redact_url_fragment,
    validate_dashboard_url,
    validate_endpoint_url,
)

FLEET_NODE_SCHEMA = "open_vgpu.fleet.node.v1"
DEFAULT_HUB_URL = "https://vgpu.nodus-compute.ai"
FLEET_TOKENS_PURPOSE = "fleet_link.tokens.v1"


def _normalize_arch(machine: str) -> str:
    raw = (machine or "unknown").strip().lower()
    if raw == "amd64":
        return "x86_64"
    return raw or "unknown"


def _parse_optional_float(raw: str) -> float | None:
    clean = (raw or "").strip()
    if not clean or clean.upper() in {"N/A", "[N/A]", "[NOT SUPPORTED]", "NOT SUPPORTED"}:
        return None
    try:
        val = float(clean)
        return round(val, 2) if val >= 0 else None
    except ValueError:
        return None


def _estimate_gpu_hourly_rate_usd(name: str, memory_total_mb: int) -> float:
    upper = (name or "").upper()
    if any(tag in upper for tag in ("B200", "B300", "GB200")):
        return 4.80
    if "H200" in upper or "H100" in upper or memory_total_mb >= 70000:
        return 3.20
    if "A100" in upper or "RTX PRO 6000" in upper or memory_total_mb >= 38000:
        return 2.20
    if any(tag in upper for tag in ("L40", "4090", "5090", "A6000", "A10", "3090")) or memory_total_mb >= 20000:
        return 1.20
    return 0.75


def _synthetic_gpu_model_name(memory_total_mb: int) -> str:
    if memory_total_mb >= 90000:
        return "Virtual NVIDIA GPU 96GB (offline slice ledger)"
    if memory_total_mb >= 75000:
        return "Virtual NVIDIA H100 80GB (offline slice ledger)"
    if memory_total_mb >= 38000:
        return "Virtual NVIDIA A100 40GB (offline slice ledger)"
    if memory_total_mb >= 22000:
        return "Virtual NVIDIA 24GB GPU (offline slice ledger)"
    return f"Virtual GPU {memory_total_mb} MiB (offline slice ledger)"


def _query_nvidia_smi_gpus(*, gpu_probe: Any = None) -> dict[int, dict[str, Any]]:
    try:
        if gpu_probe is not None:
            raw_out = gpu_probe()
        else:
            if not shutil.which("nvidia-smi"):
                return {}
            proc = subprocess.run(
                [
                    "nvidia-smi",
                    "--query-gpu=index,uuid,name,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                timeout=3.0,
            )
            if proc.returncode != 0:
                return {}
            raw_out = proc.stdout
    except Exception:
        return {}

    gpus_by_idx: dict[int, dict[str, Any]] = {}
    for line in str(raw_out or "").strip().splitlines():
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            continue
        try:
            idx = int(parts[0])
            mem_total = max(1, int(float(parts[3])))
            mem_used = max(0, int(float(parts[4])))
        except ValueError:
            continue
        util_val = _parse_optional_float(parts[5]) if len(parts) > 5 else 0.0
        temp_val = _parse_optional_float(parts[6]) if len(parts) > 6 else None
        power_val = _parse_optional_float(parts[7]) if len(parts) > 7 else None
        gpus_by_idx[idx] = {
            "index": idx,
            "gpu_index": idx,
            "uuid": parts[1] or f"GPU-{idx:04d}",
            "name": parts[2] or f"NVIDIA GPU {idx}",
            "synthetic": False,
            "memory_total_mb": mem_total,
            "memory_used_mb": mem_used,
            "utilization_gpu_pct": int(round(util_val)) if util_val is not None else 0,
            "temperature_c": temp_val,
            "power_draw_w": power_val,
        }
    return gpus_by_idx


def _load_active_slices(state_dir: Path) -> list[dict[str, Any]]:
    st = Path(state_dir)
    ledger = st / "slices" / "ledger.json"
    if not ledger.is_file() or ledger.is_symlink():
        return []
    from .vgpu_oss import OpenVGPUManager
    return OpenVGPUManager(st).list_slices(active_only=True)


def collect_local_fleet_node(
    state_dir: Path,
    node_id: str | None = None,
    *,
    gpu_probe: Any = None,
) -> dict[str, Any]:
    """Build the `open_vgpu.fleet.node.v1` snapshot combining physical GPUs and active slices."""
    st = Path(state_dir)
    raw_host = platform.node() or socket.gethostname() or "local-node"
    resolved_node_id = (node_id or raw_host).strip() or "local-node"
    host_name = resolved_node_id if (node_id and node_id.strip()) else raw_host

    gpus_by_idx = _query_nvidia_smi_gpus(gpu_probe=gpu_probe)
    raw_slices = _load_active_slices(st)

    slices_by_gpu: dict[int, list[dict[str, Any]]] = {}
    normalized_slices: list[dict[str, Any]] = []
    for rec in raw_slices:
        gpu_idx = int(rec.get("gpu_index", 0))
        mem_mb = max(0, int(rec.get("mem_limit_mb", 0)))
        entry: dict[str, Any] = {
            "slice_id": str(rec.get("slice_id", "")),
            "name": str(rec.get("name") or rec.get("slice_id") or "slice"),
            "gpu_index": gpu_idx,
            "mem_limit_mb": mem_mb,
            "state": str(rec.get("state", "reserved")),
            "created_at": float(rec.get("created_at", 0.0)),
        }
        if rec.get("gpu_total_mb") is not None:
            entry["gpu_total_mb"] = int(rec["gpu_total_mb"])
        slices_by_gpu.setdefault(gpu_idx, []).append(entry)
        normalized_slices.append(entry)

    # Synthesize virtual/offline GPUs on dev workstations without nvidia-smi when active slices exist.
    for gpu_idx, g_slices in sorted(slices_by_gpu.items()):
        if gpu_idx not in gpus_by_idx:
            reserved_sum = sum(int(s["mem_limit_mb"]) for s in g_slices)
            recorded_totals = [int(s["gpu_total_mb"]) for s in g_slices if s.get("gpu_total_mb")]
            inferred_total = max(recorded_totals) if recorded_totals else max(81920, reserved_sum + 512)
            inferred_total = max(inferred_total, reserved_sum)
            gpus_by_idx[gpu_idx] = {
                "index": gpu_idx,
                "gpu_index": gpu_idx,
                "uuid": f"GPU-virtual-{gpu_idx:04d}",
                "name": _synthetic_gpu_model_name(inferred_total),
                "synthetic": True,
                "memory_total_mb": inferred_total,
                "memory_used_mb": reserved_sum,
                "utilization_gpu_pct": 0,
                "temperature_c": None,
                "power_draw_w": None,
            }

    gpu_list: list[dict[str, Any]] = []
    for gpu_idx in sorted(gpus_by_idx):
        base = dict(gpus_by_idx[gpu_idx])
        g_slices = slices_by_gpu.get(gpu_idx, [])
        reserved_mb = sum(int(s["mem_limit_mb"]) for s in g_slices)
        total_mb = max(1, int(base["memory_total_mb"]))
        used_mb = int(base["memory_used_mb"])
        effective_occupied = max(reserved_mb, used_mb)
        free_mb = max(0, total_mb - effective_occupied)
        slice_count = len(g_slices)
        gpu_packing = round(float(slice_count), 2)
        hourly_rate = _estimate_gpu_hourly_rate_usd(base["name"], total_mb)
        avoided_gpus = max(0, slice_count - 1)
        gpu_savings = round(avoided_gpus * hourly_rate, 2)
        base.update({
            "total_mb": total_mb,
            "allocatable_mb": total_mb,
            "reserved_mb": reserved_mb,
            "used_mb": used_mb,
            "free_mb": free_mb,
            "utilization_pct": int(base.get("utilization_gpu_pct") or 0),
            "power_w": float(base.get("power_draw_w") or 0.0),
            "healthy": True,
            "slice_count": slice_count,
            "packing_ratio": gpu_packing,
            "estimated_hourly_savings_usd": gpu_savings,
            "slices": g_slices,
        })
        gpu_list.append(base)

    physical_gpus = len(gpu_list)
    active_slice_count = len(normalized_slices)
    total_vram_mb = sum(int(g["memory_total_mb"]) for g in gpu_list)
    total_reserved_mb = sum(int(g["reserved_mb"]) for g in gpu_list)
    total_free_mb = sum(int(g["free_mb"]) for g in gpu_list)
    node_packing_ratio = round(active_slice_count / physical_gpus, 2) if physical_gpus > 0 else 0.0
    total_savings_usd = round(sum(float(g["estimated_hourly_savings_usd"]) for g in gpu_list), 2)

    try:
        tier = _license.resolve_tier(st, gpu_count=physical_gpus)
    except Exception:
        tier = "oss"

    now = time.time()
    summary = {
        "physical_gpus": physical_gpus,
        "active_slices": active_slice_count,
        "total_vram_mb": total_vram_mb,
        "reserved_mb": total_reserved_mb,
        "free_mb": total_free_mb,
        "stranded_vram_mb": total_free_mb,
        "packing_ratio": node_packing_ratio,
        "estimated_hourly_savings_usd": total_savings_usd,
    }
    return {
        "schema": FLEET_NODE_SCHEMA,
        "node_id": resolved_node_id,
        "hostname": host_name,
        "surface": "cli",
        "version": __version__,
        "os": (platform.system() or "unknown").lower(),
        "arch": _normalize_arch(platform.machine()),
        "tier": tier,
        "observed_at": now,
        "timestamp": datetime.fromtimestamp(now, tz=timezone.utc).isoformat(),
        "gpus": gpu_list,
        "slices": normalized_slices,
        **summary,
        "summary": summary,
    }


def _validate_hub_url(hub_url: str) -> str:
    return validate_endpoint_url(
        hub_url or "",
        allow_loopback_http=True,
        cleartext_error_code="invalid_hub_url",
        invalid_error_code="invalid_hub_url",
    )


def _fleet_link_file_path(state_dir: Path) -> Path:
    st = Path(state_dir)
    if st.is_symlink():
        raise Error("insecure_fleet_link_file", "state_dir must not be a symlink", 503)
    return st / "fleet_link.json"


def load_fleet_link(state_dir: Path) -> dict[str, Any] | None:
    """Load `<state_dir>/fleet_link.json`, decrypting AEAD-sealed tokens or reading legacy records."""
    path = _fleet_link_file_path(state_dir)
    if path.is_symlink():
        raise Error("insecure_fleet_link_file", "fleet_link.json must not be a symlink", 503)
    if not path.exists():
        return None
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_fleet_link_file", "fleet_link.json must not be a symlink", 503) from None
        if exc.errno == errno.ENOENT:
            return None
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise Error("insecure_fleet_link_file", "fleet_link.json must be a regular file", 503)
        if stat.S_IMODE(info.st_mode) & 0o077:
            raise Error("insecure_fleet_link_file", "fleet_link.json must have 0600 permissions", 503)
        if info.st_uid not in {0, os.geteuid()}:
            raise Error("insecure_fleet_link_file", "fleet_link.json is owned by an unexpected UID", 503)
        raw = os.read(fd, 131072).decode("utf-8")
    finally:
        os.close(fd)
    try:
        data = json.loads(raw)
    except ValueError as exc:
        raise Error("invalid_fleet_link_file", f"corrupt fleet_link.json: {exc}", 503) from None
    if not isinstance(data, dict):
        raise Error("invalid_fleet_link_file", "fleet_link.json must hold a JSON object", 503)

    out = dict(data)
    envelope = out.pop("tokens_envelope", None)
    if envelope is not None:
        if not isinstance(envelope, dict):
            raise Error("invalid_fleet_link_file", "tokens_envelope must be an object", 503)
        master_key = load_or_create_host_master_key(path.parent)
        unsealed_raw = open_aead_envelope(
            envelope,
            expected_purpose=FLEET_TOKENS_PURPOSE,
            master_key=master_key,
        )
        try:
            unsealed_obj = json.loads(unsealed_raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise Error("invalid_fleet_link_file", f"corrupt decrypted fleet tokens: {exc}", 503) from None
        if not isinstance(unsealed_obj, dict):
            raise Error("invalid_fleet_link_file", "decrypted fleet tokens must be a JSON object", 503)
        write_token = str(unsealed_obj.get("write_token") or "")
        view_key = str(unsealed_obj.get("view_key") or "")
        operator_key = str(unsealed_obj.get("operator_key") or "")
        full_dash = str(unsealed_obj.get("dashboard_url") or "")
        base_dash = str(out.get("dashboard_url") or "")
        if not full_dash and base_dash and view_key:
            full_dash = f"{redact_url_fragment(base_dash)}#key={view_key}"
        elif not full_dash:
            full_dash = base_dash
        if full_dash:
            full_dash = validate_dashboard_url(full_dash, allow_loopback_http=True)
        out["write_token"] = write_token
        out["view_key"] = view_key
        if operator_key:
            out["operator_key"] = operator_key
        out["dashboard_url"] = full_dash
    else:
        # Seamless backward-compatible read for pre-v0.4.0 plaintext fleet_link.json files.
        legacy_dash = str(out.get("dashboard_url") or "").strip()
        if legacy_dash:
            out["dashboard_url"] = validate_dashboard_url(legacy_dash, allow_loopback_http=True)
    return out


def save_fleet_link(state_dir: Path, record: dict[str, Any]) -> Path:
    """Atomically store 0600 `<state_dir>/fleet_link.json` with tokens AEAD-encrypted at rest."""
    path = _fleet_link_file_path(state_dir)
    if path.is_symlink():
        raise Error("insecure_fleet_link_file", "refusing to overwrite symlink at fleet_link.json", 503)
    ensure_secure_dir(path.parent, error_code="insecure_fleet_link_file")

    write_token = str(record.get("write_token") or "")
    view_key = str(record.get("view_key") or "")
    operator_key = str(record.get("operator_key") or "")
    raw_dash = str(record.get("dashboard_url") or "").strip()
    if raw_dash:
        raw_dash = validate_dashboard_url(raw_dash, allow_loopback_http=True)
        if not view_key and "#key=" in raw_dash:
            view_key = raw_dash.split("#key=", 1)[1].strip()

    master_key = load_or_create_host_master_key(path.parent)
    envelope_dict: dict[str, str] = {
        "dashboard_url": raw_dash,
        "view_key": view_key,
        "write_token": write_token,
    }
    if operator_key:
        envelope_dict["operator_key"] = operator_key
    envelope_payload = json.dumps(
        envelope_dict,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    tokens_envelope = seal_aead_envelope(
        envelope_payload,
        purpose=FLEET_TOKENS_PURPOSE,
        master_key=master_key,
    )

    disk_record = {
        k: v
        for k, v in record.items()
        if k not in {"write_token", "view_key", "operator_key", "dashboard_url", "tokens_envelope"}
    }
    disk_record["dashboard_url"] = redact_url_fragment(raw_dash)
    disk_record["tokens_envelope"] = tokens_envelope

    content = (json.dumps(disk_record, indent=2, sort_keys=True) + "\n").encode("utf-8")
    atomic_write_0600(path, content, secure_parent=True, error_code="insecure_fleet_link_file")
    return path


def fleet_link_status(state_dir: Path) -> dict[str, Any]:
    """Inspect saved fleet link status without performing any network calls."""
    path = _fleet_link_file_path(state_dir)
    saved = load_fleet_link(state_dir)
    if not saved or not saved.get("write_token"):
        return {
            "ok": True,
            "linked": False,
            "link_file": str(path),
        }
    raw_dash = str(saved.get("dashboard_url") or "")
    safe_dash = redact_url_fragment(validate_dashboard_url(raw_dash, allow_loopback_http=True)) if raw_dash else ""
    return {
        "ok": True,
        "linked": True,
        "fleet_id": saved.get("fleet_id", ""),
        "hub_url": saved.get("hub_url", DEFAULT_HUB_URL),
        "dashboard_url": safe_dash,
        "has_write_token": True,
        "has_view_key": bool(saved.get("view_key")),
        "has_operator_key": bool(saved.get("operator_key")),
        "link_file": str(path),
    }


def fleet_link_unlink(state_dir: Path) -> dict[str, Any]:
    """Remove local saved `<state_dir>/fleet_link.json` credentials (rejecting symlinks)."""
    path = _fleet_link_file_path(state_dir)
    if path.is_symlink():
        raise Error("insecure_fleet_link_file", "refusing to unlink symlink at fleet_link.json", 503)
    existed = path.exists()
    if existed:
        st = path.lstat()
        if not stat.S_ISREG(st.st_mode):
            raise Error("insecure_fleet_link_file", "refusing to unlink non-regular fleet_link.json", 503)
        path.unlink()
    return {
        "ok": True,
        "linked": False,
        "unlinked": existed,
        "link_file": str(path),
    }


def _hub_post_json(
    url: str,
    payload: dict[str, Any],
    *,
    bearer_token: str | None = None,
    opener: Any = None,
    timeout: float = 15.0,
) -> dict[str, Any]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": f"open-vgpu/{__version__}",
    }
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"
    safe_url = validate_endpoint_url(
        url,
        allow_loopback_http=True,
        cleartext_error_code="invalid_hub_url",
        invalid_error_code="invalid_hub_url",
    )
    req = urllib.request.Request(
        safe_url,
        data=json.dumps(payload, sort_keys=True).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    http_opener = opener if opener is not None else build_hardened_opener()
    try:
        with http_opener.open(req, timeout=timeout) as resp:
            raw = resp.read(1024 * 1024).decode("utf-8")
            data = json.loads(raw) if raw.strip() else {}
            if not isinstance(data, dict):
                raise Error("fleet_hub_invalid_response", "fleet hub returned non-object JSON", 502)
            return data
    except Error:
        raise
    except urllib.error.HTTPError as exc:
        body = exc.read(4096).decode("utf-8", errors="replace")
        raise Error("fleet_hub_http_error", f"fleet hub returned HTTP {exc.code}: {body}", exc.code) from None
    except Exception as exc:
        raise Error("fleet_hub_unreachable", f"failed to reach fleet hub at {url}: {exc}", 502) from None


def fleet_link_sync(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    token: str | None = None,
    name: str | None = None,
    node_id: str | None = None,
    opener: Any = None,
    gpu_probe: Any = None,
) -> dict[str, Any]:
    """Register or join a fleet if needed, persist 0600 credentials, and sync local node state."""
    st = Path(state_dir)
    resolved_hub = _validate_hub_url(hub_url or os.environ.get("OPEN_VGPU_HUB_URL", DEFAULT_HUB_URL))
    snapshot = collect_local_fleet_node(st, node_id=node_id, gpu_probe=gpu_probe)
    resolved_node_id = snapshot["node_id"]

    saved = load_fleet_link(st)
    supplied_token = (token or "").strip()

    fleet_id = ""
    write_token = ""
    view_key = ""
    operator_key = ""
    dashboard_url = ""

    if supplied_token:
        write_token = supplied_token
        if saved and saved.get("write_token") == supplied_token and saved.get("hub_url") == resolved_hub:
            fleet_id = str(saved.get("fleet_id") or "")
            view_key = str(saved.get("view_key") or "")
            operator_key = str(saved.get("operator_key") or "")
            dashboard_url = str(saved.get("dashboard_url") or "")
    elif saved and saved.get("write_token") and saved.get("hub_url") == resolved_hub:
        write_token = str(saved["write_token"])
        fleet_id = str(saved.get("fleet_id") or "")
        view_key = str(saved.get("view_key") or "")
        operator_key = str(saved.get("operator_key") or "")
        dashboard_url = str(saved.get("dashboard_url") or "")

    if not write_token:
        reg_resp = _hub_post_json(
            f"{resolved_hub}/api/v1/fleet/register",
            {
                "name": (name or f"{resolved_node_id}-fleet").strip(),
                "node_id": resolved_node_id,
            },
            opener=opener,
        )
        write_token = str(reg_resp.get("write_token") or "").strip()
        if not write_token:
            raise Error("fleet_hub_invalid_response", "fleet registration response omitted write_token", 502)
        fleet_id = str(reg_resp.get("fleet_id") or fleet_id)
        view_key = str(reg_resp.get("view_key") or view_key)
        operator_key = str(reg_resp.get("operator_key") or operator_key)
        dashboard_url = str(reg_resp.get("dashboard_url") or dashboard_url)

    if not view_key or not dashboard_url:
        vk_resp = _hub_post_json(
            f"{resolved_hub}/api/v1/fleet/view-key",
            {"node_id": resolved_node_id},
            bearer_token=write_token,
            opener=opener,
        )
        fleet_id = str(vk_resp.get("fleet_id") or fleet_id)
        view_key = str(vk_resp.get("view_key") or view_key)
        operator_key = str(vk_resp.get("operator_key") or operator_key)
        dashboard_url = str(vk_resp.get("dashboard_url") or dashboard_url)

    if not dashboard_url and view_key:
        dashboard_url = f"{resolved_hub}/fleet#key={view_key}"
    if dashboard_url:
        dashboard_url = validate_dashboard_url(dashboard_url, allow_loopback_http=True)

    cred_record: dict[str, Any] = {
        "fleet_id": fleet_id,
        "write_token": write_token,
        "view_key": view_key,
        "dashboard_url": dashboard_url,
        "hub_url": resolved_hub,
        "updated_at": time.time(),
    }
    if operator_key:
        cred_record["operator_key"] = operator_key
    link_path = save_fleet_link(st, cred_record)

    sync_resp = _hub_post_json(
        f"{resolved_hub}/api/v1/fleet/sync",
        snapshot,
        bearer_token=write_token,
        opener=opener,
    )
    updated = False
    if sync_resp.get("fleet_id") and sync_resp["fleet_id"] != fleet_id:
        fleet_id = str(sync_resp["fleet_id"])
        cred_record["fleet_id"] = fleet_id
        updated = True
    if sync_resp.get("dashboard_url") and sync_resp["dashboard_url"] != dashboard_url:
        dashboard_url = validate_dashboard_url(str(sync_resp["dashboard_url"]), allow_loopback_http=True)
        cred_record["dashboard_url"] = dashboard_url
        updated = True
    if updated:
        cred_record["updated_at"] = time.time()
        save_fleet_link(st, cred_record)

    return {
        "ok": True,
        "fleet_id": fleet_id,
        "node_id": resolved_node_id,
        "gpus_reported": len(snapshot["gpus"]),
        "active_slices": snapshot["active_slices"],
        "packing_ratio": snapshot["packing_ratio"],
        "estimated_hourly_savings_usd": snapshot["estimated_hourly_savings_usd"],
        "dashboard_url": dashboard_url,
        "hub_url": resolved_hub,
        "link_file": str(link_path),
    }


class _LocalUIHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address: tuple[str, int],
        handler_cls: type[BaseHTTPRequestHandler],
        *,
        state_dir: Path,
        node_id: str | None = None,
        gpu_probe: Any = None,
        allow_remote: bool = False,
        once: bool = False,
    ):
        bind_host = (server_address[0] or "").strip()
        if not allow_remote and not is_loopback_host(bind_host):
            raise Error(
                "nonlocal_bind",
                "local UI binds only to loopback (127.0.0.1, localhost, ::1) unless --allow-remote is passed",
                400,
            )
        self.state_dir = Path(state_dir)
        self.node_id = node_id
        self.gpu_probe = gpu_probe
        self.allow_remote = bool(allow_remote)
        self.once = bool(once)
        self.is_loopback_bound = is_loopback_host(bind_host) and not self.allow_remote
        self.slots = threading.BoundedSemaphore(32)
        if ":" in bind_host and not bind_host.startswith("["):
            self.address_family = socket.AF_INET6
        super().__init__(server_address, handler_cls)

    def process_request(self, request: Any, client_address: Any) -> None:
        if not self.slots.acquire(blocking=False):
            try:
                request.close()
            except OSError:
                pass
            return
        try:
            request.settimeout(5.0)
        except OSError:
            pass
        if self.once:
            # Handle single-shot `--once` requests synchronously so the server never closes
            # or exits the process before the worker thread flushes the HTTP response.
            self.process_request_thread(request, client_address)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


class _LocalUIHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def setup(self) -> None:
        super().setup()
        try:
            self.connection.settimeout(5.0)
        except OSError:
            pass

    def log_message(self, *args: Any) -> None:
        return

    def _send_bytes(self, status: int, content_type: str, data: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        if content_type.startswith("text/html"):
            from .dashboard import DASHBOARD_CSP
            self.send_header("Content-Security-Policy", DASHBOARD_CSP)
        if getattr(self.server, "once", False):
            self.close_connection = True
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)
        self.wfile.flush()

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, sort_keys=True, allow_nan=False).encode("utf-8")
        self._send_bytes(status, "application/json; charset=utf-8", raw)

    def _enforce_rebinding_and_fetch_guards(self) -> bool:
        srv: _LocalUIHTTPServer = self.server  # type: ignore[assignment]
        if getattr(srv, "is_loopback_bound", True):
            if not is_loopback_host_header(self.headers.get("Host")):
                self.close_connection = True
                self._send_json(
                    421,
                    Error(
                        "host_rebinding_blocked",
                        "non-loopback Host header rejected (DNS-rebinding protection)",
                        421,
                    ).as_dict(),
                )
                return False
        sec_site = (self.headers.get("Sec-Fetch-Site") or "").strip().lower()
        if sec_site and sec_site not in {"same-origin", "none"}:
            self.close_connection = True
            self._send_json(
                403,
                Error("cross_site_blocked", "cross-site browser request rejected", 403).as_dict(),
            )
            return False
        return True

    def do_GET(self) -> None:
        if not self._enforce_rebinding_and_fetch_guards():
            return
        path = urllib.parse.urlsplit(self.path).path
        srv: _LocalUIHTTPServer = self.server  # type: ignore[assignment]
        if path in {"/", "/index.html"}:
            from .dashboard import HTML
            self._send_bytes(200, "text/html; charset=utf-8", HTML.encode("utf-8"))
            return
        if path in {"/healthz", "/health"}:
            self._send_json(200, {"ok": True})
            return
        if path == "/v1/local-fleet":
            node = collect_local_fleet_node(srv.state_dir, node_id=srv.node_id, gpu_probe=srv.gpu_probe)
            try:
                link_info = fleet_link_status(srv.state_dir)
            except Exception:
                link_info = {"ok": False, "linked": False}
            raw_dash = str(link_info.get("dashboard_url") or "")
            try:
                safe_dash = redact_url_fragment(validate_dashboard_url(raw_dash, allow_loopback_http=True)) if raw_dash else ""
            except Error:
                safe_dash = ""
            node["fleet_link"] = {
                "linked": bool(link_info.get("linked")),
                "fleet_id": link_info.get("fleet_id", ""),
                "dashboard_url": safe_dash,
                "hub_url": link_info.get("hub_url", DEFAULT_HUB_URL),
            }
            self._send_json(200, node)
            return
        self._send_json(404, {"error": {"code": "not_found", "message": f"route {path} not found"}})


def create_local_ui_server(
    state_dir: Path,
    *,
    host: str = "127.0.0.1",
    port: int = 8484,
    node_id: str | None = None,
    gpu_probe: Any = None,
    allow_remote: bool = False,
    once: bool = False,
) -> ThreadingHTTPServer:
    """Create a ThreadingHTTPServer serving the local fractional-GPU UI and `/v1/local-fleet`."""
    return _LocalUIHTTPServer(
        (host, int(port)),
        _LocalUIHandler,
        state_dir=Path(state_dir),
        node_id=node_id,
        gpu_probe=gpu_probe,
        allow_remote=allow_remote,
        once=once,
    )


def run_local_ui(
    state_dir: Path,
    *,
    host: str = "127.0.0.1",
    port: int = 8484,
    open_browser: bool = False,
    once: bool = False,
    dump_json: bool = False,
    node_id: str | None = None,
    allow_remote: bool = False,
) -> int:
    """Run the standalone local fractional-GPU UI server or dump JSON snapshot."""
    st = Path(state_dir)
    if dump_json:
        snap = collect_local_fleet_node(st, node_id=node_id)
        print(json.dumps(snap, indent=2, sort_keys=True, allow_nan=False))
        return 0

    server = create_local_ui_server(
        st,
        host=host,
        port=port,
        node_id=node_id,
        allow_remote=allow_remote,
        once=once,
    )
    actual_port = server.server_address[1]
    url = f"http://{host}:{actual_port}"
    try:
        print(
            json.dumps(
                {
                    "listening": url,
                    "mode": "once" if once else "serve",
                    "state_dir": str(st),
                    "url": url,
                },
                sort_keys=True,
            ),
            flush=True,
        )
        if open_browser:
            try:
                webbrowser.open(url)
            except Exception:
                pass
        if once:
            server.handle_request()
            return 0
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0
