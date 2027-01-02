"""Open-source software vGPU slice runner backed by libopenvgpu.so.

Enforces hard per-device VRAM caps across all 8 CUDA allocation APIs on any NVIDIA GPU
(A10, L40S, A6000, RTX 4090, A100, H100, B200, B300) without driver or framework changes.
"""
from __future__ import annotations

import errno
import fcntl
import json
import os
import posixpath
import re
import shutil
import signal
import stat
import struct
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
_SLICE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
MAX_SLICE_MEM_MB = 16777216
MAX_STOPPED_SLICE_RECORDS = 128
_SYSTEM_OPT_SHIM_PATH = Path("/opt/open-vgpu/lib/libopenvgpu.so")
DEFAULT_OPT_SHIM_PATH = _SYSTEM_OPT_SHIM_PATH
SHREG_MAGIC = 0x6F766770
SHREG_NSLOT = 128
SHREG_HEADER_BYTES = 16
SHREG_SLOT_BYTES = 136
SHREG_TOTAL_BYTES = SHREG_HEADER_BYTES + SHREG_NSLOT * SHREG_SLOT_BYTES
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


_DEFAULT_SHIM_SRC_DIR_FN = _shim_src_dir


def _pid_is_alive(pid: int) -> bool:
    """Return True if integer pid > 0 currently exists and is not an exited Linux zombie."""
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError as exc:
        if exc.errno == errno.EPERM:
            return True
        return False
    proc_status = Path(f"/proc/{pid}/status")
    try:
        if proc_status.is_file():
            for line in proc_status.read_text(encoding="utf-8", errors="replace").splitlines():
                if line.startswith("State:"):
                    state_code = line.split(":", 1)[1].strip()[:1]
                    if state_code in {"Z", "X"}:
                        return False
                    break
    except OSError:
        pass
    return True


def read_shared_shm_stats(shared_path: str | Path | None) -> dict[str, Any]:
    """Read live per-slice VRAM bytes and OOM denial counters from a 17,424-byte struct shreg file."""
    empty: dict[str, Any] = {
        "valid": False,
        "exists": False,
        "oom_denials": 0,
        "used_bytes": 0,
        "mem_used_mb": 0,
        "live_pids": [],
        "live_pid_count": 0,
    }
    if not shared_path:
        return empty
    p = Path(shared_path)
    try:
        if p.is_symlink():
            return empty
    except OSError:
        return empty
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(p), flags)
    except OSError:
        return empty
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size < SHREG_TOTAL_BYTES:
            return {**empty, "exists": True}
        chunks: list[bytes] = []
        remaining = SHREG_TOTAL_BYTES
        while remaining > 0:
            buf = os.read(fd, remaining)
            if not buf:
                break
            chunks.append(buf)
            remaining -= len(buf)
        data = b"".join(chunks)
    except OSError:
        return empty
    finally:
        os.close(fd)

    if len(data) < SHREG_TOTAL_BYTES:
        return {**empty, "exists": True}
    magic, nslot, header_oom_denials = struct.unpack_from("<IIQ", data, 0)
    if magic != SHREG_MAGIC or nslot != SHREG_NSLOT:
        return {**empty, "exists": True}

    used_bytes = 0
    slot_denials_sum = 0
    live_pids: list[int] = []
    for i in range(SHREG_NSLOT):
        off = SHREG_HEADER_BYTES + i * SHREG_SLOT_BYTES
        pid, slot_denials = struct.unpack_from("<ii", data, off)
        if slot_denials > 0:
            slot_denials_sum += int(slot_denials)
        if pid > 0 and _pid_is_alive(pid):
            used = struct.unpack_from("<16Q", data, off + 8)
            used_bytes += sum(used)
            live_pids.append(int(pid))

    oom_denials = max(int(header_oom_denials), slot_denials_sum)
    mem_used_mb = (used_bytes + (1024 * 1024 - 1)) // (1024 * 1024) if used_bytes > 0 else 0
    return {
        "valid": True,
        "exists": True,
        "oom_denials": oom_denials,
        "used_bytes": used_bytes,
        "mem_used_mb": mem_used_mb,
        "live_pids": live_pids,
        "live_pid_count": len(live_pids),
    }


