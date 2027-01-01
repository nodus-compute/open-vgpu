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
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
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
from .vgpu_oss import (
    OpenVGPUManager,
    _pid_is_alive,
    read_shared_shm_stats,
    save_node_control,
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


def _query_nvidia_smi_compute_apps_mb(*, compute_apps_probe: Any = None) -> dict[int, int]:
    """Return `{pid: used_gpu_memory_mb}` from `nvidia-smi --query-compute-apps` when available."""
    try:
        if compute_apps_probe is not None:
            raw_out = compute_apps_probe()
        else:
            if not shutil.which("nvidia-smi"):
                return {}
            proc = subprocess.run(
                [
                    "nvidia-smi",
                    "--query-compute-apps=pid,used_gpu_memory",
                    "--format=csv,noheader,nounits",
                ],
                capture_output=True,
                text=True,
                timeout=2.0,
            )
            if proc.returncode != 0:
                return {}
            raw_out = proc.stdout
    except Exception:
        return {}

    usage_by_pid: dict[int, int] = {}
    for line in str(raw_out or "").strip().splitlines():
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 2:
            continue
        pid_val = _parse_optional_float(parts[0])
        mem_val = _parse_optional_float(parts[1])
        if pid_val is None or mem_val is None or int(pid_val) <= 0:
            continue
        usage_by_pid[int(pid_val)] = usage_by_pid.get(int(pid_val), 0) + max(0, int(round(mem_val)))
    return usage_by_pid


def _direct_child_pids(parent_pid: int) -> set[int]:
    """Return direct child PIDs of `parent_pid` using `/proc` on Linux or `pgrep -P` fallback."""
    children: set[int] = set()
    if parent_pid <= 0:
        return children
    task_dir = Path(f"/proc/{parent_pid}/task")
    try:
        if task_dir.is_dir():
            for tid_dir in task_dir.iterdir():
                ch_file = tid_dir / "children"
                if ch_file.is_file():
                    for tok in ch_file.read_text(encoding="utf-8", errors="replace").split():
                        if tok.isdigit() and int(tok) > 0:
                            children.add(int(tok))
            return children
    except OSError:
        pass
    if shutil.which("pgrep"):
        try:
            proc = subprocess.run(
                ["pgrep", "-P", str(parent_pid)],
                capture_output=True,
                text=True,
                timeout=1.5,
            )
            if proc.returncode == 0:
                for tok in proc.stdout.split():
                    if tok.strip().isdigit():
                        children.add(int(tok.strip()))
        except Exception:
            pass
    return children


def _read_archived_denials_readonly(state_dir: Path) -> int:
    arch = Path(state_dir) / "oom_denials_archived.json"
    if arch.is_symlink() or not arch.is_file():
        return 0
    try:
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(str(arch), flags)
        try:
            raw = os.read(fd, 4096).decode("utf-8", errors="replace")
        finally:
            os.close(fd)
        doc = json.loads(raw) if raw.strip() else {}
        return max(0, int(doc.get("oom_denials", 0))) if isinstance(doc, dict) else 0
    except Exception:
        return 0


def _load_active_slices(state_dir: Path) -> list[dict[str, Any]]:
    st = Path(state_dir)
    ledger = st / "slices" / "ledger.json"
    if not ledger.is_file() or ledger.is_symlink():
        return []
    return OpenVGPUManager(st).list_slices(active_only=True)


def collect_local_fleet_node(
    state_dir: Path,
    node_id: str | None = None,
    *,
    allow_remote_exec: bool | None = None,
    gpu_probe: Any = None,
    compute_apps_probe: Any = None,
) -> dict[str, Any]:
    """Build the `open_vgpu.fleet.node.v1` snapshot combining physical GPUs and active slices."""
    st = Path(state_dir)
    raw_host = platform.node() or socket.gethostname() or "local-node"
    resolved_node_id = (node_id or raw_host).strip() or "local-node"
    host_name = resolved_node_id if (node_id and node_id.strip()) else raw_host

    gpus_by_idx = _query_nvidia_smi_gpus(gpu_probe=gpu_probe)
    ledger = st / "slices" / "ledger.json"
    has_ledger = ledger.is_file() and not ledger.is_symlink()
    mgr = OpenVGPUManager(st) if has_ledger else None
    raw_slices = mgr.list_slices(active_only=True) if mgr is not None else []

    compute_apps_cache: dict[int, int] | None = None
    slices_by_gpu: dict[int, list[dict[str, Any]]] = {}
    normalized_slices: list[dict[str, Any]] = []
    for rec in raw_slices:
        gpu_idx = int(rec.get("gpu_index", 0))
        mem_mb = max(0, int(rec.get("mem_limit_mb", 0)))
        shm_stats = read_shared_shm_stats(rec.get("shared_path"))
        mem_used_mb = int(shm_stats["mem_used_mb"])
        raw_pid = rec.get("pid")
        pid = int(raw_pid) if isinstance(raw_pid, int) and not isinstance(raw_pid, bool) and raw_pid > 0 else None
        if mem_used_mb == 0 and pid is not None and _pid_is_alive(pid):
            if compute_apps_cache is None:
                if gpu_probe is None or compute_apps_probe is not None:
                    compute_apps_cache = _query_nvidia_smi_compute_apps_mb(compute_apps_probe=compute_apps_probe)
                else:
                    compute_apps_cache = {}
            if compute_apps_cache:
                candidate_pids = {pid} | _direct_child_pids(pid)
                mem_used_mb = sum(compute_apps_cache.get(cp, 0) for cp in candidate_pids)
        sm_raw = rec.get("sm_limit_pct")
        compute_pct = (
            int(sm_raw)
            if isinstance(sm_raw, int) and not isinstance(sm_raw, bool) and 1 <= sm_raw <= 100
            else 0
        )
        slice_denials = max(int(rec.get("oom_denials") or 0), int(shm_stats["oom_denials"]))
        entry: dict[str, Any] = {
            "slice_id": str(rec.get("slice_id", "")),
            "name": str(rec.get("name") or rec.get("slice_id") or "slice"),
            "gpu_index": gpu_idx,
            "mem_limit_mb": mem_mb,
            "mem_used_mb": mem_used_mb,
            "used_mb": mem_used_mb,
            "compute_pct": compute_pct,
            "owner": str(rec.get("owner") or "cli/local"),
            "policy": str(rec.get("policy") or "hard_cap"),
            "command": str(rec.get("command") or ""),
            "pid": pid,
            "oom_denials": slice_denials,
            "state": str(rec.get("state", "reserved")),
            "created_at": float(rec.get("created_at", 0.0)),
        }
        if sm_raw is not None:
            entry["sm_limit_pct"] = int(sm_raw)
        if rec.get("source"):
            entry["source"] = str(rec["source"])
        if rec.get("gpu_total_mb") is not None:
            entry["gpu_total_mb"] = int(rec["gpu_total_mb"])
        slices_by_gpu.setdefault(gpu_idx, []).append(entry)
        normalized_slices.append(entry)

    # Synthesize virtual/offline GPUs on dev workstations without nvidia-smi when active slices exist.
    for gpu_idx, g_slices in sorted(slices_by_gpu.items()):
        if gpu_idx not in gpus_by_idx:
            reserved_sum = sum(int(s["mem_limit_mb"]) for s in g_slices)
            used_sum = sum(int(s["mem_used_mb"]) for s in g_slices)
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
                "memory_used_mb": used_sum,
                "utilization_gpu_pct": 0,
                "temperature_c": None,
                "power_draw_w": None,
            }

    gpu_list: list[dict[str, Any]] = []
    for gpu_idx in sorted(gpus_by_idx):
        base = dict(gpus_by_idx[gpu_idx])
        g_slices = slices_by_gpu.get(gpu_idx, [])
        reserved_mb = sum(int(s["mem_limit_mb"]) for s in g_slices)
        compute_reserved_pct = min(100, sum(int(s.get("compute_pct") or 0) for s in g_slices))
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
            "compute_reserved_pct": compute_reserved_pct,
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
    total_denials = mgr.total_oom_denials() if mgr is not None else _read_archived_denials_readonly(st)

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
        "denials": total_denials,
    }
    payload: dict[str, Any] = {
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
        "denials": total_denials,
        "gpus": gpu_list,
        "slices": normalized_slices,
        **summary,
        "summary": summary,
    }
    if allow_remote_exec is not None:
        payload["allow_remote_exec"] = bool(allow_remote_exec)
    return payload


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
        full_op_url = str(unsealed_obj.get("operator_url") or "")
        base_dash = str(out.get("dashboard_url") or "")
        base_op_url = str(out.get("operator_url") or "")
        if not full_dash and base_dash and view_key:
            full_dash = f"{redact_url_fragment(base_dash)}#key={view_key}"
        elif not full_dash:
            full_dash = base_dash
        if full_dash:
            full_dash = validate_dashboard_url(full_dash, allow_loopback_http=True)
        if not full_op_url and operator_key:
            op_base = redact_url_fragment(base_op_url) or redact_url_fragment(full_dash)
            if not op_base and out.get("hub_url"):
                op_base = f"{str(out['hub_url']).rstrip('/')}/fleet"
            if op_base:
                full_op_url = f"{op_base}#key={operator_key}"
        elif not full_op_url:
            full_op_url = base_op_url
        if full_op_url:
            full_op_url = validate_dashboard_url(full_op_url, allow_loopback_http=True)
        out["write_token"] = write_token
        out["view_key"] = view_key
        if operator_key:
            out["operator_key"] = operator_key
        if full_op_url:
            out["operator_url"] = full_op_url
        out["dashboard_url"] = full_dash
    else:
        # Seamless backward-compatible read for pre-v0.4.0 plaintext fleet_link.json files.
        legacy_dash = str(out.get("dashboard_url") or "").strip()
        if legacy_dash:
            out["dashboard_url"] = validate_dashboard_url(legacy_dash, allow_loopback_http=True)
        legacy_op = str(out.get("operator_url") or "").strip()
        if legacy_op:
            out["operator_url"] = validate_dashboard_url(legacy_op, allow_loopback_http=True)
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
    raw_op_url = str(record.get("operator_url") or "").strip()
    if raw_dash:
        raw_dash = validate_dashboard_url(raw_dash, allow_loopback_http=True)
        if not view_key and "#key=" in raw_dash:
            view_key = raw_dash.split("#key=", 1)[1].strip()
    if not raw_op_url and operator_key:
        op_base = redact_url_fragment(raw_dash)
        if not op_base and record.get("hub_url"):
            op_base = f"{str(record['hub_url']).rstrip('/')}/fleet"
        if op_base:
            raw_op_url = f"{op_base}#key={operator_key}"
    if raw_op_url:
        raw_op_url = validate_dashboard_url(raw_op_url, allow_loopback_http=True)
        if not operator_key and "#key=" in raw_op_url:
            operator_key = raw_op_url.split("#key=", 1)[1].strip()

    master_key = load_or_create_host_master_key(path.parent)
    envelope_dict: dict[str, str] = {
        "dashboard_url": raw_dash,
        "view_key": view_key,
        "write_token": write_token,
    }
    if operator_key:
        envelope_dict["operator_key"] = operator_key
    if raw_op_url:
        envelope_dict["operator_url"] = raw_op_url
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
        if k not in {"write_token", "view_key", "operator_key", "dashboard_url", "operator_url", "tokens_envelope"}
    }
    disk_record["dashboard_url"] = redact_url_fragment(raw_dash)
    if raw_op_url:
        disk_record["operator_url"] = redact_url_fragment(raw_op_url)
    disk_record["tokens_envelope"] = tokens_envelope

    content = (json.dumps(disk_record, indent=2, sort_keys=True) + "\n").encode("utf-8")
    atomic_write_0600(path, content, secure_parent=True, error_code="insecure_fleet_link_file")
    return path


