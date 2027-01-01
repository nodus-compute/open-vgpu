#!/usr/bin/env python3
"""Real-GPU and Live Fleet Control-Plane E2E Verification Harness for open-vgpu.

Zero-external-dependency Python 3.10+ verification suite targeting real Linux
NVIDIA GPU nodes enrolled against https://vgpu.nodus-compute.ai.

Modes:
  1. --mode node-agent-e2e:
     Executes the full 7-stage end-to-end verification against both local
     CUDA Driver / NVML hardware APIs and live GET /api/v1/fleet/state:
       Stage 1: Daemon enrollment (open-vgpu link --daemon --allow-remote-exec)
                and online heartbeat with real GPU model, UUID, temperature > 0,
                and physical VRAM.
       Stage 2: Multi-slice concurrent VRAM isolation and live shared.shm usage
                (slice-alpha 6 GiB @ 40% SM allocating 2048 MiB, slice-beta 4 GiB
                @ 25% SM allocating 1024 MiB, exact cuMemGetInfo_v2 and NVML
                totals, and live fleet state used_mb tracking actual allocations
                rather than reserved caps, plus optional PyTorch verification).
       Stage 3: Real GPU kernel SM duty-cycle pacing (--sm 25% vs --sm 100%)
                using an inline PTX .version 7.0 .target sm_80 compute loop
                kernel and asserting >= 1.6x wall-clock stretch with CUDA_SUCCESS.
       Stage 4: Hard OOM containment (2560 MiB cuMemAlloc_v2 inside a 2 GiB cap
                returning CUDA_ERROR_OUT_OF_MEMORY == 2 while a sibling slice
                stays healthy) and live summary.contained_denials increment +
                oom.contained audit event in GET /api/v1/fleet/state.
       Stage 5: SIGKILL -9 abrupt crash recovery (killing both open-vgpu run
                wrapper and CUDA worker child holding 1536 MiB and asserting
                automatic dead-slice reaping with zero leaked MiB).
       Stage 6: Control-plane cordon and uncordon enforcement via
                PATCH /api/v1/fleet/nodes/<node_id> (local open-vgpu run fails
                closed with node_cordoned while cordoned and succeeds after
                uncordon).
       Stage 7: Remote control-plane slice schedule (POST /api/v1/fleet/workloads)
                and remote slice release (DELETE /api/v1/fleet/workloads/<id>),
                verifying live process claim, used_mb >= 900, and clean remote
                process termination.

  2. --mode cuda-worker:
     Self-contained ctypes CUDA Driver + NVML worker invoked inside open-vgpu run
     slices and remotely scheduled control-plane workloads.
"""
from __future__ import annotations

import argparse
import ctypes
import importlib.util
import json
import os
import platform
import shlex
import shutil
import signal
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_HUB_URL = "https://vgpu.nodus-compute.ai"

CUDA_SUCCESS = 0
CUDA_ERROR_OUT_OF_MEMORY = 2
CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MAJOR = 75
CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MINOR = 76
MIB = 1024 * 1024

# Inline PTX compute spin kernel (.version 7.0 .target sm_80).
# Every thread writes its final accumulator to global memory so ptxas cannot
# dead-code-eliminate loop iterations or non-zero threadblocks.
PTX_SPIN_KERNEL_TEMPLATE = """\
.version 7.0
.target {sm_target}
.address_size 64

.visible .entry ovgpu_spin_kernel(
    .param .u64 out_ptr,
    .param .u32 iters
)
{{
    .reg .pred %p1;
    .reg .b32 %r<8>;
    .reg .b64 %rd<4>;

    ld.param.u64 %rd1, [out_ptr];
    ld.param.u32 %r1, [iters];
    mov.u32 %r2, %ctaid.x;
    mov.u32 %r3, %ntid.x;
    mov.u32 %r4, %tid.x;
    mad.lo.u32 %r7, %r2, %r3, %r4;
    mov.u32 %r5, %r7;
    mov.u32 %r6, 0;

$L_loop:
    setp.ge.u32 %p1, %r6, %r1;
    @%p1 bra $L_done;
    mad.lo.u32 %r5, %r5, 1664525, 1013904223;
    xor.b32 %r5, %r5, %r6;
    add.u32 %r6, %r6, 1;
    bra $L_loop;

$L_done:
    mul.wide.u32 %rd2, %r7, 4;
    add.u64 %rd3, %rd1, %rd2;
    st.global.u32 [%rd3], %r5;
    ret;
}}
"""


class E2EVerificationError(RuntimeError):
    """Raised when a live GPU or Fleet Control-Plane E2E invariant fails."""


class _NvmlMemory(ctypes.Structure):
    _fields_ = [
        ("total", ctypes.c_ulonglong),
        ("free", ctypes.c_ulonglong),
        ("used", ctypes.c_ulonglong),
    ]


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        raise urllib.error.HTTPError(
            req.full_url,
            code,
            f"refusing outbound HTTP redirect ({code})",
            headers,
            fp,
        )


def _atomic_write_json_0600(dest: Path, payload: dict[str, Any]) -> None:
    dest = Path(dest)
    if dest.is_symlink() or dest.parent.is_symlink():
        raise E2EVerificationError(f"refusing symlink path for JSON output: {dest}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.parent / f".{dest.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(str(tmp_path), flags, 0o600)
    try:
        os.fchmod(fd, 0o600)
        encoded = (json.dumps(payload, indent=2, sort_keys=True) + "\n").encode("utf-8")
        os.write(fd, encoded)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(tmp_path, dest)


def _pid_is_alive(pid: int) -> bool:
    if pid <= 1:
        return False
    proc_stat = Path(f"/proc/{pid}/stat")
    if proc_stat.is_file():
        try:
            raw = proc_stat.read_text(encoding="utf-8", errors="replace")
            rparen = raw.rfind(")")
            if rparen != -1:
                fields = raw[rparen + 2 :].split()
                if fields and fields[0] == "Z":
                    return False
        except OSError:
            pass
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _load_cuda_driver() -> ctypes.CDLL:
    for candidate in ("libcuda.so.1", "libcuda.so"):
        try:
            lib = ctypes.CDLL(candidate)
            break
        except OSError:
            lib = None
    if lib is None:
        raise E2EVerificationError("unable to dlopen libcuda.so.1 on this host")

    lib.cuInit.argtypes = [ctypes.c_uint]
    lib.cuInit.restype = ctypes.c_int

    lib.cuDeviceGet.argtypes = [ctypes.POINTER(ctypes.c_int), ctypes.c_int]
    lib.cuDeviceGet.restype = ctypes.c_int

    lib.cuDeviceGetName.argtypes = [ctypes.c_char_p, ctypes.c_int, ctypes.c_int]
    lib.cuDeviceGetName.restype = ctypes.c_int

    lib.cuDeviceGetAttribute.argtypes = [ctypes.POINTER(ctypes.c_int), ctypes.c_int, ctypes.c_int]
    lib.cuDeviceGetAttribute.restype = ctypes.c_int

    lib.cuDeviceTotalMem_v2.argtypes = [ctypes.POINTER(ctypes.c_size_t), ctypes.c_int]
    lib.cuDeviceTotalMem_v2.restype = ctypes.c_int

    if hasattr(lib, "cuDevicePrimaryCtxRetain"):
        lib.cuDevicePrimaryCtxRetain.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_int]
        lib.cuDevicePrimaryCtxRetain.restype = ctypes.c_int
    if hasattr(lib, "cuDevicePrimaryCtxRelease_v2"):
        lib.cuDevicePrimaryCtxRelease_v2.argtypes = [ctypes.c_int]
        lib.cuDevicePrimaryCtxRelease_v2.restype = ctypes.c_int
    elif hasattr(lib, "cuDevicePrimaryCtxRelease"):
        lib.cuDevicePrimaryCtxRelease.argtypes = [ctypes.c_int]
        lib.cuDevicePrimaryCtxRelease.restype = ctypes.c_int

    if hasattr(lib, "cuCtxSetCurrent"):
        lib.cuCtxSetCurrent.argtypes = [ctypes.c_void_p]
        lib.cuCtxSetCurrent.restype = ctypes.c_int
    if hasattr(lib, "cuCtxCreate_v2"):
        lib.cuCtxCreate_v2.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_uint, ctypes.c_int]
        lib.cuCtxCreate_v2.restype = ctypes.c_int

    lib.cuMemGetInfo_v2.argtypes = [ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)]
    lib.cuMemGetInfo_v2.restype = ctypes.c_int

    lib.cuMemAlloc_v2.argtypes = [ctypes.POINTER(ctypes.c_uint64), ctypes.c_size_t]
    lib.cuMemAlloc_v2.restype = ctypes.c_int

    lib.cuMemsetD8_v2.argtypes = [ctypes.c_uint64, ctypes.c_ubyte, ctypes.c_size_t]
    lib.cuMemsetD8_v2.restype = ctypes.c_int

    lib.cuMemFree_v2.argtypes = [ctypes.c_uint64]
    lib.cuMemFree_v2.restype = ctypes.c_int

    lib.cuModuleLoadData.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_char_p]
    lib.cuModuleLoadData.restype = ctypes.c_int

    lib.cuModuleUnload.argtypes = [ctypes.c_void_p]
    lib.cuModuleUnload.restype = ctypes.c_int

    lib.cuModuleGetFunction.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_void_p, ctypes.c_char_p]
    lib.cuModuleGetFunction.restype = ctypes.c_int

    lib.cuLaunchKernel.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.c_uint,
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p),
    ]
    lib.cuLaunchKernel.restype = ctypes.c_int

    lib.cuCtxSynchronize.argtypes = []
    lib.cuCtxSynchronize.restype = ctypes.c_int
    return lib