def load_node_control(state_dir: Path) -> dict[str, Any]:
    """Load `<state_dir>/node_control.json` without following symlinks."""
    st = Path(state_dir)
    if st.is_symlink():
        raise Error("insecure_node_control_file", "state_dir must not be a symlink", 503)
    path = st / "node_control.json"
    if path.is_symlink():
        raise Error("insecure_node_control_file", "node_control.json must not be a symlink", 503)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(path), flags)
    except FileNotFoundError:
        return {}
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_node_control_file", "node_control.json must not be a symlink", 503) from None
        if exc.errno == errno.ENOENT:
            return {}
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise Error("insecure_node_control_file", "node_control.json must be a regular file", 503)
        raw = os.read(fd, 65536).decode("utf-8")
    finally:
        os.close(fd)
    if not raw.strip():
        return {}
    try:
        doc = json.loads(raw)
    except ValueError as exc:
        raise Error("invalid_node_control_file", f"corrupt node_control.json: {exc}", 503) from None
    if not isinstance(doc, dict):
        raise Error("invalid_node_control_file", "node_control.json must contain a JSON object", 503)
    return doc


def save_node_control(state_dir: Path, record: dict[str, Any]) -> Path:
    """Atomically persist 0600 `<state_dir>/node_control.json`."""
    st = Path(state_dir)
    if st.is_symlink():
        raise Error("insecure_node_control_file", "state_dir must not be a symlink", 503)
    path = st / "node_control.json"
    if path.is_symlink():
        raise Error("insecure_node_control_file", "refusing to overwrite symlink at node_control.json", 503)
    payload = (json.dumps(record, indent=2, sort_keys=True) + "\n").encode("utf-8")
    atomic_write_0600(path, payload, secure_parent=True, error_code="insecure_node_control_file")
    return path


def _preload_path(path: Path, setting: str) -> Path:
    # Include the working directory for relative paths and avoid a library
    # search for bare filenames. Keep symlinks visible to the checks below.
    path = path.absolute()
    # ld.so can split or expand LD_PRELOAD, warn, and run without the cap.
    # Reject all ASCII whitespace for portability across loaders.
    if re.search(r"[\s:]|\$(?:\{(?:ORIGIN|LIB|PLATFORM)\}|(?:ORIGIN|LIB|PLATFORM)\b)", str(path), re.ASCII):
        raise Error(
            "invalid_request",
            f"{setting} must not contain ASCII whitespace, colons or dynamic loader tokens",
            400,
        )
    return path