def _fleet_agent_pid_path(state_dir: Path) -> Path:
    st = Path(state_dir)
    if st.is_symlink():
        raise Error("insecure_fleet_pid_file", "state_dir must not be a symlink", 503)
    return st / "fleet_agent.pid"


def fleet_daemon_status(state_dir: Path) -> tuple[bool, int | None]:
    """Check `<state_dir>/fleet_agent.pid` liveness without following symlinks."""
    pid_path = _fleet_agent_pid_path(state_dir)
    if pid_path.is_symlink():
        raise Error("insecure_fleet_pid_file", "fleet_agent.pid must not be a symlink", 503)
    if not pid_path.exists():
        return False, None
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(pid_path), flags)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_fleet_pid_file", "fleet_agent.pid must not be a symlink", 503) from None
        if exc.errno == errno.ENOENT:
            return False, None
        return False, None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise Error("insecure_fleet_pid_file", "fleet_agent.pid must be a regular file", 503)
        raw = os.read(fd, 128).decode("utf-8", errors="replace").strip()
    finally:
        os.close(fd)
    if not raw:
        return False, None
    first = raw.splitlines()[0].strip()
    if not first.isdigit():
        return False, None
    pid = int(first)
    if pid <= 1 or not _pid_is_alive(pid):
        return False, None
    proc_cmd = Path(f"/proc/{pid}/cmdline")
    try:
        if proc_cmd.is_file():
            cmd_bytes = proc_cmd.read_bytes()
            if cmd_bytes and b"open_vgpu" not in cmd_bytes and b"open-vgpu" not in cmd_bytes:
                return False, None
    except OSError:
        pass
    return True, pid


