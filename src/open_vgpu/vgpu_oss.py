"""Open-source software vGPU slice runner backed by libopenvgpu.so.

Enforces hard per-device VRAM caps across all 8 CUDA allocation APIs on any NVIDIA GPU
(A10, L40S, A6000, RTX 4090, A100, H100, B200, B300) without driver or framework changes.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .errors import Error

_MEM_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*([kmgt]?i?b?)?\s*$", re.IGNORECASE)


def parse_mem_mb(spec: str | int | float) -> int:
    if isinstance(spec, (int, float)) and not isinstance(spec, bool):
        val = int(spec)
        if val <= 0:
            raise Error("invalid_request", "memory limit must be positive", 400)
        return val
    if not isinstance(spec, str) or not spec.strip():
        raise Error("invalid_request", "memory limit must be a size like 12g or 8192m", 400)
    m = _MEM_RE.match(spec)
    if not m:
        raise Error("invalid_request", f"invalid memory size: {spec!r}", 400)
    num = float(m.group(1))
    unit = (m.group(2) or "m").lower()
    if unit in {"m", "mb", "mib"}:
        mb = int(num)
    elif unit in {"g", "gb", "gib"}:
        mb = int(num * 1024)
    elif unit in {"k", "kb", "kib"}:
        mb = max(1, int(num / 1024))
    elif unit in {"t", "tb", "tib"}:
        mb = int(num * 1024 * 1024)
    else:
        raise Error("invalid_request", f"unsupported memory unit in {spec!r}", 400)
    if mb <= 0:
        raise Error("invalid_request", "memory limit must be positive", 400)
    return mb


def _shim_src_dir() -> Path:
    here = Path(__file__).resolve()
    bundled = here.parent / "_shim"
    for cand in (here.parents[2] / "shim", here.parents[1] / "shim", bundled, Path.cwd() / "shim"):
        if (cand / "openvgpu.c").is_file():
            return cand
    return Path("/opt/open-vgpu/shim")


def ensure_open_shim(build_dir: Path | None = None) -> Path:
    if Path("/opt/open-vgpu/lib/libopenvgpu.so").is_file() and build_dir is None:
        return Path("/opt/open-vgpu/lib/libopenvgpu.so")
    src = _shim_src_dir()
    if build_dir is not None:
        out = Path(build_dir)
    elif src.name == "_shim" or not os.access(src, os.W_OK):
        state_base = Path(os.environ.get("OPEN_VGPU_STATE_DIR", Path.home() / ".local/state/open-vgpu"))
        out = state_base / "shim"
    else:
        out = src / "build"
    lib = out / "libopenvgpu.so"
    if lib.is_file():
        return lib
    build_sh = src / "build.sh"
    if not build_sh.is_file():
        raise Error("shim_missing", f"libopenvgpu.so source not found at {src}", 503)
    out.mkdir(parents=True, exist_ok=True)
    proc = subprocess.run(["sh", str(build_sh), str(out)], capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        raise Error("shim_build_failed", proc.stderr.strip() or proc.stdout.strip(), 500)
    return lib


class OpenVGPUManager:
    """Manages local open-source software vGPU slices (hard VRAM fence + shared cap)."""

    def __init__(self, state_dir: Path, *, headroom_mb: int = 512):
        self.state_dir = Path(state_dir)
        self.vgpu_dir = self.state_dir / "slices"
        self.vgpu_dir.mkdir(parents=True, exist_ok=True)
        self.ledger_path = self.vgpu_dir / "ledger.json"
        self.headroom_mb = headroom_mb

    def _load(self) -> dict[str, dict[str, Any]]:
        try:
            data = json.loads(self.ledger_path.read_text())
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            data = None
        # An unreadable ledger may hold live reservations, so never treat it as empty.
        if not isinstance(data, dict) or not all(isinstance(rec, dict) for rec in data.values()):
            raise Error("slice_ledger_unreadable", f"cannot read slice ledger {self.ledger_path}; repair it before managing slices", 503)
        return data

    @contextmanager
    def _locked(self):
        """Serialize ledger read-modify-write across processes sharing this state directory."""
        with open(self.vgpu_dir / "ledger.lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def _save(self, data: dict[str, dict[str, Any]]) -> None:
        tmp = self.ledger_path.with_suffix(".tmp")
        with open(tmp, "w") as f:  # durable before the rename, so a crash never leaves an empty ledger
            f.write(json.dumps(data, indent=2, sort_keys=True))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.ledger_path)

    @staticmethod
    def query_gpu_mem_mb(gpu_index: int) -> int:
        if not shutil.which("nvidia-smi"):
            raise Error("gpu_not_found", "nvidia-smi not found (pass --gpu-total-mb for offline testing)", 503)
        proc = subprocess.run(
            ["nvidia-smi", "--query-gpu=index,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=5,
        )
        for line in proc.stdout.strip().splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 2 and int(parts[0]) == gpu_index:
                return int(float(parts[1]))
        raise Error("gpu_not_found", f"GPU index {gpu_index} not found", 404)

    def committed_mb(self, gpu_index: int) -> int:
        return sum(
            int(s.get("mem_limit_mb", 0))
            for s in self._load().values()
            if s.get("gpu_index") == gpu_index and s.get("state") in {"reserved", "running"}
        )

    def create(self, *, gpu_index: int, mem_limit_mb: int, name: str = "", gpu_total_mb: int | None = None) -> dict[str, Any]:
        total = gpu_total_mb if gpu_total_mb is not None else self.query_gpu_mem_mb(gpu_index)
        with self._locked():
            committed = self.committed_mb(gpu_index)
            usable = max(0, total - self.headroom_mb)
            if committed + mem_limit_mb > usable:
                raise Error(
                    "insufficient_gpu_memory",
                    f"GPU {gpu_index} cannot admit {mem_limit_mb} MiB ({committed} MiB already committed of {usable} MiB usable). "
                    "Tip: need >100% combined peak VRAM across models? Nodus Fabric adds CUDA VMM memory ballooning (open-vgpu share on).",
                    409,
                )
            sid = f"vgpu-{uuid.uuid4().hex[:10]}"
            sdir = self.vgpu_dir / sid
            sdir.mkdir(parents=True, exist_ok=True)
            rec = {
                "slice_id": sid,
                "name": name or sid,
                "gpu_index": gpu_index,
                "mem_limit_mb": mem_limit_mb,
                "shared_path": str(sdir / "shared.shm"),
                "state": "reserved",
                "created_at": time.time(),
            }
            data = self._load()
            data[sid] = rec
            self._save(data)
        return rec

    def list_slices(self, *, active_only: bool = False) -> list[dict[str, Any]]:
        out = [
            r for r in self._load().values()
            if not active_only or r.get("state") in {"reserved", "running"}
        ]
        return sorted(out, key=lambda r: r.get("created_at", 0.0))

    def stop(self, slice_id: str) -> dict[str, Any]:
        with self._locked():
            data = self._load()
            if slice_id not in data:
                raise Error("slice_not_found", f"slice {slice_id} not found", 404)
            data[slice_id]["state"] = "stopped"
            data[slice_id]["stopped_at"] = time.time()
            self._save(data)
            return data[slice_id]

    def run_in_slice(self, *, gpu_index: int, mem_limit_mb: int, command: list[str], gpu_total_mb: int | None = None) -> int:
        """Run a local command inside a hard-fenced open-vgpu memory slice."""
        if not command:
            raise Error("invalid_request", "provide a command after -- (for example: open-vgpu slice run --gpu 0 --mem 12g -- python3 train.py)", 400)
        lib = ensure_open_shim(self.state_dir / "bin")
        rec = self.create(gpu_index=gpu_index, mem_limit_mb=mem_limit_mb, gpu_total_mb=gpu_total_mb)
        env = os.environ.copy()
        env["CUDA_VISIBLE_DEVICES"] = str(gpu_index)
        env["LD_PRELOAD"] = str(lib)
        env["VGPU_MEM_LIMIT_MB"] = str(mem_limit_mb)
        env["VGPU_SHARED"] = rec["shared_path"]
        proc = None
        previous = {}
        try:
            proc = subprocess.Popen(command, env=env)
            # A supervisor stops the job with SIGTERM or SIGHUP: pass it on so the
            # workload exits and the slice below is released.
            if threading.current_thread() is threading.main_thread():
                for signum in (signal.SIGTERM, signal.SIGHUP):
                    previous[signum] = signal.signal(signum, lambda received, _frame: proc.send_signal(received))
            code = proc.wait()
            return 128 - code if code < 0 else code
        except BaseException:
            if proc is not None:
                proc.kill()
                proc.wait()
            raise
        finally:
            for signum, handler in previous.items():
                signal.signal(signum, handler)
            try:
                self.stop(rec["slice_id"])
            except Error as exc:  # keep the workload's exit code; the slice stays reserved
                print(f"warning: could not release slice {rec['slice_id']}: {exc}", file=sys.stderr)