def ensure_open_shim(build_dir: Path | None = None) -> Path:
    custom_shim = os.environ.get("OPEN_VGPU_SHIM_PATH", "")
    if custom_shim:
        custom_path = _preload_path(Path(custom_shim), "OPEN_VGPU_SHIM_PATH")
        if custom_path.is_symlink():
            raise Error("insecure_shim_path", f"refusing symlinked shim path {custom_path}", 503)
        try:
            custom_st = custom_path.lstat()
        except OSError:
            raise Error("shim_missing", f"OPEN_VGPU_SHIM_PATH not found at {custom_path}", 503) from None
        if not stat.S_ISREG(custom_st.st_mode):
            raise Error("shim_missing", f"OPEN_VGPU_SHIM_PATH must be a regular file at {custom_path}", 503)
        return custom_path

    default_opt = DEFAULT_OPT_SHIM_PATH
    if os.environ.get("OPEN_VGPU_REBUILD_SHIM") != "1" and (
        _shim_src_dir is _DEFAULT_SHIM_SRC_DIR_FN or default_opt != _SYSTEM_OPT_SHIM_PATH
    ):
        try:
            if stat.S_ISREG(default_opt.lstat().st_mode):
                return _preload_path(default_opt, "installed shim path")
        except OSError:
            pass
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
    lib = _preload_path(out / "libopenvgpu.so", "--state-dir")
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
        self.archived_denials_path = self.state_dir / "oom_denials_archived.json"
        self.headroom_mb = headroom_mb
        self._tls = threading.local()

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
        depth = getattr(self._tls, "depth", 0)
        if depth > 0:
            self._tls.depth = depth + 1
            try:
                yield
            finally:
                self._tls.depth = depth
            return
        self._reject_symlinked_ledger()
        if self.lock_path.is_symlink():
            raise Error("unsafe_slice_ledger", f"slice ledger lock {self.lock_path} must not be a symlink", 503)
        flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(self.lock_path, flags, 0o600)
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "r+", encoding="utf-8") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self._tls.depth = 1
            try:
                yield
            finally:
                self._tls.depth = 0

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

    def _safe_unlink_shared_shm(self, shared_path: str | Path | None) -> None:
        if not shared_path:
            return
        p = Path(shared_path)
        try:
            if p.parent.is_symlink() or p.is_symlink():
                return
            info = p.lstat()
            if stat.S_ISREG(info.st_mode):
                p.unlink(missing_ok=True)
        except OSError:
            return

    def read_archived_oom_denials(self) -> int:
        if self.archived_denials_path.is_symlink():
            raise Error("unsafe_slice_ledger", f"archived denials file {self.archived_denials_path} must not be a symlink", 503)
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        try:
            fd = os.open(str(self.archived_denials_path), flags)
        except FileNotFoundError:
            return 0
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise Error("unsafe_slice_ledger", f"archived denials file {self.archived_denials_path} must not be a symlink", 503) from None
            if exc.errno == errno.ENOENT:
                return 0
            return 0
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode):
                return 0
            raw = os.read(fd, 4096).decode("utf-8", errors="replace")
        finally:
            os.close(fd)
        try:
            doc = json.loads(raw) if raw.strip() else {}
            return max(0, int(doc.get("oom_denials", 0))) if isinstance(doc, dict) else 0
        except (TypeError, ValueError):
            return 0

    def _add_archived_oom_denials(self, delta: int) -> None:
        if delta <= 0:
            return
        total = self.read_archived_oom_denials() + int(delta)
        payload = (json.dumps({"oom_denials": total}, indent=2, sort_keys=True) + "\n").encode("utf-8")
        atomic_write_0600(
            self.archived_denials_path,
            payload,
            secure_parent=True,
            error_code="unsafe_slice_ledger",
        )

    def _prune_stopped_slices_in_data(self, data: dict[str, dict[str, Any]]) -> bool:
        stopped = [
            (sid, rec)
            for sid, rec in data.items()
            if rec.get("state") == "stopped"
        ]
        if len(stopped) <= MAX_STOPPED_SLICE_RECORDS:
            return False
        stopped.sort(key=lambda item: (float(item[1].get("stopped_at") or item[1].get("created_at") or 0.0), item[0]))
        to_prune = stopped[: len(stopped) - MAX_STOPPED_SLICE_RECORDS]
        archived_delta = 0
        for sid, rec in to_prune:
            archived_delta += max(0, int(rec.get("oom_denials") or 0))
            self._safe_unlink_shared_shm(rec.get("shared_path"))
            data.pop(sid, None)
            sdir = self.vgpu_dir / sid
            try:
                if not sdir.is_symlink() and sdir.is_dir():
                    sdir.rmdir()
            except OSError:
                pass
        if archived_delta > 0:
            self._add_archived_oom_denials(archived_delta)
        return True

    def _reap_stale_slices_in_data(self, data: dict[str, dict[str, Any]]) -> tuple[list[str], bool]:
        reaped: list[str] = []
        now = time.time()
        for sid, rec in list(data.items()):
            if rec.get("state") != "running":
                continue
            pid = rec.get("pid")
            if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
                continue
            if _pid_is_alive(pid):
                continue
            shm_stats = read_shared_shm_stats(rec.get("shared_path"))
            if shm_stats["live_pid_count"] > 0:
                continue
            final_denials = max(int(rec.get("oom_denials") or 0), int(shm_stats["oom_denials"]))
            rec["oom_denials"] = final_denials
            rec["state"] = "stopped"
            rec["stopped_at"] = now
            rec["stop_reason"] = "process_exited"
            self._safe_unlink_shared_shm(rec.get("shared_path"))
            reaped.append(sid)
        pruned = self._prune_stopped_slices_in_data(data)
        return reaped, bool(reaped or pruned)

    def reap_stale_slices(self) -> list[str]:
        """Reap dead-PID running slices whose shared.shm has zero live PIDs and prune old stopped entries."""
        snapshot = self._load()
        if not snapshot:
            return []
        needs_reap = False
        stopped_count = 0
        for rec in snapshot.values():
            st_val = rec.get("state")
            if st_val == "stopped":
                stopped_count += 1
            elif st_val == "running":
                pid = rec.get("pid")
                if not isinstance(pid, bool) and isinstance(pid, int) and pid > 0 and not _pid_is_alive(pid):
                    needs_reap = True
                    break
        if not needs_reap and stopped_count <= MAX_STOPPED_SLICE_RECORDS:
            return []
        with self._locked():
            data = self._load()
            reaped, mutated = self._reap_stale_slices_in_data(data)
            if mutated:
                self._save(data)
            return reaped

    def total_oom_denials(self) -> int:
        """Return monotonically non-decreasing node total OOM denials across active, stopped, and archived slices."""
        self.reap_stale_slices()
        data = self._load()
        archived = self.read_archived_oom_denials()
        stopped_sum = 0
        active_sum = 0
        for rec in data.values():
            st_val = rec.get("state")
            if st_val == "stopped":
                stopped_sum += max(0, int(rec.get("oom_denials") or 0))
            elif st_val in {"reserved", "running"}:
                shm_stats = read_shared_shm_stats(rec.get("shared_path"))
                active_sum += max(int(rec.get("oom_denials") or 0), int(shm_stats["oom_denials"]))
        return archived + stopped_sum + active_sum

    def committed_mb(self, gpu_index: int) -> int:
        self.reap_stale_slices()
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
        owner: str | None = None,
        policy: str = "hard_cap",
        source: str = "cli",
        force: bool = False,
        slice_id: str | None = None,
        command: str = "",
    ) -> dict[str, Any]:
        _validate_slice_bounds(gpu_index, mem_limit_mb)
        node_ctrl = load_node_control(self.state_dir)
        resolved_sm = parse_sm_pct(sm_limit_pct)
        if resolved_sm is None and source != "console":
            ctrl_sm = node_ctrl.get("default_sm_pct")
            if isinstance(ctrl_sm, int) and not isinstance(ctrl_sm, bool) and 1 <= ctrl_sm < 100:
                resolved_sm = ctrl_sm
        schedulable = str(node_ctrl.get("schedulable") or "active").strip().lower()
        if schedulable in {"cordoned", "draining"} and not force and source != "console":
            raise Error(
                "node_cordoned",
                "node is cordoned in Fleet Console (uncordon in console or pass --force)",
                status=409,
            )
        resolved_owner = (
            owner if owner is not None else os.environ.get("OPEN_VGPU_OWNER", "cli/local")
        ).strip() or "cli/local"
        resolved_policy = (policy or str(node_ctrl.get("default_policy") or "") or "hard_cap").strip() or "hard_cap"
        if slice_id is not None:
            clean_sid = str(slice_id).strip()
            if not _SLICE_ID_RE.match(clean_sid):
                raise Error("invalid_slice_id", f"invalid slice_id {slice_id!r}", 400)
            sid = clean_sid
        else:
            sid = f"vgpu-{uuid.uuid4().hex[:10]}"

        effective_headroom = self.headroom_mb
        ctrl_headroom = node_ctrl.get("headroom_mb")
        if isinstance(ctrl_headroom, int) and not isinstance(ctrl_headroom, bool) and ctrl_headroom >= 0:
            effective_headroom = max(self.headroom_mb, ctrl_headroom) if ctrl_headroom > 0 else self.headroom_mb

        ctrl_max_slices = node_ctrl.get("max_slices_per_gpu")
        max_slices_cap = (
            int(ctrl_max_slices)
            if isinstance(ctrl_max_slices, int) and not isinstance(ctrl_max_slices, bool) and ctrl_max_slices >= 1
            else None
        )
        enforce_sm_cap = bool(node_ctrl.get("enforce_sm_cap")) if isinstance(node_ctrl.get("enforce_sm_cap"), bool) else False

        total = gpu_total_mb if gpu_total_mb is not None else self.query_gpu_mem_mb(gpu_index)
        with self._locked():
            data = self._load()
            _, reaped_mut = self._reap_stale_slices_in_data(data)
            if reaped_mut:
                self._save(data)
            if sid in data and data[sid].get("state") in {"reserved", "running"}:
                raise Error("slice_exists", f"slice {sid} is already active", 409)
            active_on_gpu = [
                s
                for s in data.values()
                if s.get("gpu_index") == gpu_index and s.get("state") in {"reserved", "running"}
            ]
            if max_slices_cap is not None and not force and source != "console" and len(active_on_gpu) >= max_slices_cap:
                raise Error(
                    "max_slices_exceeded",
                    f"GPU {gpu_index} already has {len(active_on_gpu)} active slices (fleet policy max_slices_per_gpu={max_slices_cap})",
                    409,
                )
            committed = sum(int(s.get("mem_limit_mb", 0)) for s in active_on_gpu)
            usable = max(0, total - effective_headroom)
            if committed + mem_limit_mb > usable:
                raise Error(
                    "insufficient_gpu_memory",
                    f"GPU {gpu_index} cannot admit {mem_limit_mb} MiB ({committed} MiB already committed of {usable} MiB usable). "
                    "Tip: need >100% combined peak VRAM across models? Nodus Fabric adds CUDA VMM memory ballooning (open-vgpu share on).",
                    409,
                )
            if (
                enforce_sm_cap
                and resolved_sm is not None
                and resolved_policy not in {"green-context", "vmm-balloon"}
                and not force
                and source != "console"
            ):
                committed_sm = sum(int(s.get("sm_limit_pct") or 0) for s in active_on_gpu)
                if committed_sm + resolved_sm > 100:
                    raise Error(
                        "insufficient_gpu_compute",
                        f"GPU {gpu_index} cannot admit {resolved_sm}% SM ({committed_sm}% SM already committed under strict 100% fleet SM cap)",
                        409,
                    )
            sdir = self.vgpu_dir / sid
            if sdir.is_symlink():
                raise Error("unsafe_slice_ledger", f"slice directory {sdir} must not be a symlink", 503)
            sdir.mkdir(parents=True, exist_ok=True, mode=0o700)
            os.chmod(sdir, 0o700)
            shared_file = sdir / "shared.shm"
            self._safe_unlink_shared_shm(shared_file)
            rec: dict[str, Any] = {
                "slice_id": sid,
                "name": name or sid,
                "gpu_index": gpu_index,
                "mem_limit_mb": mem_limit_mb,
                "gpu_total_mb": total,
                "shared_path": str(shared_file),
                "owner": resolved_owner,
                "policy": resolved_policy,
                "source": str(source or "cli"),
                "oom_denials": 0,
                "state": "reserved",
                "created_at": time.time(),
            }
            if command:
                rec["command"] = str(command)[:256]
            if resolved_sm is not None:
                rec["sm_limit_pct"] = resolved_sm
            data[sid] = rec
            self._save(data)
        return rec

    def list_slices(self, *, active_only: bool = False) -> list[dict[str, Any]]:
        self.reap_stale_slices()
        out = [
            r for r in self._load().values()
            if not active_only or r.get("state") in {"reserved", "running"}
        ]
        return sorted(out, key=lambda r: r.get("created_at", 0.0))

    def stop(self, slice_id: str, *, stop_reason: str | None = None) -> dict[str, Any]:
        with self._locked():
            data = self._load()
            _, reaped_mut = self._reap_stale_slices_in_data(data)
            if slice_id not in data:
                if reaped_mut:
                    self._save(data)
                raise Error("slice_not_found", f"slice {slice_id} not found", 404)
            rec = data[slice_id]
            shm_stats = read_shared_shm_stats(rec.get("shared_path"))
            rec["oom_denials"] = max(int(rec.get("oom_denials") or 0), int(shm_stats["oom_denials"]))
            if rec.get("state") != "stopped":
                rec["state"] = "stopped"
                rec["stopped_at"] = time.time()
            elif "stopped_at" not in rec:
                rec["stopped_at"] = time.time()
            if stop_reason and not rec.get("stop_reason"):
                rec["stop_reason"] = stop_reason
            self._safe_unlink_shared_shm(rec.get("shared_path"))
            self._prune_stopped_slices_in_data(data)
            self._save(data)
            return dict(rec)

    def _mark_slice_running(self, slice_id: str, *, pid: int, command: list[str]) -> None:
        cmd_str = " ".join(str(part) for part in command)[:256]
        now = time.time()
        with self._locked():
            data = self._load()
            if slice_id in data and data[slice_id].get("state") in {"reserved", "running"}:
                data[slice_id]["state"] = "running"
                data[slice_id]["pid"] = int(pid)
                data[slice_id]["command"] = cmd_str
                data[slice_id]["started_at"] = now
                self._save(data)

    def _execute_in_slice_record(self, rec: dict[str, Any], command: list[str], lib: Path) -> int:
        gpu_index = int(rec["gpu_index"])
        mem_limit_mb = int(rec["mem_limit_mb"])
        resolved_sm = parse_sm_pct(rec.get("sm_limit_pct"))
        env = scrub_slice_environment(os.environ)
        env["CUDA_VISIBLE_DEVICES"] = str(gpu_index)
        env["LD_PRELOAD"] = str(lib)
        env["VGPU_MEM_LIMIT_MB"] = str(mem_limit_mb)
        env["VGPU_SHARED"] = str(rec["shared_path"])
        if resolved_sm is not None and resolved_sm < 100:
            env["VGPU_SM_LIMIT"] = str(resolved_sm)
            env["CUDA_DEVICE_SM_LIMIT"] = str(resolved_sm)
        proc = None
        previous = {}
        try:
            proc = subprocess.Popen(command, env=env)
            self._mark_slice_running(rec["slice_id"], pid=proc.pid, command=command)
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
                self.stop(rec["slice_id"], stop_reason="completed")
            except Error as exc:  # keep the workload's exit code because the slice stays reserved
                print(f"warning: could not release slice {rec['slice_id']}: {exc}", file=sys.stderr)

    def exec_reserved_slice(self, *, slice_id: str, command: list[str]) -> int:
        """Execute a command inside an already-reserved software vGPU slice and stop it on exit."""
        if not command:
            raise Error("invalid_request", "provide a command after -- for slice exec-reserved", 400)
        with self._locked():
            data = self._load()
            if slice_id not in data:
                raise Error("slice_not_found", f"slice {slice_id} not found", 404)
            rec = dict(data[slice_id])
            if rec.get("state") != "reserved":
                raise Error("slice_not_reserved", f"slice {slice_id} is not in reserved state", 409)
        try:
            lib = ensure_open_shim(self.state_dir / "bin")
        except BaseException:
            try:
                self.stop(slice_id, stop_reason="shim_unavailable")
            except Error:
                pass
            raise
        return self._execute_in_slice_record(rec, command, lib)

    def run_in_slice(
        self,
        *,
        gpu_index: int,
        mem_limit_mb: int,
        command: list[str],
        gpu_total_mb: int | None = None,
        sm_limit_pct: int | None = None,
        name: str = "",
        owner: str | None = None,
        policy: str = "hard_cap",
        force: bool = False,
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
            owner=owner,
            policy=policy,
            force=force,
            command=" ".join(str(part) for part in command)[:256],
        )
        return self._execute_in_slice_record(rec, command, lib)
