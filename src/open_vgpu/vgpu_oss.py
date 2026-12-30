"""Open-source software vGPU slice runner backed by libopenvgpu.so.

Enforces hard per-device VRAM caps across all 8 CUDA allocation APIs on any NVIDIA GPU
(A10, L40S, A6000, RTX 4090, A100, H100, B200, B300) without driver or framework changes.
"""
from __future__ import annotations

import fcntl
import json
import os
import posixpath
import re
import shutil
import signal
import stat
import subprocess
import sys
import threading
import time
import uuid
from collections.abc import Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from .crypto import atomic_write_0600, ensure_secure_dir
from .errors import Error

_MEM_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*([kmgt]?i?b?)?\s*$", re.IGNORECASE)
MAX_SLICE_MEM_MB = 16777216
DANGEROUS_LOADER_ENV_VARS = (
    "LD_AUDIT",
    "CUDA_INJECTION64_PATH",
    "CUDA_INJECTION32_PATH",
    "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE",
    "CUDA_MPS_PIPE_DIRECTORY",
    "CUDA_MPS_LOG_DIRECTORY",
)
DANGEROUS_LOADER_ENV_PREFIXES = (
    "NV_COMPUTE_SANITIZER_",
    "CU_HOOK_",
)
SCRUBBED_SLICE_LIMIT_ENV_VARS = (
    "CUDA_DEVICE_MEMORY_LIMIT",
    *(f"CUDA_DEVICE_MEMORY_LIMIT_{i}" for i in range(16)),
    "VGPU_RESERVE",
    "VGPU_MEM_LIMIT_MB",
    "VGPU_MEM_LIMIT",
    "VGPU_SM_LIMIT",
    "VGPU_COMPUTE_PCT",
    "VGPU_COMPUTE_ENFORCE",
    "CUDA_DEVICE_SM_LIMIT",
    "CUDA_MPS_ACTIVE_THREAD_PERCENTAGE",
    "CUDA_MPS_PINNED_DEVICE_MEM_LIMIT",
)
_UNSAFE_LIB_DIR_PREFIXES = (
    "/tmp",
    "/private/tmp",
    "/var/tmp",
    "/private/var/tmp",
    "/dev/shm",
)


def sanitize_ld_library_path(raw_path: str) -> tuple[str, list[str]]:
    """Strip empty, relative, temp/shm, untrusted-symlink, or world-writable LD_LIBRARY_PATH entries."""
    if not raw_path:
        return "", []
    kept: list[str] = []
    removed: list[str] = []
    trusted_uids = {0, os.geteuid()}
    for seg in raw_path.split(":"):
        s = seg.strip()
        if not s or not s.startswith("/"):
            removed.append(seg)
            continue
        norm = posixpath.normpath(s)
        if any(norm == p or norm.startswith(p + "/") for p in _UNSAFE_LIB_DIR_PREFIXES):
            removed.append(seg)
            continue
        try:
            if os.path.lexists(norm):
                st = os.lstat(norm)
                if stat.S_ISLNK(st.st_mode):
                    if st.st_uid not in trusted_uids:
                        removed.append(seg)
                        continue
                    real = posixpath.normpath(os.path.realpath(norm))
                    if not real.startswith("/") or any(
                        real == p or real.startswith(p + "/") for p in _UNSAFE_LIB_DIR_PREFIXES
                    ):
                        removed.append(seg)
                        continue
                    rst = os.stat(real)
                    if not stat.S_ISDIR(rst.st_mode) or rst.st_uid not in trusted_uids or (rst.st_mode & 0o002):
                        removed.append(seg)
                        continue
                elif not stat.S_ISDIR(st.st_mode) or (st.st_mode & 0o002):
                    removed.append(seg)
                    continue
        except OSError:
            removed.append(seg)
            continue
        kept.append(s)
    return ":".join(kept), removed