def fleet_link_status(state_dir: Path) -> dict[str, Any]:
    """Inspect saved fleet link status and background daemon liveness without performing network calls."""
    path = _fleet_link_file_path(state_dir)
    saved = load_fleet_link(state_dir)
    daemon_running, daemon_pid = fleet_daemon_status(state_dir)
    if not saved or not saved.get("write_token"):
        return {
            "ok": True,
            "linked": False,
            "daemon_running": daemon_running,
            "daemon_pid": daemon_pid,
            "link_file": str(path),
        }
    raw_dash = str(saved.get("dashboard_url") or "")
    safe_dash = redact_url_fragment(validate_dashboard_url(raw_dash, allow_loopback_http=True)) if raw_dash else ""
    raw_op_url = str(saved.get("operator_url") or "")
    safe_op_url = redact_url_fragment(validate_dashboard_url(raw_op_url, allow_loopback_http=True)) if raw_op_url else ""
    out = {
        "ok": True,
        "linked": True,
        "fleet_id": saved.get("fleet_id", ""),
        "hub_url": saved.get("hub_url", DEFAULT_HUB_URL),
        "dashboard_url": safe_dash,
        "has_write_token": True,
        "has_view_key": bool(saved.get("view_key")),
        "has_operator_key": bool(saved.get("operator_key")),
        "daemon_running": daemon_running,
        "daemon_pid": daemon_pid,
        "link_file": str(path),
    }
    if safe_op_url:
        out["operator_url"] = safe_op_url
    return out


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


def _pythonpath_env(base_env: dict[str, str] | None = None) -> dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    pkg_parent = str(Path(__file__).resolve().parents[1])
    existing = env.get("PYTHONPATH", "")
    parts = [p for p in existing.split(os.pathsep) if p]
    if pkg_parent not in parts:
        parts.insert(0, pkg_parent)
    env["PYTHONPATH"] = os.pathsep.join(parts)
    return env


def _terminate_pid_gracefully(pid: int | None, *, grace_seconds: float = 2.0) -> bool:
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 1 or pid == os.getpid():
        return False
    if not _pid_is_alive(pid):
        return False
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
    deadline = time.monotonic() + max(0.05, grace_seconds)
    while time.monotonic() < deadline:
        if not _pid_is_alive(pid):
            return True
        time.sleep(0.04)
    if _pid_is_alive(pid):
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
        kill_deadline = time.monotonic() + 0.3
        while time.monotonic() < kill_deadline and _pid_is_alive(pid):
            time.sleep(0.02)
    return True


def _open_append_log_0600(log_path: Path):
    if log_path.is_symlink():
        raise Error("insecure_fleet_log_file", f"refusing symlinked log file {log_path}", 503)
    ensure_secure_dir(log_path.parent, error_code="insecure_fleet_log_file")
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(log_path), flags, 0o600)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_fleet_log_file", f"refusing symlinked log file {log_path}", 503) from None
        raise
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode):
        os.close(fd)
        raise Error("insecure_fleet_log_file", f"log file {log_path} must be a regular file", 503)
    os.fchmod(fd, 0o600)
    return os.fdopen(fd, "a", encoding="utf-8")