def _query_nvml_memory_mb(physical_gpu_index: int) -> dict[str, int] | None:
    lib = None
    for candidate in ("libnvidia-ml.so.1", "libnvidia-ml.so"):
        try:
            lib = ctypes.CDLL(candidate)
            break
        except OSError:
            continue
    if lib is None:
        return None

    init_fn = getattr(lib, "nvmlInit_v2", None) or getattr(lib, "nvmlInit", None)
    shutdown_fn = getattr(lib, "nvmlShutdown", None)
    get_handle_fn = (
        getattr(lib, "nvmlDeviceGetHandleByIndex_v2", None)
        or getattr(lib, "nvmlDeviceGetHandleByIndex", None)
    )
    get_mem_fn = getattr(lib, "nvmlDeviceGetMemoryInfo", None)
    if init_fn is None or get_handle_fn is None or get_mem_fn is None:
        return None

    init_fn.argtypes = []
    init_fn.restype = ctypes.c_int
    get_handle_fn.argtypes = [ctypes.c_uint, ctypes.POINTER(ctypes.c_void_p)]
    get_handle_fn.restype = ctypes.c_int
    get_mem_fn.argtypes = [ctypes.c_void_p, ctypes.POINTER(_NvmlMemory)]
    get_mem_fn.restype = ctypes.c_int

    if init_fn() != 0:
        return None
    try:
        handle = ctypes.c_void_p()
        if get_handle_fn(ctypes.c_uint(max(0, physical_gpu_index)), ctypes.byref(handle)) != 0:
            return None
        mem = _NvmlMemory()
        if get_mem_fn(handle, ctypes.byref(mem)) != 0:
            return None
        return {
            "total_mb": int(mem.total // MIB),
            "used_mb": int(mem.used // MIB),
            "free_mb": int(mem.free // MIB),
        }
    finally:
        if shutdown_fn is not None:
            shutdown_fn.argtypes = []
            shutdown_fn.restype = ctypes.c_int
            shutdown_fn()


def _resolve_physical_nvml_index(explicit_gpu_index: int) -> int:
    vis = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
    if vis:
        first = vis.split(",")[0].strip()
        if first.isdigit():
            return int(first)
    return max(0, int(explicit_gpu_index))


def _check_cuda(rc: int, op: str) -> None:
    if rc != CUDA_SUCCESS:
        raise E2EVerificationError(f"{op} failed with CUresult={rc}")


def _run_optional_torch_check(expect_total_mb: int | None) -> dict[str, Any]:
    if importlib.util.find_spec("torch") is None:
        return {"installed": False, "skipped": True}
    import torch  # type: ignore[import-not-found]

    if not torch.cuda.is_available():
        raise E2EVerificationError("torch is installed on host, yet torch.cuda.is_available() is False")

    free_b, total_b = torch.cuda.mem_get_info(0)
    total_mb = int(total_b // MIB)
    free_mb = int(free_b // MIB)
    if expect_total_mb is not None and abs(total_mb - expect_total_mb) > 1:
        raise E2EVerificationError(
            f"torch.cuda.mem_get_info total_mb={total_mb} did not match expected {expect_total_mb} MiB"
        )

    # Execute a real FP32 GEMM on the fractional slice and verify clean sync.
    a = torch.randn((512, 512), device="cuda", dtype=torch.float32)
    b = torch.randn((512, 512), device="cuda", dtype=torch.float32)
    c = torch.matmul(a, b)
    torch.cuda.synchronize()
    checksum = float(c[0, 0].item())
    del a, b, c
    torch.cuda.empty_cache()

    oom_caught = False
    if expect_total_mb is not None:
        over_elems = ((expect_total_mb + 256) * MIB) // 4
        try:
            extra = torch.empty((over_elems,), device="cuda", dtype=torch.float32)
            del extra
        except torch.cuda.OutOfMemoryError:
            oom_caught = True
        if not oom_caught:
            raise E2EVerificationError(
                f"torch allocation exceeding {expect_total_mb} MiB slice cap unexpectedly succeeded"
            )

    return {
        "installed": True,
        "passed": True,
        "torch_version": str(torch.__version__),
        "reported_total_mb": total_mb,
        "reported_free_mb": free_mb,
        "gemm_sample": round(checksum, 4),
        "over_cap_oom_caught": oom_caught,
    }


def run_cuda_worker(args: argparse.Namespace) -> int:
    """Execute pure-ctypes CUDA Driver + NVML workload inside an open-vgpu slice."""
    stop_requested = False

    def _handle_stop(_signum: int, _frame: Any) -> None:
        nonlocal stop_requested
        stop_requested = True

    signal.signal(signal.SIGTERM, _handle_stop)
    signal.signal(signal.SIGINT, _handle_stop)

    if args.check_torch:
        torch_report = _run_optional_torch_check(args.expect_total_mb)
        out = {
            "ok": True,
            "mode": "cuda-worker",
            "pid": os.getpid(),
            "torch": torch_report,
        }
        if args.ready_file:
            _atomic_write_json_0600(Path(args.ready_file), out)
        print(json.dumps(out, sort_keys=True), flush=True)
        return 0

    cuda = _load_cuda_driver()
    _check_cuda(cuda.cuInit(0), "cuInit")

    vis = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
    cuda_ordinal = 0 if vis else max(0, int(args.gpu_index))
    dev = ctypes.c_int(0)
    _check_cuda(cuda.cuDeviceGet(ctypes.byref(dev), cuda_ordinal), f"cuDeviceGet({cuda_ordinal})")

    name_buf = ctypes.create_string_buffer(128)
    _check_cuda(cuda.cuDeviceGetName(name_buf, 128, dev.value), "cuDeviceGetName")
    device_name = name_buf.value.decode("utf-8", errors="replace").strip()

    cc_major = ctypes.c_int(0)
    cc_minor = ctypes.c_int(0)
    _check_cuda(
        cuda.cuDeviceGetAttribute(
            ctypes.byref(cc_major),
            CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MAJOR,
            dev.value,
        ),
        "cuDeviceGetAttribute(MAJOR)",
    )
    _check_cuda(
        cuda.cuDeviceGetAttribute(
            ctypes.byref(cc_minor),
            CU_DEVICE_ATTRIBUTE_COMPUTE_CAPABILITY_MINOR,
            dev.value,
        ),
        "cuDeviceGetAttribute(MINOR)",
    )

    ctx = ctypes.c_void_p()
    retained_primary = False
    if hasattr(cuda, "cuDevicePrimaryCtxRetain") and hasattr(cuda, "cuCtxSetCurrent"):
        _check_cuda(cuda.cuDevicePrimaryCtxRetain(ctypes.byref(ctx), dev.value), "cuDevicePrimaryCtxRetain")
        retained_primary = True
        _check_cuda(cuda.cuCtxSetCurrent(ctx), "cuCtxSetCurrent")
    elif hasattr(cuda, "cuCtxCreate_v2"):
        _check_cuda(cuda.cuCtxCreate_v2(ctypes.byref(ctx), 0, dev.value), "cuCtxCreate_v2")
    else:
        raise E2EVerificationError("libcuda lacks both cuDevicePrimaryCtxRetain and cuCtxCreate_v2")

    allocated_dptr = ctypes.c_uint64(0)
    ptx_scratch_dptr = ctypes.c_uint64(0)
    ptx_mod = ctypes.c_void_p()

    try:
        dev_total_b = ctypes.c_size_t(0)
        _check_cuda(cuda.cuDeviceTotalMem_v2(ctypes.byref(dev_total_b), dev.value), "cuDeviceTotalMem_v2")
        free_before_b = ctypes.c_size_t(0)
        total_b = ctypes.c_size_t(0)
        _check_cuda(
            cuda.cuMemGetInfo_v2(ctypes.byref(free_before_b), ctypes.byref(total_b)),
            "cuMemGetInfo_v2(before)",
        )

        cu_total_mb = int(total_b.value // MIB)
        cu_dev_total_mb = int(dev_total_b.value // MIB)
        cu_free_before_mb = int(free_before_b.value // MIB)

        nvml_idx = _resolve_physical_nvml_index(args.gpu_index)
        nvml_mem = _query_nvml_memory_mb(nvml_idx)

        if args.expect_total_mb is not None:
            if abs(cu_total_mb - args.expect_total_mb) > 1:
                raise E2EVerificationError(
                    f"cuMemGetInfo_v2 total_mb={cu_total_mb} != expected {args.expect_total_mb} MiB"
                )
            if abs(cu_dev_total_mb - args.expect_total_mb) > 1:
                raise E2EVerificationError(
                    f"cuDeviceTotalMem_v2 total_mb={cu_dev_total_mb} != expected {args.expect_total_mb} MiB"
                )
            if nvml_mem is not None and abs(nvml_mem["total_mb"] - args.expect_total_mb) > 1:
                raise E2EVerificationError(
                    f"nvmlDeviceGetMemoryInfo total_mb={nvml_mem['total_mb']} != expected {args.expect_total_mb} MiB"
                )

        if args.alloc_mb > 0:
            alloc_bytes = int(args.alloc_mb) * MIB
            rc_alloc = cuda.cuMemAlloc_v2(ctypes.byref(allocated_dptr), ctypes.c_size_t(alloc_bytes))
            _check_cuda(rc_alloc, f"cuMemAlloc_v2({args.alloc_mb} MiB)")

            # Fault physical HBM pages across 2 MiB strides and synchronize.
            stride = 2 * MIB
            offset = 0
            while offset < alloc_bytes:
                span = min(4096, alloc_bytes - offset)
                _check_cuda(
                    cuda.cuMemsetD8_v2(
                        ctypes.c_uint64(allocated_dptr.value + offset),
                        ctypes.c_ubyte(0xA5),
                        ctypes.c_size_t(span),
                    ),
                    "cuMemsetD8_v2",
                )
                offset += stride
            _check_cuda(cuda.cuCtxSynchronize(), "cuCtxSynchronize(alloc)")

        free_after_b = ctypes.c_size_t(0)
        total_after_b = ctypes.c_size_t(0)
        _check_cuda(
            cuda.cuMemGetInfo_v2(ctypes.byref(free_after_b), ctypes.byref(total_after_b)),
            "cuMemGetInfo_v2(after)",
        )
        cu_free_after_mb = int(free_after_b.value // MIB)
        cu_used_after_mb = max(0, int((total_after_b.value - free_after_b.value) // MIB))
        if args.alloc_mb > 0 and cu_used_after_mb < args.alloc_mb:
            raise E2EVerificationError(
                f"expected cuMemGetInfo_v2 used_mb >= {args.alloc_mb}, got {cu_used_after_mb}"
            )

        oom_result: dict[str, Any] | None = None
        if args.expect_oom_mb is not None and args.expect_oom_mb > 0:
            oom_dptr = ctypes.c_uint64(0)
            oom_bytes = int(args.expect_oom_mb) * MIB
            rc_oom = cuda.cuMemAlloc_v2(ctypes.byref(oom_dptr), ctypes.c_size_t(oom_bytes))
            if rc_oom == CUDA_SUCCESS and oom_dptr.value:
                cuda.cuMemFree_v2(oom_dptr)
                raise E2EVerificationError(
                    f"over-cap cuMemAlloc_v2({args.expect_oom_mb} MiB) unexpectedly returned CUDA_SUCCESS"
                )
            if rc_oom != CUDA_ERROR_OUT_OF_MEMORY:
                raise E2EVerificationError(
                    f"expected CUDA_ERROR_OUT_OF_MEMORY ({CUDA_ERROR_OUT_OF_MEMORY}), got CUresult={rc_oom}"
                )
            oom_result = {
                "attempted_mb": int(args.expect_oom_mb),
                "cu_result": int(rc_oom),
                "contained": True,
            }

        ptx_metrics: dict[str, Any] | None = None
        if args.ptx_iters > 0:
            sm_target = "sm_80" if cc_major.value >= 8 else "sm_70"
            ptx_source = PTX_SPIN_KERNEL_TEMPLATE.format(sm_target=sm_target).encode("ascii") + b"\x00"
            _check_cuda(cuda.cuModuleLoadData(ctypes.byref(ptx_mod), ptx_source), f"cuModuleLoadData({sm_target})")

            fn = ctypes.c_void_p()
            _check_cuda(
                cuda.cuModuleGetFunction(ctypes.byref(fn), ptx_mod, b"ovgpu_spin_kernel"),
                "cuModuleGetFunction(ovgpu_spin_kernel)",
            )

            grid_x = 256
            block_x = 256
            scratch_bytes = grid_x * block_x * 4
            _check_cuda(
                cuda.cuMemAlloc_v2(ctypes.byref(ptx_scratch_dptr), ctypes.c_size_t(scratch_bytes)),
                "cuMemAlloc_v2(ptx_scratch)",
            )

            arg_out = ctypes.c_uint64(ptx_scratch_dptr.value)
            arg_iters = ctypes.c_uint32(int(args.ptx_iters))
            params = (ctypes.c_void_p * 2)(
                ctypes.cast(ctypes.byref(arg_out), ctypes.c_void_p),
                ctypes.cast(ctypes.byref(arg_iters), ctypes.c_void_p),
            )
            null_extra = ctypes.POINTER(ctypes.c_void_p)()

            # Warm up 4 launches so PTX JIT compilation is excluded from timed pacing window.
            for _ in range(4):
                _check_cuda(
                    cuda.cuLaunchKernel(
                        fn,
                        grid_x,
                        1,
                        1,
                        block_x,
                        1,
                        1,
                        0,
                        None,
                        params,
                        null_extra,
                    ),
                    "cuLaunchKernel(warmup)",
                )
            _check_cuda(cuda.cuCtxSynchronize(), "cuCtxSynchronize(warmup)")

            launches = max(8, int(args.ptx_launches))
            t0 = time.perf_counter()
            for _ in range(launches):
                _check_cuda(
                    cuda.cuLaunchKernel(
                        fn,
                        grid_x,
                        1,
                        1,
                        block_x,
                        1,
                        1,
                        0,
                        None,
                        params,
                        null_extra,
                    ),
                    "cuLaunchKernel(timed)",
                )
            _check_cuda(cuda.cuCtxSynchronize(), "cuCtxSynchronize(timed)")
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            ptx_metrics = {
                "sm_target": sm_target,
                "ptx_iters": int(args.ptx_iters),
                "launches": launches,
                "elapsed_ms": round(elapsed_ms, 3),
                "per_launch_ms": round(elapsed_ms / launches, 4),
            }

        ready_payload: dict[str, Any] = {
            "ok": True,
            "mode": "cuda-worker",
            "pid": os.getpid(),
            "ppid": os.getppid(),
            "device_name": device_name,
            "compute_capability": f"{cc_major.value}.{cc_minor.value}",
            "allocated_mb": int(args.alloc_mb),
            "cu_total_mb": cu_total_mb,
            "cu_device_total_mb": cu_dev_total_mb,
            "cu_free_before_mb": cu_free_before_mb,
            "cu_free_after_mb": cu_free_after_mb,
            "cu_used_after_mb": cu_used_after_mb,
            "nvml_memory": nvml_mem,
            "oom_check": oom_result,
            "ptx": ptx_metrics,
            "ready_at": time.time(),
        }
        if args.ready_file:
            _atomic_write_json_0600(Path(args.ready_file), ready_payload)

        if args.hold_sec > 0:
            deadline = time.monotonic() + float(args.hold_sec)
            while not stop_requested and time.monotonic() < deadline:
                time.sleep(min(0.05, max(0.005, deadline - time.monotonic())))

        ready_payload["completed_at"] = time.time()
        ready_payload["stopped_by_signal"] = stop_requested
        print(json.dumps(ready_payload, sort_keys=True), flush=True)
        return 0
    finally:
        if ptx_scratch_dptr.value:
            cuda.cuMemFree_v2(ptx_scratch_dptr)
        if ptx_mod.value:
            cuda.cuModuleUnload(ptx_mod)
        if allocated_dptr.value:
            cuda.cuMemFree_v2(allocated_dptr)
        if retained_primary:
            if hasattr(cuda, "cuDevicePrimaryCtxRelease_v2"):
                cuda.cuDevicePrimaryCtxRelease_v2(dev.value)
            elif hasattr(cuda, "cuDevicePrimaryCtxRelease"):
                cuda.cuDevicePrimaryCtxRelease(dev.value)


class FleetHubAPIClient:
    """Hardened stdlib HTTPS/loopback client for vgpu.nodus-compute.ai Fleet Control Plane."""

    def __init__(self, hub_url: str, *, write_token: str, operator_key: str):
        cleaned = hub_url.strip().rstrip("/")
        parsed = urllib.parse.urlsplit(cleaned)
        host = (parsed.hostname or "").lower()
        is_loopback = host in {"127.0.0.1", "localhost", "::1"}
        if parsed.scheme != "https" and not (parsed.scheme == "http" and is_loopback):
            raise E2EVerificationError(f"hub_url must use https:// (or loopback http://), got {hub_url!r}")
        if parsed.username or parsed.password:
            raise E2EVerificationError("hub_url must not embed credentials")

        self.hub_url = cleaned
        self.write_token = write_token.strip()
        self.operator_key = operator_key.strip()

        ctx = ssl.create_default_context()
        if hasattr(ssl, "TLSVersion"):
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=ctx),
            _NoRedirectHandler(),
        )

    def request_json(
        self,
        method: str,
        path: str,
        *,
        token: str,
        payload: dict[str, Any] | None = None,
        timeout: float = 15.0,
    ) -> tuple[int, dict[str, Any]]:
        url = f"{self.hub_url}{path}"
        body = json.dumps(payload, sort_keys=True).encode("utf-8") if payload is not None else None
        headers = {
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "open-vgpu-live-fleet-e2e/0.4.0",
        }
        if body is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=body, headers=headers, method=method.upper())
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                raw = resp.read(2 * 1024 * 1024).decode("utf-8")
                parsed = json.loads(raw) if raw.strip() else {}
                if not isinstance(parsed, dict):
                    raise E2EVerificationError(f"{method} {path} returned non-object JSON")
                return int(resp.status), parsed
        except urllib.error.HTTPError as exc:
            err_raw = exc.read(8192).decode("utf-8", errors="replace")
            raise E2EVerificationError(
                f"{method} {path} failed with HTTP {exc.code}: {err_raw}"
            ) from None

    def get_state(self) -> dict[str, Any]:
        auth_tok = self.operator_key or self.write_token
        status, data = self.request_json("GET", "/api/v1/fleet/state", token=auth_tok)
        if status != 200 or not data.get("ok"):
            raise E2EVerificationError(f"GET /api/v1/fleet/state unexpected response: {data}")
        return data

    def patch_node(self, node_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        encoded = urllib.parse.quote(node_id, safe="")
        status, data = self.request_json(
            "PATCH",
            f"/api/v1/fleet/nodes/{encoded}",
            token=self.operator_key,
            payload=payload,
        )
        if status != 200 or not data.get("ok"):
            raise E2EVerificationError(f"PATCH /api/v1/fleet/nodes/{node_id} failed: {data}")
        return data

    def create_workload(self, payload: dict[str, Any]) -> dict[str, Any]:
        status, data = self.request_json(
            "POST",
            "/api/v1/fleet/workloads",
            token=self.operator_key,
            payload=payload,
        )
        if status not in {200, 201} or not data.get("ok") or not isinstance(data.get("workload"), dict):
            raise E2EVerificationError(f"POST /api/v1/fleet/workloads failed: {data}")
        return data["workload"]

    def delete_workload(self, workload_id: str) -> dict[str, Any]:
        encoded = urllib.parse.quote(workload_id, safe="")
        status, data = self.request_json(
            "DELETE",
            f"/api/v1/fleet/workloads/{encoded}",
            token=self.operator_key,
        )
        if status != 200 or not data.get("ok"):
            raise E2EVerificationError(f"DELETE /api/v1/fleet/workloads/{workload_id} failed: {data}")
        return data


def _resolve_open_vgpu_base_cmd(explicit_bin: str | None) -> tuple[list[str], dict[str, str]]:
    env = dict(os.environ)
    env["OPEN_VGPU_NO_ANALYTICS"] = "1"
    if explicit_bin:
        return [explicit_bin], env
    repo_pkg = REPO_ROOT / "src" / "open_vgpu" / "__init__.py"
    if repo_pkg.is_file():
        src_str = str(REPO_ROOT / "src")
        existing = [p for p in env.get("PYTHONPATH", "").split(os.pathsep) if p]
        if src_str not in existing:
            existing.insert(0, src_str)
        env["PYTHONPATH"] = os.pathsep.join(existing)
        return [sys.executable, "-m", "open_vgpu"], env
    found = shutil.which("open-vgpu")
    if found:
        return [found], env
    if Path("/usr/local/bin/open-vgpu").is_file():
        return ["/usr/local/bin/open-vgpu"], env
    raise E2EVerificationError("could not locate open-vgpu CLI or repository src/open_vgpu package")


def _poll_until(
    description: str,
    predicate,
    *,
    timeout_sec: float = 20.0,
    interval_sec: float = 0.5,
):
    deadline = time.monotonic() + timeout_sec
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        try:
            val = predicate()
            if val is not None and val is not False:
                return val
        except Exception as exc:
            last_err = exc
        time.sleep(interval_sec)
    detail = f" (last error: {last_err})" if last_err is not None else ""
    raise E2EVerificationError(f"timed out after {timeout_sec:.1f}s waiting for {description}{detail}")


def _find_node_and_gpu(
    fleet_state: dict[str, Any],
    node_id: str,
    gpu_index: int,
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    for node in fleet_state.get("nodes") or []:
        if isinstance(node, dict) and str(node.get("node_id")) == node_id:
            for gpu in node.get("gpus") or []:
                if isinstance(gpu, dict) and int(gpu.get("index", 0)) == gpu_index:
                    return node, gpu
            return node, None
    return None, None


def _wait_for_ready_file(path: Path, proc: subprocess.Popen[str], *, timeout_sec: float = 15.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if path.is_file() and not path.is_symlink():
            try:
                raw = path.read_text(encoding="utf-8")
                if raw.strip():
                    return json.loads(raw)
            except (OSError, ValueError):
                pass
        rc = proc.poll()
        if rc is not None:
            out, err = proc.communicate(timeout=2)
            raise E2EVerificationError(
                f"worker exited prematurely (rc={rc}) before writing {path}:\nstdout={out}\nstderr={err}"
            )
        time.sleep(0.05)
    raise E2EVerificationError(f"timed out waiting for worker ready file {path}")


def _stage_compact_worker_script(work_dir: Path) -> Path:
    """Copy this script to a short 0700 path so remote command strings stay well under 256 chars."""
    staged = work_dir / "w.py"
    src_bytes = Path(__file__).resolve().read_bytes()
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(str(staged), flags, 0o700)
    try:
        os.fchmod(fd, 0o700)
        os.write(fd, src_bytes)
    finally:
        os.close(fd)
    return staged


def run_node_agent_e2e(args: argparse.Namespace) -> int:
    """Run the 7-stage real-GPU + live Fleet Control-Plane E2E suite."""
    if (platform.system() or "").lower() != "linux":
        raise E2EVerificationError(
            f"node-agent-e2e requires a Linux NVIDIA GPU host, current platform is {platform.system()}"
        )

    write_token = (args.write_token or os.environ.get("OPEN_VGPU_WRITE_TOKEN") or "").strip()
    operator_key = (args.operator_key or os.environ.get("OPEN_VGPU_OPERATOR_KEY") or "").strip()
    if not write_token:
        raise E2EVerificationError("--write-token (ovgpu_wt_...) is required for --mode node-agent-e2e")
    if not operator_key:
        raise E2EVerificationError("--operator-key (ovgpu_op_...) is required for --mode node-agent-e2e")

    hub = FleetHubAPIClient(args.hub_url, write_token=write_token, operator_key=operator_key)
    base_cmd, base_env = _resolve_open_vgpu_base_cmd(args.open_vgpu_bin)
    gpu_index = int(args.gpu_index)
    raw_host = socket.gethostname() or platform.node() or "gpu-node"
    node_id = (args.node_id or raw_host).strip()
    sync_interval = max(1.0, float(args.sync_interval))

    temp_root = Path(tempfile.mkdtemp(prefix="ovgpu-e2e-", dir="/tmp"))
    os.chmod(temp_root, 0o700)
    created_state_dir = False
    if args.state_dir:
        state_dir = Path(args.state_dir).resolve()
        state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    else:
        state_dir = temp_root / "state"
        state_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        created_state_dir = True
    os.chmod(state_dir, 0o700)

    worker_script = _stage_compact_worker_script(temp_root)

    def _ovgpu_cmd(*sub_args: str) -> list[str]:
        return [*base_cmd, "--state-dir", str(state_dir), *sub_args]

    def _trigger_sync() -> dict[str, Any]:
        proc = subprocess.run(
            _ovgpu_cmd(
                "link",
                "sync",
                "--allow-remote-exec",
                "--hub-url",
                hub.hub_url,
                "--token",
                write_token,
                "--node-id",
                node_id,
            ),
            env=base_env,
            capture_output=True,
            text=True,
            timeout=25,
            check=False,
        )
        if proc.returncode != 0:
            raise E2EVerificationError(
                f"open-vgpu link sync failed (rc={proc.returncode}): {proc.stderr or proc.stdout}"
            )
        return json.loads(proc.stdout)

    stages_receipt: dict[str, Any] = {}
    started_at = time.time()
    daemon_started = False
    created_remote_workload_id: str | None = None

    try:
        # ------------------------------------------------------------------
        # STAGE 1: Daemon Enrollment & Online Heartbeat
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        daemon_proc = subprocess.run(
            _ovgpu_cmd(
                "link",
                "--daemon",
                "--allow-remote-exec",
                "--hub-url",
                hub.hub_url,
                "--token",
                write_token,
                "--node-id",
                node_id,
                "--interval",
                str(sync_interval),
            ),
            env=base_env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if daemon_proc.returncode != 0:
            raise E2EVerificationError(
                f"Stage 1 failed starting open-vgpu link --daemon (rc={daemon_proc.returncode}): "
                f"{daemon_proc.stderr or daemon_proc.stdout}"
            )
        daemon_info = json.loads(daemon_proc.stdout)
        daemon_pid = int(daemon_info.get("daemon_pid") or 0)
        if not daemon_info.get("daemon_running") or daemon_pid <= 1 or not _pid_is_alive(daemon_pid):
            raise E2EVerificationError(f"Stage 1 daemon did not stay alive: {daemon_info}")
        daemon_started = True

        def _check_stage1():
            st = hub.get_state()
            node, gpu = _find_node_and_gpu(st, node_id, gpu_index)
            if not node or not gpu:
                return None
            if node.get("online") is not True:
                return None
            return st, node, gpu

        st1, node1, gpu1 = _poll_until("Stage 1 online node heartbeat", _check_stage1, timeout_sec=20.0)
        gpu_model = str(gpu1.get("name") or "")
        gpu_uuid = str(gpu1.get("uuid") or "")
        gpu_temp_c = float(gpu1.get("temperature_c") or 0)
        gpu_total_mb = int(gpu1.get("total_mb") or 0)

        if not gpu_model or "virtual" in gpu_model.lower():
            raise E2EVerificationError(f"Stage 1 expected real physical GPU model, got {gpu_model!r}")
        if not gpu_uuid.startswith("GPU-") or "virtual" in gpu_uuid.lower():
            raise E2EVerificationError(f"Stage 1 expected real NVIDIA GPU UUID, got {gpu_uuid!r}")
        if gpu_temp_c <= 0:
            raise E2EVerificationError(f"Stage 1 expected physical GPU temperature_c > 0, got {gpu_temp_c}")
        if gpu_total_mb < 11264:
            raise E2EVerificationError(
                f"Stage 1 expected physical GPU total_mb >= 11264 MiB for 6g+4g concurrency, got {gpu_total_mb}"
            )

        stages_receipt["stage_1_daemon_enrollment"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "fleet_id": st1.get("fleet_id"),
            "node_id": node_id,
            "daemon_pid": daemon_pid,
            "online": True,
            "gpu_index": gpu_index,
            "gpu_model": gpu_model,
            "gpu_uuid": gpu_uuid,
            "temperature_c": gpu_temp_c,
            "total_vram_mb": gpu_total_mb,
        }

        # ------------------------------------------------------------------
        # STAGE 2: Multi-Slice Concurrent VRAM Isolation & Live shared.shm Usage
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        ready_a = temp_root / "ready_alpha.json"
        ready_b = temp_root / "ready_beta.json"
        proc_a = subprocess.Popen(
            _ovgpu_cmd(
                "run",
                "-g",
                str(gpu_index),
                "-m",
                "6g",
                "--sm",
                "40%",
                "--name",
                "slice-alpha",
                "--",
                sys.executable,
                str(worker_script),
                "--mode",
                "cuda-worker",
                "--gpu-index",
                str(gpu_index),
                "--alloc-mb",
                "2048",
                "--expect-total-mb",
                "6144",
                "--hold-sec",
                "30",
                "--ready-file",
                str(ready_a),
            ),
            env=base_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        proc_b = subprocess.Popen(
            _ovgpu_cmd(
                "run",
                "-g",
                str(gpu_index),
                "-m",
                "4g",
                "--sm",
                "25%",
                "--name",
                "slice-beta",
                "--",
                sys.executable,
                str(worker_script),
                "--mode",
                "cuda-worker",
                "--gpu-index",
                str(gpu_index),
                "--alloc-mb",
                "1024",
                "--expect-total-mb",
                "4096",
                "--hold-sec",
                "30",
                "--ready-file",
                str(ready_b),
            ),
            env=base_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            info_a = _wait_for_ready_file(ready_a, proc_a, timeout_sec=20.0)
            info_b = _wait_for_ready_file(ready_b, proc_b, timeout_sec=20.0)
            _trigger_sync()

            def _check_stage2():
                st = hub.get_state()
                _, gpu = _find_node_and_gpu(st, node_id, gpu_index)
                if not gpu:
                    return None
                by_name = {str(s.get("name")): s for s in (gpu.get("slices") or []) if isinstance(s, dict)}
                sa = by_name.get("slice-alpha")
                sb = by_name.get("slice-beta")
                if not sa or not sb:
                    return None
                if int(sa.get("reserved_mb") or 0) != 6144 or int(sb.get("reserved_mb") or 0) != 4096:
                    return None
                ua = int(sa.get("used_mb") or 0)
                ub = int(sb.get("used_mb") or 0)
                if not (1950 <= ua <= 2600 and ua < 6144):
                    return None
                if not (960 <= ub <= 1600 and ub < 4096):
                    return None
                if int(round(float(sa.get("compute_pct") or 0))) != 40:
                    return None
                if int(round(float(sb.get("compute_pct") or 0))) != 25:
                    return None
                return sa, sb

            slice_a_hub, slice_b_hub = _poll_until(
                "Stage 2 concurrent slice live shared.shm usage in fleet state",
                _check_stage2,
                timeout_sec=18.0,
            )
        finally:
            for p in (proc_a, proc_b):
                if p.poll() is None:
                    p.terminate()
            for p in (proc_a, proc_b):
                try:
                    p.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait(timeout=3)

        # Optional PyTorch verification inside a 2 GiB fractional slice when torch is installed.
        torch_verification: dict[str, Any] = {"installed": False, "skipped": True}
        if importlib.util.find_spec("torch") is not None:
            torch_proc = subprocess.run(
                _ovgpu_cmd(
                    "run",
                    "-g",
                    str(gpu_index),
                    "-m",
                    "2g",
                    "--sm",
                    "50%",
                    "--name",
                    "slice-torch-verify",
                    "--",
                    sys.executable,
                    str(worker_script),
                    "--mode",
                    "cuda-worker",
                    "--expect-total-mb",
                    "2048",
                    "--check-torch",
                ),
                env=base_env,
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
            if torch_proc.returncode != 0:
                raise E2EVerificationError(
                    f"Stage 2 optional PyTorch verification failed (rc={torch_proc.returncode}): "
                    f"{torch_proc.stderr or torch_proc.stdout}"
                )
            torch_verification = json.loads(torch_proc.stdout.strip().splitlines()[-1])["torch"]

        _trigger_sync()
        stages_receipt["stage_2_concurrent_vram_and_shm_usage"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "slice_alpha_local": {
                "cu_total_mb": info_a["cu_total_mb"],
                "nvml_memory": info_a["nvml_memory"],
                "allocated_mb": info_a["allocated_mb"],
            },
            "slice_alpha_hub": slice_a_hub,
            "slice_beta_local": {
                "cu_total_mb": info_b["cu_total_mb"],
                "nvml_memory": info_b["nvml_memory"],
                "allocated_mb": info_b["allocated_mb"],
            },
            "slice_beta_hub": slice_b_hub,
            "torch_verification": torch_verification,
        }

        # ------------------------------------------------------------------
        # STAGE 3: Real GPU Kernel SM Duty-Cycle Pacing (--sm 25% vs --sm 100%)
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        # Auto-calibrate PTX loop iteration count so each single kernel launch takes ~0.75 ms
        # (~6 ms per 8-launch sync window, well inside libopenvgpu.so's 0.2ms..25ms duty-cycle window).
        cal_proc = subprocess.run(
            _ovgpu_cmd(
                "run",
                "-g",
                str(gpu_index),
                "-m",
                "2g",
                "--sm",
                "100%",
                "--name",
                "slice-sm-calibrate",
                "--",
                sys.executable,
                str(worker_script),
                "--mode",
                "cuda-worker",
                "--gpu-index",
                str(gpu_index),
                "--ptx-iters",
                "65536",
                "--ptx-launches",
                "32",
            ),
            env=base_env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if cal_proc.returncode != 0:
            raise E2EVerificationError(
                f"Stage 3 PTX calibration failed (rc={cal_proc.returncode}): {cal_proc.stderr or cal_proc.stdout}"
            )
        cal_data = json.loads(cal_proc.stdout.strip().splitlines()[-1])
        cal_per_launch_ms = max(0.005, float(cal_data["ptx"]["per_launch_ms"]))
        calibrated_iters = int(65536 * (0.75 / cal_per_launch_ms))
        calibrated_iters = max(16384, min(8_000_000, calibrated_iters))

        def _run_ptx_paced(sm_flag: str, slice_name: str) -> dict[str, Any]:
            p = subprocess.run(
                _ovgpu_cmd(
                    "run",
                    "-g",
                    str(gpu_index),
                    "-m",
                    "2g",
                    "--sm",
                    sm_flag,
                    "--name",
                    slice_name,
                    "--",
                    sys.executable,
                    str(worker_script),
                    "--mode",
                    "cuda-worker",
                    "--gpu-index",
                    str(gpu_index),
                    "--ptx-iters",
                    str(calibrated_iters),
                    "--ptx-launches",
                    "192",
                ),
                env=base_env,
                capture_output=True,
                text=True,
                timeout=45,
                check=False,
            )
            if p.returncode != 0:
                raise E2EVerificationError(
                    f"Stage 3 PTX burst ({sm_flag}) failed (rc={p.returncode}): {p.stderr or p.stdout}"
                )
            return json.loads(p.stdout.strip().splitlines()[-1])["ptx"]

        ptx_full = _run_ptx_paced("100%", "slice-sm-100")
        ptx_throttled = _run_ptx_paced("25%", "slice-sm-25")
        ms_full = max(0.1, float(ptx_full["elapsed_ms"]))
        ms_throttled = float(ptx_throttled["elapsed_ms"])
        stretch_ratio = round(ms_throttled / ms_full, 3)
        if stretch_ratio < 1.6:
            raise E2EVerificationError(
                f"Stage 3 expected --sm 25% wall-clock stretch >= 1.6x vs --sm 100%, "
                f"got {stretch_ratio}x ({ms_throttled:.2f} ms vs {ms_full:.2f} ms)"
            )

        stages_receipt["stage_3_sm_duty_cycle_pacing"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "calibrated_ptx_iters": calibrated_iters,
            "sm_100_pct": ptx_full,
            "sm_25_pct": ptx_throttled,
            "stretch_ratio": stretch_ratio,
        }

        # ------------------------------------------------------------------
        # STAGE 4: Hard OOM Containment & Live oom.contained Audit Event
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        _trigger_sync()
        pre_oom_state = hub.get_state()
        before_denials = int(pre_oom_state.get("summary", {}).get("contained_denials") or 0)
        before_oom_events = {
            int(ev.get("event_id", 0))
            for ev in (pre_oom_state.get("events") or [])
            if isinstance(ev, dict) and ev.get("kind") == "oom.contained"
        }

        sibling_ready = temp_root / "ready_sibling.json"
        sibling_proc = subprocess.Popen(
            _ovgpu_cmd(
                "run",
                "-g",
                str(gpu_index),
                "-m",
                "2g",
                "--sm",
                "30%",
                "--name",
                "slice-sibling-healthy",
                "--",
                sys.executable,
                str(worker_script),
                "--mode",
                "cuda-worker",
                "--gpu-index",
                str(gpu_index),
                "--alloc-mb",
                "512",
                "--expect-total-mb",
                "2048",
                "--hold-sec",
                "12",
                "--ready-file",
                str(sibling_ready),
            ),
            env=base_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            _wait_for_ready_file(sibling_ready, sibling_proc, timeout_sec=15.0)

            oom_proc = subprocess.run(
                _ovgpu_cmd(
                    "run",
                    "-g",
                    str(gpu_index),
                    "-m",
                    "2g",
                    "--name",
                    "slice-oom-contained",
                    "--",
                    sys.executable,
                    str(worker_script),
                    "--mode",
                    "cuda-worker",
                    "--gpu-index",
                    str(gpu_index),
                    "--expect-total-mb",
                    "2048",
                    "--expect-oom-mb",
                    "2560",
                ),
                env=base_env,
                capture_output=True,
                text=True,
                timeout=25,
                check=False,
            )
            if oom_proc.returncode != 0:
                raise E2EVerificationError(
                    f"Stage 4 OOM containment worker failed (rc={oom_proc.returncode}): "
                    f"{oom_proc.stderr or oom_proc.stdout}"
                )
            oom_worker_out = json.loads(oom_proc.stdout.strip().splitlines()[-1])
            if oom_worker_out.get("oom_check", {}).get("cu_result") != CUDA_ERROR_OUT_OF_MEMORY:
                raise E2EVerificationError(f"Stage 4 unexpected OOM check payload: {oom_worker_out}")

            if sibling_proc.poll() is not None:
                sib_out, sib_err = sibling_proc.communicate(timeout=2)
                raise E2EVerificationError(
                    f"Stage 4 sibling slice died during neighbor OOM attempt: {sib_err or sib_out}"
                )
            sibling_proc.terminate()
            sib_rc = sibling_proc.wait(timeout=8)
            if sib_rc != 0:
                sib_out, sib_err = sibling_proc.communicate(timeout=2)
                raise E2EVerificationError(
                    f"Stage 4 sibling slice exited non-zero (rc={sib_rc}): {sib_err or sib_out}"
                )
        finally:
            if sibling_proc.poll() is None:
                sibling_proc.kill()
                sibling_proc.wait(timeout=3)

        _trigger_sync()

        def _check_stage4():
            st = hub.get_state()
            after_denials = int(st.get("summary", {}).get("contained_denials") or 0)
            if after_denials <= before_denials:
                return None
            new_events = [
                ev
                for ev in (st.get("events") or [])
                if isinstance(ev, dict)
                and ev.get("kind") == "oom.contained"
                and int(ev.get("event_id", 0)) not in before_oom_events
            ]
            if not new_events:
                return None
            return after_denials, new_events[0]

        after_denials, oom_event = _poll_until(
            "Stage 4 summary.contained_denials increment and oom.contained event",
            _check_stage4,
            timeout_sec=18.0,
        )
        stages_receipt["stage_4_hard_oom_containment"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "cu_result": CUDA_ERROR_OUT_OF_MEMORY,
            "contained_denials_before": before_denials,
            "contained_denials_after": after_denials,
            "sibling_slice_healthy": True,
            "oom_event": oom_event,
        }

        # ------------------------------------------------------------------
        # STAGE 5: SIGKILL -9 Abrupt Crash Recovery
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        crash_ready = temp_root / "ready_sigkill.json"
        crash_proc = subprocess.Popen(
            _ovgpu_cmd(
                "run",
                "-g",
                str(gpu_index),
                "-m",
                "3g",
                "--name",
                "slice-sigkill-victim",
                "--",
                sys.executable,
                str(worker_script),
                "--mode",
                "cuda-worker",
                "--gpu-index",
                str(gpu_index),
                "--alloc-mb",
                "1536",
                "--expect-total-mb",
                "3072",
                "--hold-sec",
                "120",
                "--ready-file",
                str(crash_ready),
            ),
            env=base_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
        )
        crash_info = _wait_for_ready_file(crash_ready, crash_proc, timeout_sec=20.0)
        wrapper_pid = int(crash_proc.pid)
        child_worker_pid = int(crash_info["pid"])
        _trigger_sync()

        # Abruptly SIGKILL (-9) the entire process group, wrapper PID, and CUDA child PID.
        for killer in (
            lambda: os.killpg(wrapper_pid, signal.SIGKILL),
            lambda: os.kill(child_worker_pid, signal.SIGKILL),
            lambda: os.kill(wrapper_pid, signal.SIGKILL),
        ):
            try:
                killer()
            except OSError:
                pass
        crash_proc.wait(timeout=5)
        _poll_until(
            "Stage 5 child CUDA worker exit after SIGKILL",
            lambda: not _pid_is_alive(child_worker_pid),
            timeout_sec=5.0,
            interval_sec=0.1,
        )

        _trigger_sync()

        def _check_stage5():
            st = hub.get_state()
            _, gpu = _find_node_and_gpu(st, node_id, gpu_index)
            if not gpu:
                return None
            slices = [s for s in (gpu.get("slices") or []) if isinstance(s, dict)]
            if any(s.get("name") == "slice-sigkill-victim" for s in slices):
                return None
            if int(gpu.get("reserved_mb") or 0) != 0:
                return None
            return gpu

        reaped_gpu = _poll_until(
            "Stage 5 dead slice reap and zero leaked reserved_mb in fleet state",
            _check_stage5,
            timeout_sec=18.0,
        )

        active_list_proc = subprocess.run(
            _ovgpu_cmd("slice", "list", "--active"),
            env=base_env,
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
        active_slices_after_kill = json.loads(active_list_proc.stdout).get("slices", [])
        if active_slices_after_kill:
            raise E2EVerificationError(
                f"Stage 5 expected zero active local slices after SIGKILL reap, got {active_slices_after_kill}"
            )

        stages_receipt["stage_5_sigkill_crash_recovery"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "killed_wrapper_pid": wrapper_pid,
            "killed_cuda_worker_pid": child_worker_pid,
            "hub_reserved_mb_after_reap": int(reaped_gpu.get("reserved_mb") or 0),
            "local_committed_mb_after_reap": 0,
        }

        # ------------------------------------------------------------------
        # STAGE 6: Control-Plane Cordon & Uncordon Enforcement
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        hub.patch_node(node_id, {"schedulable": "cordoned"})
        try:
            sync_cordoned = _trigger_sync()
            if sync_cordoned.get("schedulable") != "cordoned":
                _poll_until(
                    "Stage 6 cordoned directive propagation",
                    lambda: _trigger_sync().get("schedulable") == "cordoned",
                    timeout_sec=10.0,
                )

            blocked_proc = subprocess.run(
                _ovgpu_cmd(
                    "run",
                    "-g",
                    str(gpu_index),
                    "-m",
                    "1g",
                    "--name",
                    "slice-cordoned-denied",
                    "--",
                    sys.executable,
                    str(worker_script),
                    "--mode",
                    "cuda-worker",
                    "--alloc-mb",
                    "64",
                ),
                env=base_env,
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            combined_blocked = f"{blocked_proc.stdout}\n{blocked_proc.stderr}"
            if blocked_proc.returncode == 0 or "node_cordoned" not in combined_blocked:
                raise E2EVerificationError(
                    f"Stage 6 expected open-vgpu run to fail closed with node_cordoned while cordoned, "
                    f"got rc={blocked_proc.returncode}: {combined_blocked}"
                )
        finally:
            hub.patch_node(node_id, {"schedulable": "active"})
            _poll_until(
                "Stage 6 active uncordon directive propagation",
                lambda: _trigger_sync().get("schedulable") == "active",
                timeout_sec=10.0,
            )

        uncordoned_proc = subprocess.run(
            _ovgpu_cmd(
                "run",
                "-g",
                str(gpu_index),
                "-m",
                "1g",
                "--name",
                "slice-after-uncordon",
                "--",
                sys.executable,
                str(worker_script),
                "--mode",
                "cuda-worker",
                "--gpu-index",
                str(gpu_index),
                "--alloc-mb",
                "128",
                "--expect-total-mb",
                "1024",
            ),
            env=base_env,
            capture_output=True,
            text=True,
            timeout=25,
            check=False,
        )
        if uncordoned_proc.returncode != 0:
            raise E2EVerificationError(
                f"Stage 6 open-vgpu run after uncordon failed (rc={uncordoned_proc.returncode}): "
                f"{uncordoned_proc.stderr or uncordoned_proc.stdout}"
            )

        stages_receipt["stage_6_cordon_and_uncordon"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "cordoned_exit_code": blocked_proc.returncode,
            "cordoned_error_verified": "node_cordoned",
            "uncordoned_exit_code": uncordoned_proc.returncode,
        }

        # ------------------------------------------------------------------
        # STAGE 7: Remote Control-Plane Slice Schedule & Remote Slice Release
        # ------------------------------------------------------------------
        t_stage = time.perf_counter()
        remote_ready = temp_root / "r7.json"
        remote_cmd = " ".join(
            [
                shlex.quote(sys.executable),
                shlex.quote(str(worker_script)),
                "--mode",
                "cuda-worker",
                "--alloc-mb",
                "1024",
                "--hold-sec",
                "25",
                "--ready-file",
                shlex.quote(str(remote_ready)),
            ]
        )
        if len(remote_cmd) > 250:
            raise E2EVerificationError(
                f"Stage 7 remote command exceeds 256-char control-plane cap ({len(remote_cmd)} chars): {remote_cmd}"
            )

        remote_name = f"remote-e2e-{uuid.uuid4().hex[:6]}"
        scheduled = hub.create_workload(
            {
                "name": remote_name,
                "owner": "e2e/control-plane",
                "node_id": node_id,
                "gpu_index": gpu_index,
                "mem_limit_mb": 2048,
                "compute_pct": 35,
                "policy": "hard_cap",
                "command": remote_cmd,
            }
        )
        workload_id = str(scheduled["workload_id"])
        created_remote_workload_id = workload_id

        # Let the running background daemon claim and spawn the workload across sync ticks.
        def _check_stage7_running():
            st = hub.get_state()
            _, gpu = _find_node_and_gpu(st, node_id, gpu_index)
            if not gpu:
                return None
            w_match = next(
                (
                    w
                    for w in (st.get("workloads") or [])
                    if isinstance(w, dict) and str(w.get("workload_id")) == workload_id
                ),
                None,
            )
            s_match = next(
                (
                    s
                    for s in (gpu.get("slices") or [])
                    if isinstance(s, dict)
                    and (str(s.get("slice_id") or s.get("id")) == workload_id or str(s.get("name")) == remote_name)
                ),
                None,
            )
            if not w_match or not s_match:
                return None
            if str(w_match.get("state")) != "running" or str(s_match.get("state")) != "running":
                return None
            if int(s_match.get("used_mb") or 0) < 900:
                return None
            return w_match, s_match

        claimed_workload, claimed_slice = _poll_until(
            f"Stage 7 daemon claim and live GPU allocation >= 900 MiB for {workload_id}",
            _check_stage7_running,
            timeout_sec=25.0,
        )

        remote_worker_pid = 0
        if remote_ready.is_file() and not remote_ready.is_symlink():
            try:
                remote_worker_pid = int(json.loads(remote_ready.read_text(encoding="utf-8")).get("pid") or 0)
            except (OSError, ValueError):
                remote_worker_pid = 0

        # Release the workload remotely via DELETE /api/v1/fleet/workloads/<workload_id>
        hub.delete_workload(workload_id)
        created_remote_workload_id = None

        def _check_stage7_released():
            st = hub.get_state()
            _, gpu = _find_node_and_gpu(st, node_id, gpu_index)
            if not gpu:
                return None
            still_in_workloads = any(
                isinstance(w, dict) and str(w.get("workload_id")) == workload_id
                for w in (st.get("workloads") or [])
            )
            still_in_slices = any(
                isinstance(s, dict)
                and (str(s.get("slice_id") or s.get("id")) == workload_id or str(s.get("name")) == remote_name)
                for s in (gpu.get("slices") or [])
            )
            if still_in_workloads or still_in_slices:
                return None
            if remote_worker_pid > 1 and _pid_is_alive(remote_worker_pid):
                return None
            return True

        _poll_until(
            f"Stage 7 remote termination and slice removal for {workload_id}",
            _check_stage7_released,
            timeout_sec=20.0,
        )

        stages_receipt["stage_7_remote_schedule_and_release"] = {
            "passed": True,
            "duration_ms": round((time.perf_counter() - t_stage) * 1000.0, 2),
            "workload_id": workload_id,
            "workload_name": remote_name,
            "remote_worker_pid": remote_worker_pid,
            "claimed_state": claimed_workload.get("state"),
            "observed_used_mb": int(claimed_slice.get("used_mb") or 0),
            "remote_process_terminated": True,
            "removed_from_fleet_state": True,
        }

        receipt: dict[str, Any] = {
            "ok": True,
            "schema": "open_vgpu.live_fleet_e2e.v1",
            "hub_url": hub.hub_url,
            "fleet_id": st1.get("fleet_id"),
            "node_id": node_id,
            "gpu_index": gpu_index,
            "gpu_model": gpu_model,
            "gpu_uuid": gpu_uuid,
            "started_at": started_at,
            "completed_at": time.time(),
            "total_duration_sec": round(time.time() - started_at, 3),
            "stages": stages_receipt,
        }
        if args.json_out:
            _atomic_write_json_0600(Path(args.json_out), receipt)
        print(json.dumps(receipt, indent=2, sort_keys=True), flush=True)
        return 0
    finally:
        if created_remote_workload_id:
            try:
                hub.delete_workload(created_remote_workload_id)
            except Exception:
                pass
        if daemon_started:
            subprocess.run(
                _ovgpu_cmd("link", "--stop-daemon"),
                env=base_env,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
        if created_state_dir:
            shutil.rmtree(temp_root, ignore_errors=True)
        else:
            shutil.rmtree(temp_root, ignore_errors=True)


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="live_fleet_e2e.py",
        description="Real-GPU and Live Fleet Control-Plane E2E verification harness for open-vgpu",
    )
    p.add_argument(
        "--mode",
        required=True,
        choices=["node-agent-e2e", "cuda-worker"],
        help="execution mode: node-agent-e2e (7-stage orchestrator) or cuda-worker (in-slice GPU probe)",
    )

    # node-agent-e2e options
    p.add_argument(
        "--hub-url",
        default=os.environ.get("OPEN_VGPU_HUB_URL", DEFAULT_HUB_URL),
        help="Fleet Hub base URL (default: https://vgpu.nodus-compute.ai)",
    )
    p.add_argument(
        "--write-token",
        default=os.environ.get("OPEN_VGPU_WRITE_TOKEN", ""),
        help="Fleet write token (ovgpu_wt_...) used by node daemon",
    )
    p.add_argument(
        "--operator-key",
        default=os.environ.get("OPEN_VGPU_OPERATOR_KEY", ""),
        help="Fleet operator key (ovgpu_op_...) used for control-plane mutations and state assertions",
    )
    p.add_argument(
        "--node-id",
        default=None,
        help="optional node_id override (defaults to system hostname)",
    )
    p.add_argument(
        "--state-dir",
        default=None,
        help="optional open-vgpu state directory (defaults to an isolated 0700 /tmp directory)",
    )
    p.add_argument(
        "--open-vgpu-bin",
        default=os.environ.get("OPEN_VGPU_BIN") or None,
        help="optional path to open-vgpu executable",
    )
    p.add_argument(
        "--sync-interval",
        type=float,
        default=1.5,
        help="background daemon sync interval in seconds during E2E verification (default: 1.5)",
    )
    p.add_argument(
        "--json-out",
        default=None,
        help="optional file path to write the 0600 JSON E2E verification receipt",
    )

    # shared & cuda-worker options
    p.add_argument("--gpu-index", type=int, default=0, help="physical GPU index (default: 0)")
    p.add_argument("--alloc-mb", type=int, default=0, help="MiB to allocate via cuMemAlloc_v2 in cuda-worker mode")
    p.add_argument("--hold-sec", type=float, default=0.0, help="seconds to hold allocation in cuda-worker mode")
    p.add_argument(
        "--expect-total-mb",
        type=int,
        default=None,
        help="assert cuMemGetInfo_v2, cuDeviceTotalMem_v2, and NVML total MiB equal this slice cap",
    )
    p.add_argument(
        "--expect-oom-mb",
        type=int,
        default=None,
        help="attempt an over-cap cuMemAlloc_v2 of this many MiB and assert CUDA_ERROR_OUT_OF_MEMORY == 2",
    )
    p.add_argument(
        "--ptx-iters",
        type=int,
        default=0,
        help="inner loop iterations per thread for the inline PTX sm_80 compute spin kernel",
    )
    p.add_argument(
        "--ptx-launches",
        type=int,
        default=192,
        help="number of timed kernel launches for SM duty-cycle pacing measurement (default: 192)",
    )
    p.add_argument(
        "--ready-file",
        default=None,
        help="optional path where cuda-worker atomically writes its ready JSON telemetry before holding",
    )
    p.add_argument(
        "--check-torch",
        action="store_true",
        help="run optional PyTorch fractional-slice VRAM cap, GEMM, and OOM containment check",
    )
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    try:
        if args.mode == "cuda-worker":
            return run_cuda_worker(args)
        return run_node_agent_e2e(args)
    except E2EVerificationError as exc:
        err_doc = {
            "ok": False,
            "mode": args.mode,
            "error": str(exc),
        }
        print(json.dumps(err_doc, indent=2, sort_keys=True), file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