def scrub_slice_environment(environ: Mapping[str, str]) -> dict[str, str]:
    """Return a copy of `environ` purged of loader hijacks, sanitizer hooks, and ordinal limit overrides."""
    env = dict(environ)
    for bad_var in (*DANGEROUS_LOADER_ENV_VARS, *SCRUBBED_SLICE_LIMIT_ENV_VARS):
        env.pop(bad_var, None)
    for key in list(env.keys()):
        if key.startswith((*DANGEROUS_LOADER_ENV_PREFIXES, "CUDA_DEVICE_MEMORY_LIMIT_")):
            env.pop(key, None)
    if "LD_LIBRARY_PATH" in env:
        cleaned, _ = sanitize_ld_library_path(env["LD_LIBRARY_PATH"])
        if cleaned:
            env["LD_LIBRARY_PATH"] = cleaned
        else:
            env.pop("LD_LIBRARY_PATH", None)
    return env


_PCT_MEM_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*%\s*$")
_SM_PCT_RE = re.compile(r"^\s*([+-]?[0-9]+)\s*%?\s*$")


def parse_sm_pct(spec: str | int | None) -> int | None:
    if spec is None:
        return None
    if isinstance(spec, bool):
        raise Error("invalid_request", "SM limit must be an integer percentage between 1 and 100", 400)
    if isinstance(spec, int):
        if 1 <= spec <= 100:
            return spec
        raise Error("invalid_request", f"SM limit must be between 1 and 100, got {spec!r}", 400)
    if not isinstance(spec, str):
        raise Error("invalid_request", f"invalid SM percentage: {spec!r}", 400)
    if not spec.strip():
        return None
    m = _SM_PCT_RE.match(spec)
    if not m:
        raise Error("invalid_request", f"invalid SM percentage: {spec!r}", 400)
    val = int(m.group(1), 10)
    if not (1 <= val <= 100):
        raise Error("invalid_request", f"SM limit must be between 1 and 100, got {spec!r}", 400)
    return val


def parse_mem_mb(spec: str | int | float, gpu_total_mb: int | None = None, *, gpu_index: int = 0) -> int:
    if isinstance(spec, (int, float)) and not isinstance(spec, bool):
        val = int(spec)
        if val <= 0 or val > MAX_SLICE_MEM_MB:
            raise Error("invalid_request", f"memory limit must be between 1 and {MAX_SLICE_MEM_MB} MiB", 400)
        return val
    if not isinstance(spec, str) or not spec.strip():
        raise Error("invalid_request", "memory limit must be a size like 12g, 8192m, or 50%", 400)
    pct_match = _PCT_MEM_RE.match(spec)
    if pct_match or "%" in spec:
        if not pct_match:
            raise Error("invalid_request", f"invalid memory percentage: {spec!r}", 400)
        pct = float(pct_match.group(1))
        if pct <= 0.0 or pct > 100.0:
            raise Error("invalid_request", f"memory percentage must be between 1% and 100%, got {spec!r}", 400)
        total_mb = gpu_total_mb if gpu_total_mb is not None else OpenVGPUManager.query_gpu_mem_mb(gpu_index)
        if isinstance(total_mb, bool) or not isinstance(total_mb, int) or total_mb <= 0:
            raise Error("invalid_request", f"gpu_total_mb must be positive to resolve {spec!r}", 400)
        mb = int((total_mb * pct) / 100.0)
        if mb <= 0 or mb > MAX_SLICE_MEM_MB:
            raise Error("invalid_request", f"memory limit must be between 1 and {MAX_SLICE_MEM_MB} MiB", 400)
        return mb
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
    if mb <= 0 or mb > MAX_SLICE_MEM_MB:
        raise Error("invalid_request", f"memory limit must be between 1 and {MAX_SLICE_MEM_MB} MiB", 400)
    return mb


def _validate_slice_bounds(gpu_index: int, mem_limit_mb: int) -> None:
    if isinstance(gpu_index, bool) or not isinstance(gpu_index, int) or gpu_index < 0:
        raise Error("invalid_request", f"gpu_index must be >= 0, got {gpu_index!r}", 400)
    if isinstance(mem_limit_mb, bool) or not isinstance(mem_limit_mb, int) or not (1 <= mem_limit_mb <= MAX_SLICE_MEM_MB):
        raise Error("invalid_request", f"mem_limit_mb must be between 1 and {MAX_SLICE_MEM_MB}, got {mem_limit_mb!r}", 400)