def _spawn_detached_exec_reserved(state_dir: Path, slice_id: str, argv: list[str]) -> int:
    log_path = state_dir / "slices" / slice_id / "exec.log"
    cmd = [
        sys.executable,
        "-m",
        "open_vgpu.cli",
        "--state-dir",
        str(state_dir),
        "slice",
        "exec-reserved",
        "--slice-id",
        slice_id,
        "--",
        *argv,
    ]
    child_env = _pythonpath_env()
    child_env["OPEN_VGPU_NO_ANALYTICS"] = "1"
    with _open_append_log_0600(log_path) as log_fh:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=log_fh,
            stderr=subprocess.STDOUT,
            env=child_env,
            start_new_session=True,
            close_fds=True,
        )
    threading.Thread(target=proc.wait, name=f"reap-{slice_id}", daemon=True).start()
    return int(proc.pid)


def _mark_slice_exec_spawned(mgr: OpenVGPUManager, slice_id: str, runner_pid: int) -> None:
    with mgr._locked():
        data = mgr._load()
        if slice_id in data:
            data[slice_id]["exec_spawned"] = True
            data[slice_id]["runner_pid"] = int(runner_pid)
            mgr._save(data)


def _wait_briefly_for_slice_running(mgr: OpenVGPUManager, slice_id: str, *, timeout: float = 0.6) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            data = mgr._load()
        except Error:
            return
        rec = data.get(slice_id)
        if not rec or rec.get("state") in {"running", "stopped"}:
            return
        time.sleep(0.02)


def _terminate_and_stop_slice(mgr: OpenVGPUManager, rec: dict[str, Any], *, stop_reason: str) -> None:
    raw_pid = rec.get("pid")
    raw_runner = rec.get("runner_pid")
    if isinstance(raw_pid, int) and not isinstance(raw_pid, bool) and raw_pid > 1:
        _terminate_pid_gracefully(raw_pid)
    if (
        isinstance(raw_runner, int)
        and not isinstance(raw_runner, bool)
        and raw_runner > 1
        and raw_runner != raw_pid
    ):
        _terminate_pid_gracefully(raw_runner)
    try:
        mgr.stop(str(rec["slice_id"]), stop_reason=stop_reason)
    except Error as exc:
        if exc.code != "slice_not_found":
            raise


def _env_truthy(var_name: str) -> bool:
    return os.environ.get(var_name, "").strip().lower() in {"1", "true", "yes", "on"}