def _shim_src_dir() -> Path:
    here = Path(__file__).resolve()
    bundled = here.parent / "_shim"
    for cand in (here.parents[2] / "shim", here.parents[1] / "shim", bundled, Path.cwd() / "shim"):
        if (cand / "openvgpu.c").is_file():
            return cand
    return Path("/opt/open-vgpu/shim")


def ensure_open_shim(build_dir: Path | None = None) -> Path:
    default_opt = Path("/opt/open-vgpu/lib/libopenvgpu.so")
    if build_dir is None and default_opt.is_file() and not default_opt.is_symlink():
        return default_opt
    src = _shim_src_dir()
    if build_dir is not None:
        out = Path(build_dir)
    elif src.name == "_shim" or not os.access(src, os.W_OK):
        state_base = Path(os.environ.get("OPEN_VGPU_STATE_DIR", Path.home() / ".local/state/open-vgpu"))
        out = state_base / "shim"
    else:
        out = src / "build"
    if out.is_symlink():
        raise Error("insecure_shim_path", f"refusing symlinked shim build directory {out}", 503)
    lib = out / "libopenvgpu.so"
    if lib.is_symlink():
        raise Error("insecure_shim_path", f"refusing symlinked shim path {lib}", 503)
    build_sh = src / "build.sh"
    sources = [p for p in (src / "openvgpu.c", build_sh) if p.is_file()]
    # A package upgrade replaces the source, so a library built from the old one is stale.
    if lib.is_file() and all(p.stat().st_mtime <= lib.stat().st_mtime for p in sources):
        return lib
    if not build_sh.is_file():
        raise Error("shim_missing", f"libopenvgpu.so source not found at {src}", 503)
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    stage_dir = out / f".stage-{os.getpid()}-{uuid.uuid4().hex[:8]}"
    ensure_secure_dir(stage_dir, mode=0o700, error_code="insecure_shim_path")
    try:
        proc = subprocess.run(["sh", str(build_sh), str(stage_dir)], capture_output=True, text=True, timeout=60)
        if proc.returncode != 0:
            raise Error("shim_build_failed", proc.stderr.strip() or proc.stdout.strip(), 500)
        staged_lib = stage_dir / "libopenvgpu.so"
        if staged_lib.is_symlink() or not staged_lib.is_file():
            raise Error("shim_build_failed", f"build script did not produce regular file {staged_lib}", 500)
        os.chmod(staged_lib, 0o755)
        if lib.is_symlink() or out.is_symlink():
            raise Error("insecure_shim_path", f"refusing to replace symlink at {lib}", 503)
        os.replace(staged_lib, lib)
    finally:
        shutil.rmtree(stage_dir, ignore_errors=True)
    return lib