def resolve_or_register_fleet_credentials(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    token: str | None = None,
    name: str | None = None,
    node_id: str = "local-node",
    opener: Any = None,
) -> tuple[dict[str, Any], Path]:
    """Resolve fleet credentials from `--token`, env vars, saved 0600 file, or hub registration."""
    st = Path(state_dir)
    resolved_hub = _validate_hub_url(hub_url or os.environ.get("OPEN_VGPU_HUB_URL", DEFAULT_HUB_URL))
    saved = load_fleet_link(st)
    supplied_token = (
        token
        or os.environ.get("OPEN_VGPU_WRITE_TOKEN")
        or os.environ.get("OPEN_VGPU_FLEET_TOKEN")
        or ""
    ).strip()

    fleet_id = ""
    write_token = ""
    view_key = ""
    operator_key = ""
    dashboard_url = ""
    operator_url = ""

    if supplied_token:
        write_token = supplied_token
        if saved and saved.get("write_token") == supplied_token and saved.get("hub_url") == resolved_hub:
            fleet_id = str(saved.get("fleet_id") or "")
            view_key = str(saved.get("view_key") or "")
            operator_key = str(saved.get("operator_key") or "")
            dashboard_url = str(saved.get("dashboard_url") or "")
            operator_url = str(saved.get("operator_url") or "")
    elif saved and saved.get("write_token") and saved.get("hub_url") == resolved_hub:
        write_token = str(saved["write_token"])
        fleet_id = str(saved.get("fleet_id") or "")
        view_key = str(saved.get("view_key") or "")
        operator_key = str(saved.get("operator_key") or "")
        dashboard_url = str(saved.get("dashboard_url") or "")
        operator_url = str(saved.get("operator_url") or "")

    if not write_token:
        reg_resp = _hub_post_json(
            f"{resolved_hub}/api/v1/fleet/register",
            {
                "name": (name or f"{node_id}-fleet").strip(),
                "node_id": node_id,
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
        operator_url = str(reg_resp.get("operator_url") or operator_url)

    if not view_key or not dashboard_url:
        vk_resp = _hub_post_json(
            f"{resolved_hub}/api/v1/fleet/view-key",
            {"node_id": node_id},
            bearer_token=write_token,
            opener=opener,
        )
        fleet_id = str(vk_resp.get("fleet_id") or fleet_id)
        view_key = str(vk_resp.get("view_key") or view_key)
        operator_key = str(vk_resp.get("operator_key") or operator_key)
        dashboard_url = str(vk_resp.get("dashboard_url") or dashboard_url)
        operator_url = str(vk_resp.get("operator_url") or operator_url)

    if not dashboard_url and view_key:
        dashboard_url = f"{resolved_hub}/fleet#key={view_key}"
    if dashboard_url:
        dashboard_url = validate_dashboard_url(dashboard_url, allow_loopback_http=True)

    if not operator_url and operator_key:
        op_base = redact_url_fragment(dashboard_url) or f"{resolved_hub}/fleet"
        operator_url = f"{op_base}#key={operator_key}"
    if operator_url:
        operator_url = validate_dashboard_url(operator_url, allow_loopback_http=True)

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
    if operator_url:
        cred_record["operator_url"] = operator_url
    link_path = save_fleet_link(st, cred_record)
    return cred_record, link_path


def _reconcile_fleet_directives(
    state_dir: Path,
    *,
    resolved_node_id: str,
    snapshot: dict[str, Any],
    sync_resp: dict[str, Any],
    allow_remote_exec: bool,
    gpu_probe: Any = None,
) -> tuple[bool, list[dict[str, str]]]:
    """Apply node cordon policy, desired_stops, and desired_workloads returned by the Fleet Hub."""
    raw_sched = str(sync_resp.get("schedulable") or "active").strip().lower()
    if raw_sched not in {"active", "cordoned", "draining"}:
        raw_sched = "active"
    raw_policy_obj = sync_resp.get("policy")
    policy_obj = raw_policy_obj if isinstance(raw_policy_obj, dict) else {}
    resolved_default_policy = str(
        policy_obj.get("default_policy") or sync_resp.get("default_policy") or "hard_cap"
    ).strip() or "hard_cap"
    ctrl_doc: dict[str, Any] = {
        "schedulable": raw_sched,
        "label": str(sync_resp.get("label") or ""),
        "default_policy": resolved_default_policy,
        "node_id": resolved_node_id,
        "updated_at": time.time(),
    }
    raw_def_mem = policy_obj.get("default_mem_mb")
    if isinstance(raw_def_mem, int) and not isinstance(raw_def_mem, bool) and raw_def_mem >= 256:
        ctrl_doc["default_mem_mb"] = int(raw_def_mem)
    raw_def_sm = policy_obj.get("default_sm_pct")
    if isinstance(raw_def_sm, int) and not isinstance(raw_def_sm, bool) and 1 <= raw_def_sm <= 100:
        ctrl_doc["default_sm_pct"] = int(raw_def_sm)
    raw_headroom = policy_obj.get("headroom_mb")
    if isinstance(raw_headroom, int) and not isinstance(raw_headroom, bool) and raw_headroom >= 0:
        ctrl_doc["headroom_mb"] = int(raw_headroom)
    raw_max_slices = policy_obj.get("max_slices_per_gpu")
    if isinstance(raw_max_slices, int) and not isinstance(raw_max_slices, bool) and 1 <= raw_max_slices <= 32:
        ctrl_doc["max_slices_per_gpu"] = int(raw_max_slices)
    raw_enforce_sm = policy_obj.get("enforce_sm_cap")
    if isinstance(raw_enforce_sm, bool):
        ctrl_doc["enforce_sm_cap"] = raw_enforce_sm
    save_node_control(state_dir, ctrl_doc)

    stop_targets: set[str] = set()
    for item in sync_resp.get("desired_stops") or []:
        if isinstance(item, str) and item.strip():
            stop_targets.add(item.strip())
        elif isinstance(item, dict):
            target_node = str(item.get("node_id") or "").strip()
            if target_node and target_node != resolved_node_id:
                continue
            for key in ("slice_id", "workload_id", "id", "name"):
                val = str(item.get(key) or "").strip()
                if val:
                    stop_targets.add(val)

    raw_desired = sync_resp.get("desired_workloads")
    has_desired_list = isinstance(raw_desired, list)
    desired_for_node: list[dict[str, Any]] = []
    desired_ids: set[str] = set()
    if has_desired_list:
        for w in raw_desired:  # type: ignore[union-attr]
            if not isinstance(w, dict):
                continue
            if str(w.get("node_id") or "").strip() != resolved_node_id:
                continue
            wid = str(w.get("workload_id") or w.get("slice_id") or "").strip()
            if not wid:
                continue
            desired_ids.add(wid)
            desired_for_node.append(w)

    ledger = state_dir / "slices" / "ledger.json"
    has_ledger = ledger.is_file() and not ledger.is_symlink()
    if not stop_targets and not desired_for_node and not (has_desired_list and has_ledger):
        return False, []

    mgr = OpenVGPUManager(state_dir)
    mutated = False
    errors: list[dict[str, str]] = []

    for rec in mgr.list_slices(active_only=True):
        sid = str(rec.get("slice_id") or "")
        sname = str(rec.get("name") or "")
        if sid in stop_targets or (sname and sname in stop_targets):
            _terminate_and_stop_slice(mgr, rec, stop_reason="remote_stop")
            mutated = True
        elif has_desired_list and rec.get("source") == "console" and sid not in desired_ids:
            _terminate_and_stop_slice(mgr, rec, stop_reason="console_released")
            mutated = True

    if desired_for_node:
        all_by_id = {str(r["slice_id"]): r for r in mgr.list_slices(active_only=False)}
        gpu_totals = {
            int(g["index"]): int(g["memory_total_mb"])
            for g in snapshot.get("gpus") or []
            if isinstance(g, dict) and "index" in g and "memory_total_mb" in g
        }
        has_nvidia_smi = gpu_probe is None and shutil.which("nvidia-smi") is not None
        for w in desired_for_node:
            wid = str(w.get("workload_id") or w.get("slice_id") or "").strip()
            if not wid or wid in stop_targets:
                continue
            w_state = str(w.get("state") or "scheduled").strip().lower()
            if w_state in {"stopped", "released", "completed", "failed"}:
                continue
            existing = all_by_id.get(wid)
            if existing is not None:
                continue
            try:
                gpu_idx = int(w.get("gpu_index") or 0)
                mem_mb = int(w.get("mem_limit_mb") or 0)
                raw_cmd = str(w.get("command") or "").strip()
                argv: list[str] = []
                if allow_remote_exec and raw_cmd:
                    argv = shlex.split(raw_cmd)
                    if not argv:
                        raise Error("invalid_workload_command", f"empty command for workload {wid}", 400)
                gpu_total_mb = gpu_totals.get(gpu_idx)
                if gpu_total_mb is None:
                    if w.get("gpu_total_mb") is not None:
                        gpu_total_mb = int(w["gpu_total_mb"])
                    elif not has_nvidia_smi:
                        gpu_total_mb = max(81920, mem_mb + 512)
                created = mgr.create(
                    slice_id=wid,
                    name=str(w.get("name") or wid),
                    gpu_index=gpu_idx,
                    mem_limit_mb=mem_mb,
                    gpu_total_mb=gpu_total_mb,
                    sm_limit_pct=w.get("compute_pct"),
                    owner=str(w.get("owner") or "console/default"),
                    policy=str(w.get("policy") or "hard_cap"),
                    source="console",
                    command=raw_cmd,
                )
                all_by_id[wid] = created
                mutated = True
                if allow_remote_exec and argv:
                    runner_pid = _spawn_detached_exec_reserved(state_dir, wid, argv)
                    _mark_slice_exec_spawned(mgr, wid, runner_pid)
                    _wait_briefly_for_slice_running(mgr, wid)
            except (Error, ValueError, OSError) as exc:
                errors.append({"workload_id": wid, "error": str(exc)})

    return mutated, errors


def fleet_link_sync(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    token: str | None = None,
    name: str | None = None,
    node_id: str | None = None,
    allow_remote_exec: bool | None = None,
    opener: Any = None,
    gpu_probe: Any = None,
) -> dict[str, Any]:
    """Register or join a fleet if needed, persist 0600 credentials, sync node state, and reconcile directives."""
    st = Path(state_dir)
    effective_remote_exec = _env_truthy("OPEN_VGPU_ALLOW_REMOTE_EXEC") if allow_remote_exec is None else bool(allow_remote_exec)
    snapshot = collect_local_fleet_node(
        st,
        node_id=node_id,
        allow_remote_exec=effective_remote_exec,
        gpu_probe=gpu_probe,
    )
    resolved_node_id = snapshot["node_id"]

    cred_record, link_path = resolve_or_register_fleet_credentials(
        st,
        hub_url=hub_url,
        token=token,
        name=name,
        node_id=resolved_node_id,
        opener=opener,
    )
    resolved_hub = str(cred_record["hub_url"])
    write_token = str(cred_record["write_token"])
    fleet_id = str(cred_record.get("fleet_id") or "")
    dashboard_url = str(cred_record.get("dashboard_url") or "")
    operator_url = str(cred_record.get("operator_url") or "")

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
    if sync_resp.get("operator_url") and sync_resp["operator_url"] != operator_url:
        operator_url = validate_dashboard_url(str(sync_resp["operator_url"]), allow_loopback_http=True)
        cred_record["operator_url"] = operator_url
        updated = True
    if not operator_url and cred_record.get("operator_key"):
        op_base = redact_url_fragment(dashboard_url) or f"{resolved_hub}/fleet"
        operator_url = validate_dashboard_url(f"{op_base}#key={cred_record['operator_key']}", allow_loopback_http=True)
        cred_record["operator_url"] = operator_url
        updated = True
    if updated:
        cred_record["updated_at"] = time.time()
        save_fleet_link(st, cred_record)

    mutated, reconcile_errors = _reconcile_fleet_directives(
        st,
        resolved_node_id=resolved_node_id,
        snapshot=snapshot,
        sync_resp=sync_resp,
        allow_remote_exec=effective_remote_exec,
        gpu_probe=gpu_probe,
    )
    if mutated:
        snapshot = collect_local_fleet_node(
            st,
            node_id=node_id,
            allow_remote_exec=effective_remote_exec,
            gpu_probe=gpu_probe,
        )
        _hub_post_json(
            f"{resolved_hub}/api/v1/fleet/sync",
            snapshot,
            bearer_token=write_token,
            opener=opener,
        )

    out: dict[str, Any] = {
        "ok": True,
        "fleet_id": fleet_id,
        "node_id": resolved_node_id,
        "gpus_reported": len(snapshot["gpus"]),
        "active_slices": snapshot["active_slices"],
        "denials": snapshot["denials"],
        "packing_ratio": snapshot["packing_ratio"],
        "estimated_hourly_savings_usd": snapshot["estimated_hourly_savings_usd"],
        "schedulable": str(sync_resp.get("schedulable") or "active"),
        "dashboard_url": dashboard_url,
        "operator_url": operator_url,
        "hub_url": resolved_hub,
        "link_file": str(link_path),
    }
    if reconcile_errors:
        out["reconciliation_errors"] = reconcile_errors
    return out


def fleet_daemon_stop(state_dir: Path) -> dict[str, Any]:
    """Terminate the running background fleet sync daemon safely and remove `fleet_agent.pid`."""
    pid_path = _fleet_agent_pid_path(state_dir)
    if pid_path.is_symlink():
        raise Error("insecure_fleet_pid_file", "refusing to unlink symlink at fleet_agent.pid", 503)
    running, pid = fleet_daemon_status(state_dir)
    stopped = False
    if running and pid is not None:
        stopped = _terminate_pid_gracefully(pid)
    if pid_path.exists():
        info = pid_path.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise Error("insecure_fleet_pid_file", "refusing to unlink non-regular fleet_agent.pid", 503)
        pid_path.unlink(missing_ok=True)
    return {
        "ok": True,
        "stopped": stopped,
        "daemon_running": False,
        "daemon_pid": pid if stopped else None,
        "pid_file": str(pid_path),
    }


def _spawn_fleet_watch_daemon_process(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    node_id: str | None = None,
    interval: float = 10.0,
    allow_remote_exec: bool = False,
) -> tuple[int, Path, Path]:
    st = Path(state_dir)
    fleet_daemon_stop(st)
    pid_path = _fleet_agent_pid_path(st)
    log_path = st / "fleet_agent.log"
    cmd = [
        sys.executable,
        "-m",
        "open_vgpu.cli",
        "--state-dir",
        str(st),
        "link",
        "--watch",
        "--interval",
        str(interval),
    ]
    if hub_url:
        cmd.extend(["--hub-url", hub_url])
    if node_id:
        cmd.extend(["--node-id", node_id])
    if allow_remote_exec:
        cmd.append("--allow-remote-exec")
    daemon_env = _pythonpath_env()
    daemon_env["OPEN_VGPU_NO_ANALYTICS"] = "1"
    with _open_append_log_0600(log_path) as log_fh:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=log_fh,
            stderr=subprocess.STDOUT,
            env=daemon_env,
            start_new_session=True,
            close_fds=True,
        )
    atomic_write_0600(
        pid_path,
        f"{proc.pid}\n".encode("utf-8"),
        secure_parent=True,
        error_code="insecure_fleet_pid_file",
    )
    threading.Thread(target=proc.wait, name="reap-fleet-daemon", daemon=True).start()
    return int(proc.pid), pid_path, log_path


def fleet_link_start_daemon(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    token: str | None = None,
    name: str | None = None,
    node_id: str | None = None,
    interval: float = 10.0,
    allow_remote_exec: bool | None = None,
    opener: Any = None,
    gpu_probe: Any = None,
) -> dict[str, Any]:
    """Run one synchronous fail-fast fleet sync, then spawn the background `--watch` agent daemon."""
    st = Path(state_dir)
    if interval <= 0:
        raise Error("invalid_request", "--interval must be positive", 400)
    effective_remote_exec = _env_truthy("OPEN_VGPU_ALLOW_REMOTE_EXEC") if allow_remote_exec is None else bool(allow_remote_exec)
    sync_res = fleet_link_sync(
        st,
        hub_url=hub_url,
        token=token,
        name=name,
        node_id=node_id,
        allow_remote_exec=effective_remote_exec,
        opener=opener,
        gpu_probe=gpu_probe,
    )
    daemon_pid, pid_path, log_path = _spawn_fleet_watch_daemon_process(
        st,
        hub_url=hub_url,
        node_id=node_id,
        interval=interval,
        allow_remote_exec=effective_remote_exec,
    )
    return {
        **sync_res,
        "daemon_pid": daemon_pid,
        "daemon_running": True,
        "pid_file": str(pid_path),
        "log_file": str(log_path),
    }


def fleet_link_watch_loop(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    token: str | None = None,
    name: str | None = None,
    node_id: str | None = None,
    interval: float = 10.0,
    allow_remote_exec: bool | None = None,
    max_iterations: int | None = None,
    opener: Any = None,
    gpu_probe: Any = None,
) -> int:
    """Run resilient continuous fleet sync loop catching transient errors and SIGTERM/SIGINT cleanly."""
    st = Path(state_dir)
    if interval <= 0:
        raise Error("invalid_request", "--interval must be positive", 400)
    _validate_hub_url(hub_url or os.environ.get("OPEN_VGPU_HUB_URL", DEFAULT_HUB_URL))
    effective_remote_exec = _env_truthy("OPEN_VGPU_ALLOW_REMOTE_EXEC") if allow_remote_exec is None else bool(allow_remote_exec)

    stop_event = threading.Event()
    previous_handlers: dict[int, Any] = {}
    if threading.current_thread() is threading.main_thread():
        def _on_stop_signal(_signum: int, _frame: Any) -> None:
            stop_event.set()

        for sig in (signal.SIGTERM, signal.SIGINT):
            previous_handlers[sig] = signal.signal(sig, _on_stop_signal)

    iteration = 0
    first_token = token
    try:
        while not stop_event.is_set():
            iteration += 1
            try:
                res = fleet_link_sync(
                    st,
                    hub_url=hub_url,
                    token=first_token,
                    name=name,
                    node_id=node_id,
                    allow_remote_exec=effective_remote_exec,
                    opener=opener,
                    gpu_probe=gpu_probe,
                )
                first_token = None
                print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False), flush=True)
            except KeyboardInterrupt:
                stop_event.set()
                break
            except Exception as exc:
                ts = datetime.now(timezone.utc).isoformat()
                print(f"[{ts}] warning: fleet sync iteration failed: {exc}", file=sys.stderr, flush=True)
            if max_iterations is not None and iteration >= max_iterations:
                break
            if stop_event.wait(interval):
                break
    finally:
        for sig, handler in previous_handlers.items():
            signal.signal(sig, handler)
        pid_path = st / "fleet_agent.pid"
        try:
            if not pid_path.is_symlink() and pid_path.is_file():
                recorded = pid_path.read_text(encoding="utf-8").strip()
                if recorded == str(os.getpid()):
                    pid_path.unlink(missing_ok=True)
        except OSError:
            pass
    return 0


def _systemd_available() -> bool:
    return (
        (platform.system() or "").lower() == "linux"
        and shutil.which("systemctl") is not None
        and Path("/run/systemd/system").is_dir()
    )


def _build_systemd_unit_content(
    state_dir: Path,
    *,
    hub_url: str | None,
    node_id: str | None,
    interval: float,
    allow_remote_exec: bool,
    is_root: bool,
) -> str:
    exec_parts = [
        sys.executable,
        "-m",
        "open_vgpu.cli",
        "--state-dir",
        str(state_dir),
        "link",
        "--watch",
        "--interval",
        str(interval),
    ]
    if hub_url:
        exec_parts.extend(["--hub-url", hub_url])
    if node_id:
        exec_parts.extend(["--node-id", node_id])
    if allow_remote_exec:
        exec_parts.append("--allow-remote-exec")
    exec_line = " ".join(shlex.quote(part) for part in exec_parts)
    pkg_parent = str(Path(__file__).resolve().parents[1])
    wanted_by = "multi-user.target" if is_root else "default.target"
    return (
        "[Unit]\n"
        "Description=open-vgpu Fleet Telemetry and Control-Plane Sync Agent\n"
        "After=network-online.target\n"
        "Wants=network-online.target\n\n"
        "[Service]\n"
        "Type=simple\n"
        f"Environment=\"OPEN_VGPU_STATE_DIR={state_dir}\"\n"
        f"Environment=\"PYTHONPATH={pkg_parent}\"\n"
        "Environment=\"OPEN_VGPU_NO_ANALYTICS=1\"\n"
        f"ExecStart={exec_line}\n"
        "Restart=always\n"
        "RestartSec=5\n"
        "UMask=0077\n\n"
        "[Install]\n"
        f"WantedBy={wanted_by}\n"
    )