class OpenVGPUManager:
    """Manages local open-source software vGPU slices (hard VRAM fence + shared cap)."""

    def __init__(self, state_dir: Path, *, headroom_mb: int = 512):
        self.state_dir = Path(state_dir)
        if self.state_dir.is_symlink():
            raise Error("unsafe_state_dir", f"state directory {self.state_dir} must not be a symlink", 400)
        self.vgpu_dir = self.state_dir / "slices"
        if self.vgpu_dir.is_symlink():
            raise Error("unsafe_state_dir", f"slices directory {self.vgpu_dir} must not be a symlink", 400)
        self.vgpu_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.vgpu_dir, 0o700)
        self.ledger_path = self.vgpu_dir / "ledger.json"
        self.lock_path = self.vgpu_dir / "ledger.lock"
        self.headroom_mb = headroom_mb

    def _reject_symlinked_ledger(self) -> None:
        if self.vgpu_dir.is_symlink():
            raise Error("unsafe_slice_ledger", f"slices directory {self.vgpu_dir} must not be a symlink", 503)
        if self.ledger_path.is_symlink():
            raise Error("unsafe_slice_ledger", f"slice ledger {self.ledger_path} must not be a symlink", 503)

    def _load(self) -> dict[str, dict[str, Any]]:
        self._reject_symlinked_ledger()
        try:
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            fd = os.open(self.ledger_path, flags)
            with os.fdopen(fd, "r", encoding="utf-8") as fh:
                raw = fh.read()
            data = json.loads(raw)
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            if self.ledger_path.is_symlink():
                raise Error("unsafe_slice_ledger", f"slice ledger {self.ledger_path} must not be a symlink", 503)
            data = None
        # An unreadable ledger may hold live reservations, so never treat it as empty.
        if not isinstance(data, dict) or not all(isinstance(rec, dict) for rec in data.values()):
            raise Error("slice_ledger_unreadable", f"cannot read slice ledger {self.ledger_path}, repair it before managing slices", 503)
        return data

    @contextmanager
    def _locked(self):
        """Serialize ledger read-modify-write across processes sharing this state directory."""
        self._reject_symlinked_ledger()
        if self.lock_path.is_symlink():
            raise Error("unsafe_slice_ledger", f"slice ledger lock {self.lock_path} must not be a symlink", 503)
        flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(self.lock_path, flags, 0o600)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "r+", encoding="utf-8") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def _save(self, data: dict[str, dict[str, Any]]) -> None:
        self._reject_symlinked_ledger()
        payload = (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("utf-8")
        atomic_write_0600(
            self.ledger_path,
            payload,
            secure_parent=True,
            error_code="unsafe_slice_ledger",
        )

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

    def create(
        self,
        *,
        gpu_index: int,
        mem_limit_mb: int,
        name: str = "",
        gpu_total_mb: int | None = None,
        sm_limit_pct: int | None = None,
    ) -> dict[str, Any]:
        _validate_slice_bounds(gpu_index, mem_limit_mb)
        resolved_sm = parse_sm_pct(sm_limit_pct)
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
            sdir.mkdir(parents=True, exist_ok=True, mode=0o700)
            os.chmod(sdir, 0o700)
            rec: dict[str, Any] = {
                "slice_id": sid,
                "name": name or sid,
                "gpu_index": gpu_index,
                "mem_limit_mb": mem_limit_mb,
                "gpu_total_mb": total,
                "shared_path": str(sdir / "shared.shm"),
                "state": "reserved",
                "created_at": time.time(),
            }
            if resolved_sm is not None:
                rec["sm_limit_pct"] = resolved_sm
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

    def run_in_slice(
        self,
        *,
        gpu_index: int,
        mem_limit_mb: int,
        command: list[str],
        gpu_total_mb: int | None = None,
        sm_limit_pct: int | None = None,
        name: str = "",
    ) -> int:
        """Run a local command inside a hard-fenced open-vgpu memory slice."""
        _validate_slice_bounds(gpu_index, mem_limit_mb)
        resolved_sm = parse_sm_pct(sm_limit_pct)
        if not command:
            raise Error("invalid_request", "provide a command after -- (for example: open-vgpu run -g 0 -m 12g -- python3 train.py)", 400)
        lib = ensure_open_shim(self.state_dir / "bin")
        rec = self.create(
            gpu_index=gpu_index,
            mem_limit_mb=mem_limit_mb,
            name=name,
            gpu_total_mb=gpu_total_mb,
            sm_limit_pct=resolved_sm,
        )
        env = scrub_slice_environment(os.environ)
        env["CUDA_VISIBLE_DEVICES"] = str(gpu_index)
        env["LD_PRELOAD"] = str(lib)
        env["VGPU_MEM_LIMIT_MB"] = str(mem_limit_mb)
        env["VGPU_SHARED"] = rec["shared_path"]
        if resolved_sm is not None and resolved_sm < 100:
            env["VGPU_SM_LIMIT"] = str(resolved_sm)
            env["CUDA_DEVICE_SM_LIMIT"] = str(resolved_sm)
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
            except Error as exc:  # keep the workload's exit code because the slice stays reserved
                print(f"warning: could not release slice {rec['slice_id']}: {exc}", file=sys.stderr)