def fleet_install_service(
    state_dir: Path,
    *,
    hub_url: str | None = None,
    token: str | None = None,
    name: str | None = None,
    node_id: str | None = None,
    interval: float = 10.0,
    allow_remote_exec: bool | None = None,
    unit_dir_override: Path | None = None,
    opener: Any = None,
    gpu_probe: Any = None,
) -> dict[str, Any]:
    """Install and start `open-vgpu-fleet.service` via systemd on Linux, falling back cleanly to `--daemon`."""
    st = Path(state_dir)
    if interval <= 0:
        raise Error("invalid_request", "--interval must be positive", 400)
    effective_remote_exec = _env_truthy("OPEN_VGPU_ALLOW_REMOTE_EXEC") if allow_remote_exec is None else bool(allow_remote_exec)
    sync_res = fleet_link_sync(
        st,
        hub_url=hub_url,
        token=token,
        name=name,
        node_id=node_id,
        allow_remote_exec=effective_remote_exec,
        opener=opener,
        gpu_probe=gpu_probe,
    )

    if _systemd_available():
        is_root = os.geteuid() == 0
        if unit_dir_override is not None:
            unit_dir = Path(unit_dir_override)
        elif is_root:
            unit_dir = Path("/etc/systemd/system")
        else:
            xdg_cfg = Path(os.environ.get("XDG_CONFIG_HOME") or (Path.home() / ".config"))
            unit_dir = xdg_cfg / "systemd" / "user"
        unit_path = unit_dir / "open-vgpu-fleet.service"
        systemctl_cmd = ["systemctl"] if is_root else ["systemctl", "--user"]
        try:
            if unit_dir.is_symlink() or unit_path.is_symlink():
                raise Error("insecure_service_unit", f"refusing symlinked systemd unit path {unit_path}", 503)
            unit_dir.mkdir(parents=True, exist_ok=True)
            unit_body = _build_systemd_unit_content(
                st,
                hub_url=hub_url,
                node_id=node_id,
                interval=interval,
                allow_remote_exec=effective_remote_exec,
                is_root=is_root,
            ).encode("utf-8")
            tmp_unit = unit_dir / f".open-vgpu-fleet.service.{os.getpid()}.tmp"
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(str(tmp_unit), flags, 0o644)
            try:
                os.write(fd, unit_body)
                os.fsync(fd)
                os.fchmod(fd, 0o644)
            finally:
                os.close(fd)
            os.replace(tmp_unit, unit_path)
            reload_proc = subprocess.run([*systemctl_cmd, "daemon-reload"], capture_output=True, text=True, timeout=15)
            enable_proc = subprocess.run(
                [*systemctl_cmd, "enable", "--now", "open-vgpu-fleet.service"],
                capture_output=True,
                text=True,
                timeout=15,
            )
            if reload_proc.returncode == 0 and enable_proc.returncode == 0:
                return {
                    **sync_res,
                    "service_mode": "systemd-system" if is_root else "systemd-user",
                    "service_name": "open-vgpu-fleet.service",
                    "unit_file": str(unit_path),
                    "daemon_running": True,
                }
        except Error:
            raise
        except Exception:
            pass

    daemon_pid, pid_path, log_path = _spawn_fleet_watch_daemon_process(
        st,
        hub_url=hub_url,
        node_id=node_id,
        interval=interval,
        allow_remote_exec=effective_remote_exec,
    )
    return {
        **sync_res,
        "service_mode": "daemon_fallback",
        "daemon_pid": daemon_pid,
        "daemon_running": True,
        "pid_file": str(pid_path),
        "log_file": str(log_path),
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
