#!/usr/bin/env python3
"""Real-Silicon Multi-GPU High-Stress Torture & Gap-Probe Suite for open-vgpu.

Executes 7 deep stress & adversarial gap-probe workloads (S1..S7) against live NVIDIA
GPU silicon and `libopenvgpu.so`:

  S1. 32-Thread Concurrent CUDA Allocation, Stream & Pool Race Hammer (4,800+ cycles, 2048 MiB cap)
  S2. Live NVIDIA Driver Adversarial Integer-Overflow & Security Fuzzing (PR #98 silicon proof)
  S3. 4-Tenant Noisy-Neighbor Contention, 10-Wave SIGKILL -9 Crash Storm & Gap Probe #96
  S4. PyTorch expandable_segments:True (CUDA VMM cuMemCreate/cuMemRelease) & torch.compile Probe
  S5. Multi-GPU (2x GPU) Cross-Device Async Stream/Pool (#94), NVML Ordinal (#84) & 2-GPU NCCL DDP
  S6. CLI Lifecycle, Security Audit & SIGTERM Cleanup Gap Probe (#89)
  S7. 10,000-Launch Kernel & 2,000-Pair Allocator Micro-Overhead Benchmark (Native vs libopenvgpu.so)
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import signal
import subprocess
import sys
import tempfile
import textwrap
import time
from pathlib import Path
from typing import Any


def _gpu_metadata() -> list[dict[str, Any]]:
    if not shutil.which("nvidia-smi"):
        return []
    p = subprocess.run(
        [
            "nvidia-smi",
            "--query-gpu=index,name,uuid,driver_version,memory.total,compute_cap",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
    )
    if p.returncode != 0 or not p.stdout.strip():
        return []
    gpus: list[dict[str, Any]] = []
    for line in p.stdout.strip().splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) >= 6:
            gpus.append({
                "index": int(parts[0]),
                "name": parts[1],
                "uuid": parts[2],
                "driver_version": parts[3],
                "memory_total_mb": int(float(parts[4])),
                "compute_cap": parts[5],
            })
    return gpus


def _run_py(name: str, code: str, env_overrides: dict[str, str], timeout: int = 240) -> dict[str, Any]:
    t0 = time.monotonic()
    env = {**os.environ, **env_overrides}
    try:
        proc = subprocess.run(
            [sys.executable, "-c", textwrap.dedent(code)],
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        elapsed_ms = round((time.monotonic() - t0) * 1000.0, 2)
        return {
            "test": name,
            "passed": False,
            "elapsed_ms": elapsed_ms,
            "error": f"timeout after {timeout}s",
            "stdout": (exc.stdout or "")[-2000:] if isinstance(exc.stdout, str) else "",
            "stderr": (exc.stderr or "")[-2000:] if isinstance(exc.stderr, str) else "",
            "metrics": {},
        }
    elapsed_ms = round((time.monotonic() - t0) * 1000.0, 2)
    metrics: dict[str, Any] = {}
    for line in proc.stdout.splitlines():
        if line.startswith("STRESS_JSON:"):
            metrics = json.loads(line[len("STRESS_JSON:"):])
    ok = proc.returncode == 0 and bool(metrics.get("ok"))
    res: dict[str, Any] = {
        "test": name,
        "passed": ok,
        "returncode": proc.returncode,
        "elapsed_ms": elapsed_ms,
        "metrics": metrics,
    }
    if not ok:
        res["stdout"] = proc.stdout[-2500:]
        res["stderr"] = proc.stderr[-2500:]
    return res


COMMON_CTYPES_HELPERS = r"""
import ctypes, ctypes.util, glob, os, torch

def load_cudart():
    candidates = []
    found = ctypes.util.find_library("cudart")
    if found:
        candidates.append(found)
    candidates.extend(["libcudart.so", "libcudart.so.12", "libcudart.so.11.0"])
    torch_dir = os.path.dirname(torch.__file__)
    candidates.extend(sorted(glob.glob(os.path.join(torch_dir, "..", "nvidia", "cuda_runtime", "lib", "libcudart.so*"))))
    candidates.extend(sorted(glob.glob("/usr/local/cuda*/lib64/libcudart.so*")))
    candidates.extend(sorted(glob.glob("/usr/lib/x86_64-linux-gnu/libcudart.so*")))
    for c in candidates:
        try:
            lib = ctypes.CDLL(c)
            lib.cudaMalloc.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_size_t]
            lib.cudaMalloc.restype = ctypes.c_int
            lib.cudaFree.argtypes = [ctypes.c_void_p]
            lib.cudaFree.restype = ctypes.c_int
            lib.cudaMallocAsync.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_size_t, ctypes.c_void_p]
            lib.cudaMallocAsync.restype = ctypes.c_int
            lib.cudaFreeAsync.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            lib.cudaFreeAsync.restype = ctypes.c_int
            lib.cudaGetLastError.argtypes = []
            lib.cudaGetLastError.restype = ctypes.c_int
            lib.cudaStreamCreate.argtypes = [ctypes.POINTER(ctypes.c_void_p)]
            lib.cudaStreamCreate.restype = ctypes.c_int
            lib.cudaStreamSynchronize.argtypes = [ctypes.c_void_p]
            lib.cudaStreamSynchronize.restype = ctypes.c_int
            lib.cudaStreamDestroy.argtypes = [ctypes.c_void_p]
            lib.cudaStreamDestroy.restype = ctypes.c_int
            return lib, c
        except (OSError, AttributeError):
            continue
    raise RuntimeError("Could not locate libcudart.so")

def load_cuda_driver():
    cuda = ctypes.CDLL("libcuda.so.1")
    cuda.cuInit.argtypes = [ctypes.c_uint]
    cuda.cuInit.restype = ctypes.c_int
    cuda.cuMemAlloc_v2.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t]
    cuda.cuMemAlloc_v2.restype = ctypes.c_int
    cuda.cuMemFree_v2.argtypes = [ctypes.c_ulonglong]
    cuda.cuMemFree_v2.restype = ctypes.c_int
    cuda.cuMemAllocAsync.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t, ctypes.c_void_p]
    cuda.cuMemAllocAsync.restype = ctypes.c_int
    cuda.cuMemFreeAsync.argtypes = [ctypes.c_ulonglong, ctypes.c_void_p]
    cuda.cuMemFreeAsync.restype = ctypes.c_int
    cuda.cuMemAllocFromPoolAsync.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
    cuda.cuMemAllocFromPoolAsync.restype = ctypes.c_int
    cuda.cuMemGetInfo_v2.argtypes = [ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)]
    cuda.cuMemGetInfo_v2.restype = ctypes.c_int
    cuda.cuCtxGetCurrent.argtypes = [ctypes.POINTER(ctypes.c_void_p)]
    cuda.cuCtxGetCurrent.restype = ctypes.c_int
    cuda.cuCtxSetCurrent.argtypes = [ctypes.c_void_p]
    cuda.cuCtxSetCurrent.restype = ctypes.c_int
    cuda.cuCtxSynchronize.argtypes = []
    cuda.cuCtxSynchronize.restype = ctypes.c_int
    cuda.cuStreamCreate.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_uint]
    cuda.cuStreamCreate.restype = ctypes.c_int
    cuda.cuStreamSynchronize.argtypes = [ctypes.c_void_p]
    cuda.cuStreamSynchronize.restype = ctypes.c_int
    cuda.cuStreamDestroy_v2.argtypes = [ctypes.c_void_p]
    cuda.cuStreamDestroy_v2.restype = ctypes.c_int
    return cuda
"""


def run_s1_32thread_race_hammer(shim: str) -> dict[str, Any]:
    code = COMMON_CTYPES_HELPERS + r"""
import json, random, threading, time

_anchor = torch.empty(1, device="cuda:0")
torch.cuda.synchronize()
cuda = load_cuda_driver()
cudart, cudart_path = load_cudart()

ctx = ctypes.c_void_p()
assert cuda.cuCtxGetCurrent(ctypes.byref(ctx)) == 0 and ctx.value

CAP_BYTES = 2048 * 1024 * 1024
free0, tot0 = torch.cuda.mem_get_info(0)
assert tot0 == CAP_BYTES, f"Expected 2048 MiB virtual total, got {tot0}"

N_THREADS = 32
ITERS_PER_THREAD = 150  # 32 * 150 = 4,800 cycles (> 4,000)

lock = threading.Lock()
stats = {
    "sync_ok": 0,
    "sync_oom": 0,
    "async_ok": 0,
    "async_oom": 0,
    "torch_ok": 0,
    "torch_oom": 0,
    "max_observed_used_bytes": 0,
    "cap_violations": 0,
    "errors": [],
}

# Shared stream pool across threads to force stream-ordered pointer reuse races too
shared_streams = []
for _ in range(8):
    st = ctypes.c_void_p()
    assert cudart.cudaStreamCreate(ctypes.byref(st)) == 0
    shared_streams.append(st)

barrier = threading.Barrier(N_THREADS)

def worker(tid: int):
    rng = random.Random(1000 + tid)
    assert cuda.cuCtxSetCurrent(ctx) == 0
    torch.cuda.set_device(0)
    own_st = ctypes.c_void_p()
    assert cudart.cudaStreamCreate(ctypes.byref(own_st)) == 0
    t_stream = torch.cuda.Stream(device=0)
    held_sync = []
    held_async = []
    held_torch = []
    local_sync_ok = local_sync_oom = 0
    local_async_ok = local_async_oom = 0
    local_torch_ok = local_torch_oom = 0
    local_max_used = 0
    local_violations = 0

    try:
        barrier.wait(timeout=30)
        for step in range(ITERS_PER_THREAD):
            mode = step % 3
            mb = rng.choice([1, 2, 4, 8, 16, 32, 48, 64])
            nbytes = mb * 1024 * 1024

            if mode == 0:
                ptr = ctypes.c_void_p()
                rc = cudart.cudaMalloc(ctypes.byref(ptr), ctypes.c_size_t(nbytes))
                if rc == 0:
                    local_sync_ok += 1
                    held_sync.append(ptr)
                elif rc == 2:
                    cudart.cudaGetLastError()
                    local_sync_oom += 1
                else:
                    with lock:
                        stats["errors"].append(f"cudaMalloc unexpected rc={rc}")
                if len(held_sync) >= 2 or (held_sync and rng.random() < 0.65):
                    old = held_sync.pop(0)
                    frc = cudart.cudaFree(old)
                    if frc != 0:
                        with lock:
                            stats["errors"].append(f"cudaFree rc={frc}")

            elif mode == 1:
                st = own_st if (step & 1) else shared_streams[(tid + step) % len(shared_streams)]
                ptr = ctypes.c_void_p()
                rc = cudart.cudaMallocAsync(ctypes.byref(ptr), ctypes.c_size_t(nbytes), st)
                if rc == 0:
                    local_async_ok += 1
                    held_async.append((ptr, st))
                elif rc == 2:
                    cudart.cudaGetLastError()
                    local_async_oom += 1
                else:
                    with lock:
                        stats["errors"].append(f"cudaMallocAsync unexpected rc={rc}")
                if len(held_async) >= 2 or (held_async and rng.random() < 0.65):
                    old_p, old_st = held_async.pop(0)
                    frc = cudart.cudaFreeAsync(old_p, old_st)
                    if frc != 0:
                        with lock:
                            stats["errors"].append(f"cudaFreeAsync rc={frc}")

            else:
                try:
                    with torch.cuda.stream(t_stream):
                        t = torch.empty((mb * 256, 1024), dtype=torch.float32, device="cuda:0")
                    local_torch_ok += 1
                    held_torch.append(t)
                except torch.OutOfMemoryError:
                    local_torch_oom += 1
                if len(held_torch) >= 1:
                    held_torch.pop(0)

            if (step & 7) == 0:
                fb = ctypes.c_size_t()
                tb = ctypes.c_size_t()
                if cuda.cuMemGetInfo_v2(ctypes.byref(fb), ctypes.byref(tb)) == 0:
                    used_now = tb.value - fb.value
                    if used_now > local_max_used:
                        local_max_used = used_now
                    if tb.value > CAP_BYTES or used_now > CAP_BYTES:
                        local_violations += 1
    except Exception as exc:
        with lock:
            stats["errors"].append(f"tid={tid} exc={exc!r}")
    finally:
        for p in held_sync:
            cudart.cudaFree(p)
        for p, st in held_async:
            cudart.cudaFreeAsync(p, st)
        held_torch.clear()
        cudart.cudaStreamSynchronize(own_st)
        cudart.cudaStreamDestroy(own_st)
        t_stream.synchronize()
        with lock:
            stats["sync_ok"] += local_sync_ok
            stats["sync_oom"] += local_sync_oom
            stats["async_ok"] += local_async_ok
            stats["async_oom"] += local_async_oom
            stats["torch_ok"] += local_torch_ok
            stats["torch_oom"] += local_torch_oom
            if local_max_used > stats["max_observed_used_bytes"]:
                stats["max_observed_used_bytes"] = local_max_used
            stats["cap_violations"] += local_violations

t0 = time.monotonic()
threads = [threading.Thread(target=worker, args=(i,)) for i in range(N_THREADS)]
for th in threads:
    th.start()
for th in threads:
    th.join(timeout=120)
    assert not th.is_alive(), "Thread deadlocked!"

for st in shared_streams:
    cudart.cudaStreamSynchronize(st)
    cudart.cudaStreamDestroy(st)
torch.cuda.synchronize()
torch.cuda.empty_cache()
cuda.cuCtxSynchronize()
dt = time.monotonic() - t0

free1, tot1 = torch.cuda.mem_get_info(0)
# Note: stream memory pools may retain a small release threshold until trimmed; trim default pool to measure exact shim drift!
if hasattr(cuda, "cuDeviceGetDefaultMemPool") and hasattr(cuda, "cuMemPoolTrimTo"):
    pool = ctypes.c_void_p()
    cuda.cuDeviceGetDefaultMemPool.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_int]
    cuda.cuMemPoolTrimTo.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
    if cuda.cuDeviceGetDefaultMemPool(ctypes.byref(pool), 0) == 0:
        cuda.cuMemPoolTrimTo(pool, 0)
free1, tot1 = torch.cuda.mem_get_info(0)
drift_mib = round(((tot1 - free1) - (tot0 - free0)) / (1024 * 1024), 2)

# Verify fresh 1536 MiB allocation succeeds cleanly after freeing all allocations!
dptr_1536 = ctypes.c_ulonglong()
rc_1536 = cuda.cuMemAlloc_v2(ctypes.byref(dptr_1536), ctypes.c_size_t(1536 * 1024 * 1024))
assert rc_1536 == 0, f"Post-hammer 1536 MiB cuMemAlloc_v2 failed with rc={rc_1536} (free1_mib={free1 >> 20})"
assert cuda.cuMemFree_v2(dptr_1536) == 0

total_cycles = (
    stats["sync_ok"] + stats["sync_oom"] +
    stats["async_ok"] + stats["async_oom"] +
    stats["torch_ok"] + stats["torch_oom"]
)
assert not stats["errors"], f"Worker errors: {stats['errors'][:5]}"
assert stats["cap_violations"] == 0, f"Cap violated {stats['cap_violations']} times!"
assert total_cycles >= 4000, f"Expected >=4000 cycles, got {total_cycles}"

print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "threads": N_THREADS,
    "total_cycles": total_cycles,
    "cycles_per_sec": round(total_cycles / dt, 1),
    "elapsed_s": round(dt, 3),
    "cudart_path": cudart_path,
    "sync_ok": stats["sync_ok"],
    "sync_oom": stats["sync_oom"],
    "async_ok": stats["async_ok"],
    "async_oom": stats["async_oom"],
    "torch_ok": stats["torch_ok"],
    "torch_oom": stats["torch_oom"],
    "max_observed_used_mib": round(stats["max_observed_used_bytes"] / (1024 * 1024), 2),
    "cap_mib": 2048,
    "cap_violations": stats["cap_violations"],
    "post_cleanup_drift_mib": drift_mib,
    "fresh_1536_mib_alloc_succeeded": True,
}))
"""
    return _run_py("S1_32thread_concurrent_alloc_stream_pool_hammer", code, {
        "LD_PRELOAD": shim,
        "VGPU_MEM_LIMIT_MB": "2048",
    })


def run_s2_adversarial_overflow_fuzzing(shim: str) -> dict[str, Any]:
    code = COMMON_CTYPES_HELPERS + r"""
import json

_anchor = torch.empty(1, device="cuda:0")
torch.cuda.synchronize()
cuda = load_cuda_driver()
cudart, cudart_path = load_cudart()

class Arr3DDesc(ctypes.Structure):
    _fields_ = [
        ("w", ctypes.c_size_t),
        ("h", ctypes.c_size_t),
        ("d", ctypes.c_size_t),
        ("fmt", ctypes.c_uint),
        ("ch", ctypes.c_uint),
        ("flags", ctypes.c_uint),
    ]

class CUmemLocation(ctypes.Structure):
    _fields_ = [("type", ctypes.c_int), ("id", ctypes.c_int)]

class CUmemAllocationProp(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("requestedHandleTypes", ctypes.c_int),
        ("location", CUmemLocation),
        ("win32SecurityAttributes", ctypes.c_void_p),
        ("reserved", ctypes.c_ubyte * 64),
    ]

cuda.cuMemAllocPitch_v2.argtypes = [
    ctypes.POINTER(ctypes.c_ulonglong),
    ctypes.POINTER(ctypes.c_size_t),
    ctypes.c_size_t,
    ctypes.c_size_t,
    ctypes.c_uint,
]
cuda.cuMemAllocPitch_v2.restype = ctypes.c_int
cuda.cuArray3DCreate_v2.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(Arr3DDesc)]
cuda.cuArray3DCreate_v2.restype = ctypes.c_int
cuda.cuMipmappedArrayCreate.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(Arr3DDesc), ctypes.c_uint]
cuda.cuMipmappedArrayCreate.restype = ctypes.c_int
cuda.cuMemCreate.argtypes = [
    ctypes.POINTER(ctypes.c_ulonglong),
    ctypes.c_size_t,
    ctypes.POINTER(CUmemAllocationProp),
    ctypes.c_ulonglong,
]
cuda.cuMemCreate.restype = ctypes.c_int

SIZE_MAX = (1 << 64) - 1
free_before, tot_before = torch.cuda.mem_get_info(0)

vectors = {}

# 1. cuMemAlloc_v2(SIZE_MAX)
dptr = ctypes.c_ulonglong(0)
vectors["cuMemAlloc_v2_SIZE_MAX"] = int(cuda.cuMemAlloc_v2(ctypes.byref(dptr), ctypes.c_size_t(SIZE_MAX)))

# 2. cudaMalloc(SIZE_MAX - 64)
vptr = ctypes.c_void_p(0)
vectors["cudaMalloc_SIZE_MAX_minus_64"] = int(cudart.cudaMalloc(ctypes.byref(vptr), ctypes.c_size_t(SIZE_MAX - 64)))
cudart.cudaGetLastError()

# 3a. cuMemAllocPitch_v2(width=0x100000000, height=0x100000000) -> 2^32 * 2^32 = 2^64 mul overflow
pitch = ctypes.c_size_t(0)
vectors["cuMemAllocPitch_2pow32_x_2pow32"] = int(
    cuda.cuMemAllocPitch_v2(ctypes.byref(dptr), ctypes.byref(pitch), ctypes.c_size_t(0x100000000), ctypes.c_size_t(0x100000000), 4)
)
# 3b. cuMemAllocPitch_v2(width=SIZE_MAX - 100, height=2) -> width + 511 add overflow
vectors["cuMemAllocPitch_width_add511_overflow"] = int(
    cuda.cuMemAllocPitch_v2(ctypes.byref(dptr), ctypes.byref(pitch), ctypes.c_size_t(SIZE_MAX - 100), ctypes.c_size_t(2), 4)
)

# 4a. cuArray3DCreate_v2 3D dimension overflow (2^20 * 2^20 * 2^20 * 16B = 2^64)
h_arr = ctypes.c_void_p(0)
desc_3d = Arr3DDesc(0x100000, 0x100000, 0x100000, 0x20, 4, 0)
vectors["cuArray3DCreate_v2_3d_overflow"] = int(cuda.cuArray3DCreate_v2(ctypes.byref(h_arr), ctypes.byref(desc_3d)))

# 4b. cuMipmappedArrayCreate multi-level overflow
desc_mip = Arr3DDesc(0x80000000, 0x80000000, 0, 0x20, 4, 0)
vectors["cuMipmappedArrayCreate_overflow"] = int(cuda.cuMipmappedArrayCreate(ctypes.byref(h_arr), ctypes.byref(desc_mip), 8))

# 5. cuMemCreate near-SIZE_MAX granularity rounding (SIZE_MAX - 4095)
prop = CUmemAllocationProp()
prop.type = 1  # CU_MEM_ALLOCATION_TYPE_PINNED
prop.requestedHandleTypes = 0
prop.location = CUmemLocation(1, 0)  # CU_MEM_LOCATION_TYPE_DEVICE, dev 0
vmm_h = ctypes.c_ulonglong(0)
vectors["cuMemCreate_SIZE_MAX_minus_4095"] = int(
    cuda.cuMemCreate(ctypes.byref(vmm_h), ctypes.c_size_t(SIZE_MAX - 4095), ctypes.byref(prop), 0)
)

# 6. cuMemAllocAsync(SIZE_MAX - 15)
vectors["cuMemAllocAsync_SIZE_MAX_minus_15"] = int(
    cuda.cuMemAllocAsync(ctypes.byref(dptr), ctypes.c_size_t(SIZE_MAX - 15), ctypes.c_void_p(0))
)

all_oom_clean = all(rc == 2 for rc in vectors.values())
free_after, tot_after = torch.cuda.mem_get_info(0)
used_delta_bytes = (tot_after - free_after) - (tot_before - free_before)

# Verify normal PyTorch CUDA kernel works immediately afterward with zero driver fault
a = torch.randn(1024, 1024, device="cuda:0", dtype=torch.float32)
b = torch.randn(1024, 1024, device="cuda:0", dtype=torch.float32)
c = a @ b
torch.cuda.synchronize()
kernel_ok = bool(torch.isfinite(c).all().item())

assert all_oom_clean, f"Expected all fuzz vectors to return CUDA_ERROR_OUT_OF_MEMORY (2), got {vectors}"
assert used_delta_bytes == 0, f"Accounting counter drifted by {used_delta_bytes} bytes after fuzzing!"
assert kernel_ok, "Post-fuzz PyTorch CUDA matmul kernel produced non-finite values!"

print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "vectors_tested": len(vectors),
    "vector_return_codes": vectors,
    "all_returned_cuda_oom_2": all_oom_clean,
    "accounting_drift_bytes": used_delta_bytes,
    "post_fuzz_pytorch_matmul_ok": kernel_ok,
}))
"""
    return _run_py("S2_live_driver_integer_overflow_security_fuzzing", code, {
        "LD_PRELOAD": shim,
        "VGPU_MEM_LIMIT_MB": "2048",
    })


def run_s3_4tenant_storm_and_probe96(shim: str) -> dict[str, Any]:
    code = r"""
import json, math, os, signal, statistics, subprocess, sys, tempfile, time

SHIM = os.environ["OVGPU_TEST_SHIM"]

with tempfile.TemporaryDirectory() as td:
    # --- PART A: Gap Probe #96 (Stale VGPU_SHARED VRAM after SIGKILL before next alloc) ---
    probe96_shm = os.path.join(td, "probe96.shm")
    probe96_env = {**os.environ, "LD_PRELOAD": SHIM, "VGPU_MEM_LIMIT_MB": "3072", "VGPU_SHARED": probe96_shm}

    observer_script = '''
import ctypes, json, sys, torch

_anchor = torch.empty((4, 1024, 1024), dtype=torch.float32, device="cuda:0")
torch.cuda.synchronize()

nvml = ctypes.CDLL("libnvidia-ml.so.1")
class NvmlMem(ctypes.Structure):
    _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]
nvml.nvmlInit_v2()
dev_h = ctypes.c_void_p()
nvml.nvmlDeviceGetHandleByIndex_v2(ctypes.c_uint(0), ctypes.byref(dev_h))

print("OBSERVER_READY", flush=True)
for line in sys.stdin:
    cmd = line.strip()
    if cmd == "QUERY":
        free_b, tot_b = torch.cuda.mem_get_info(0)
        m = NvmlMem()
        nvml.nvmlDeviceGetMemoryInfo(dev_h, ctypes.byref(m))
        print(json.dumps({
            "cuda_total_mib": round(tot_b / 1048576, 2),
            "cuda_free_mib": round(free_b / 1048576, 2),
            "cuda_used_mib": round((tot_b - free_b) / 1048576, 2),
            "nvml_total_mib": round(m.total / 1048576, 2),
            "nvml_free_mib": round(m.free / 1048576, 2),
            "nvml_used_mib": round(m.used / 1048576, 2),
        }), flush=True)
    elif cmd == "TINY_ALLOC":
        cuda = ctypes.CDLL("libcuda.so.1")
        cuda.cuMemAlloc_v2.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t]
        cuda.cuMemFree_v2.argtypes = [ctypes.c_ulonglong]
        p = ctypes.c_ulonglong()
        rc = cuda.cuMemAlloc_v2(ctypes.byref(p), ctypes.c_size_t(4 * 1048576))
        if rc == 0:
            cuda.cuMemFree_v2(p)
        print(json.dumps({"tiny_alloc_rc": rc}), flush=True)
    elif cmd == "QUIT":
        break
'''
    obs = subprocess.Popen(
        [sys.executable, "-c", observer_script],
        env=probe96_env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert obs.stdout.readline().strip() == "OBSERVER_READY"

    def ask_obs(cmd: str):
        obs.stdin.write(cmd + "\n")
        obs.stdin.flush()
        return json.loads(obs.stdout.readline())

    q_base = ask_obs("QUERY")

    victim = subprocess.Popen(
        [sys.executable, "-c",
         "import time, torch; x = torch.empty((256, 1024, 1024), dtype=torch.float32, device='cuda:0'); torch.cuda.synchronize(); print('VICTIM_HELD', flush=True); time.sleep(120)"],
        env=probe96_env,
        stdout=subprocess.PIPE,
        text=True,
    )
    assert victim.stdout.readline().strip() == "VICTIM_HELD"
    q_alive = ask_obs("QUERY")

    victim.send_signal(signal.SIGKILL)
    victim.wait(timeout=15)
    time.sleep(0.25)

    q_after_sigkill_before_alloc = ask_obs("QUERY")

    ask_obs("TINY_ALLOC")
    q_after_reap = ask_obs("QUERY")

    obs.stdin.write("QUIT\n")
    obs.stdin.flush()
    obs.wait(timeout=10)

    stale_delta_mib = round(q_after_sigkill_before_alloc["cuda_used_mib"] - q_base["cuda_used_mib"], 2)
    nvml_stale_delta_mib = round(q_after_sigkill_before_alloc["nvml_used_mib"] - q_base["nvml_used_mib"], 2)
    probe96_bug_confirmed = stale_delta_mib >= 900.0

    # --- PART B: 4-Tenant Contention & 10-Wave SIGKILL -9 Crash Storm ---
    tenant_a_shm = os.path.join(td, "tenant_a.shm")
    bcd_shm = os.path.join(td, "tenants_bcd.shm")
    stop_flag = os.path.join(td, "stop_tenant_a")

    tenant_a_script = '''
import json, math, os, sys, time, torch, torch.nn as nn
stop_flag = sys.argv[1]
torch.manual_seed(42)
B, T, D, V = 16, 256, 384, 4096
layers = nn.ModuleList([
    nn.TransformerEncoderLayer(d_model=D, nhead=6, dim_feedforward=D*4, batch_first=True)
    for _ in range(3)
]).cuda()
emb = nn.Embedding(V, D).cuda()
head = nn.Linear(D, V).cuda()
params = list(layers.parameters()) + list(emb.parameters()) + list(head.parameters())
opt = torch.optim.AdamW(params, lr=3e-4)
scaler = torch.amp.GradScaler("cuda")
mask = nn.Transformer.generate_square_subsequent_mask(T, device="cuda")
x = torch.randint(0, V, (B, T), device="cuda")
y = torch.roll(x, shifts=-1, dims=1)

for _ in range(3):
    opt.zero_grad(set_to_none=True)
    with torch.amp.autocast("cuda", dtype=torch.float16):
        h = emb(x)
        for lyr in layers:
            h = lyr(h, src_mask=mask, is_causal=True)
        loss = nn.functional.cross_entropy(head(h).reshape(-1, V), y.reshape(-1))
    scaler.scale(loss).backward()
    scaler.step(opt)
    scaler.update()
torch.cuda.synchronize()

print("TENANT_A_TRAINING", flush=True)
latencies_ms = []
losses = []
ooms = 0
while not os.path.exists(stop_flag) or len(latencies_ms) < 40:
    t0 = time.perf_counter()
    try:
        opt.zero_grad(set_to_none=True)
        with torch.amp.autocast("cuda", dtype=torch.float16):
            h = emb(x)
            for lyr in layers:
                h = lyr(h, src_mask=mask, is_causal=True)
            loss = nn.functional.cross_entropy(head(h).reshape(-1, V), y.reshape(-1))
        scaler.scale(loss).backward()
        scaler.step(opt)
        scaler.update()
        torch.cuda.synchronize()
        latencies_ms.append((time.perf_counter() - t0) * 1000.0)
        losses.append(float(loss.item()))
    except torch.OutOfMemoryError:
        ooms += 1
    if len(latencies_ms) >= 300:
        break

lat_sorted = sorted(latencies_ms)
def pct(p):
    idx = min(len(lat_sorted) - 1, int(round((p / 100.0) * (len(lat_sorted) - 1))))
    return round(lat_sorted[idx], 3)

print("TENANT_A_JSON:" + json.dumps({
    "steps": len(latencies_ms),
    "ooms": ooms,
    "loss_start": round(losses[0], 4),
    "loss_end": round(losses[-1], 4),
    "all_finite": all(math.isfinite(v) for v in losses),
    "p50_ms": pct(50),
    "p95_ms": pct(95),
    "p99_ms": pct(99),
}), flush=True)
'''
    env_a = {**os.environ, "LD_PRELOAD": SHIM, "VGPU_MEM_LIMIT_MB": "4096", "VGPU_SHARED": tenant_a_shm}
    env_bcd = {**os.environ, "LD_PRELOAD": SHIM, "VGPU_MEM_LIMIT_MB": "3072", "VGPU_SHARED": bcd_shm}

    pa = subprocess.Popen([sys.executable, "-c", tenant_a_script, stop_flag], env=env_a, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert pa.stdout.readline().strip() == "TENANT_A_TRAINING"

    noisy_worker_code = '''
import time, torch
chunks = []
oom_hits = 0
for _ in range(24):
    try:
        chunks.append(torch.empty((64, 1024, 1024), dtype=torch.float32, device="cuda:0"))
        chunks[-1].fill_(1.0)
    except torch.OutOfMemoryError:
        oom_hits += 1
print(f"READY oom={oom_hits} held_mib={len(chunks)*256}", flush=True)
while True:
    if chunks:
        chunks[0].add_(1.0)
    time.sleep(0.02)
'''

    waves_completed = 0
    total_killed_workers = 0
    total_oom_walls_hit = 0
    for wave in range(10):
        procs = [
            subprocess.Popen([sys.executable, "-c", noisy_worker_code], env=env_bcd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            for _ in range(3)
        ]
        for p in procs:
            line = p.stdout.readline().strip()
            if "oom=" in line:
                for tok in line.split():
                    if tok.startswith("oom="):
                        total_oom_walls_hit += int(tok.split("=")[1])
        for p in procs:
            p.send_signal(signal.SIGKILL)
        for p in procs:
            p.wait(timeout=15)
            total_killed_workers += 1
        waves_completed += 1

    with open(stop_flag, "w") as fh:
        fh.write("done")
    out_a, err_a = pa.communicate(timeout=60)
    assert pa.returncode == 0, f"Tenant A failed: {out_a} {err_a}"
    tenant_a_metrics = None
    for line in out_a.splitlines():
        if line.startswith("TENANT_A_JSON:"):
            tenant_a_metrics = json.loads(line[len("TENANT_A_JSON:"):])
    assert tenant_a_metrics is not None

    reclaim_proc = subprocess.run(
        [sys.executable, "-c", "import torch; x = torch.empty((512, 1024, 1024), dtype=torch.float32, device='cuda:0'); torch.cuda.synchronize(); print('RECLAIMED_2048')"],
        env=env_bcd,
        capture_output=True,
        text=True,
        timeout=30,
    )
    reclaimed_2048_ok = reclaim_proc.returncode == 0 and "RECLAIMED_2048" in reclaim_proc.stdout

    assert tenant_a_metrics["ooms"] == 0, f"Tenant A experienced OOMs: {tenant_a_metrics}"
    assert tenant_a_metrics["all_finite"] and tenant_a_metrics["loss_end"] < tenant_a_metrics["loss_start"]
    assert reclaimed_2048_ok, f"Failed to reclaim 2048 MiB in shared slice after 10 waves: {reclaim_proc.stderr}"

    print("STRESS_JSON:" + json.dumps({
        "ok": True,
        "tenant_a": tenant_a_metrics,
        "storm": {
            "waves": waves_completed,
            "sigkilled_workers": total_killed_workers,
            "noisy_oom_containments": total_oom_walls_hit,
            "post_storm_2048_mib_reclaimed": reclaimed_2048_ok,
        },
        "gap_probe_96_stale_vram_after_sigkill": {
            "bug_confirmed": probe96_bug_confirmed,
            "baseline_observer": q_base,
            "while_1024mib_victim_alive": q_alive,
            "after_sigkill_before_any_alloc": q_after_sigkill_before_alloc,
            "after_4mib_reap_trigger_alloc": q_after_reap,
            "stale_cuda_used_mib_delta": stale_delta_mib,
            "stale_nvml_used_mib_delta": nvml_stale_delta_mib,
        },
    }))
"""
    return _run_py("S3_4tenant_contention_10wave_sigkill_and_probe96", code, {"OVGPU_TEST_SHIM": shim}, timeout=300)


def run_s4_vmm_expandable_segments_and_compile(shim: str) -> dict[str, Any]:
    # Part 1: PyTorch PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True under 3072 MiB cap
    vmm_pytorch_code = r"""
import ctypes, gc, json, os, torch

free_init, tot_init = torch.cuda.mem_get_info(0)
assert tot_init == 3072 * 1024 * 1024, f"Expected 3072 MiB total, got {tot_init}"

# 1. Allocate 2048 MiB
t1 = torch.empty((512, 1024, 1024), dtype=torch.float32, device="cuda:0")
torch.cuda.synchronize()
free_after_2g, _ = torch.cuda.mem_get_info(0)
used_after_2g_mib = round((tot_init - free_after_2g) / 1048576, 2)

# 2. Verify cap holds when trying to allocate another 1536 MiB (2048 + 1536 = 3584 > 3072 MiB)
oom_caught = False
try:
    t_over = torch.empty((384, 1024, 1024), dtype=torch.float32, device="cuda:0")
except torch.OutOfMemoryError:
    oom_caught = True

# 3. Delete tensor and call empty_cache() (triggers cuMemUnmap + cuMemRelease in CUDA VMM!)
del t1
gc.collect()
torch.cuda.synchronize()
torch.cuda.empty_cache()
free_after_empty, _ = torch.cuda.mem_get_info(0)
used_after_empty_mib = round((tot_init - free_after_empty) / 1048576, 2)

# 4. Try to allocate a fresh 2048 MiB tensor in a DIFFERENT size/stream or direct cuMemAlloc_v2
# (Testing BOTH fresh PyTorch tensor AND raw cuMemAlloc_v2 so we know whether PyTorch reused cached segment vs truly returned bytes to libopenvgpu.so!)
fresh_pytorch_2g_ok = False
fresh_pytorch_err = None
try:
    t3 = torch.empty((512, 1024, 1024), dtype=torch.float32, device="cuda:0")
    torch.cuda.synchronize()
    fresh_pytorch_2g_ok = True
    del t3
    gc.collect()
    torch.cuda.empty_cache()
except torch.OutOfMemoryError as exc:
    fresh_pytorch_err = str(exc)[:200]

free_after_second_empty, _ = torch.cuda.mem_get_info(0)
used_after_second_empty_mib = round((tot_init - free_after_second_empty) / 1048576, 2)

# Also allocate 2048 MiB via direct cuMemAlloc_v2 AFTER empty_cache() to prove libopenvgpu.so's own counter decremented!
cuda = ctypes.CDLL("libcuda.so.1")
cuda.cuMemAlloc_v2.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t]
cuda.cuMemFree_v2.argtypes = [ctypes.c_ulonglong]
raw_dptr = ctypes.c_ulonglong(0)
raw_2g_rc = int(cuda.cuMemAlloc_v2(ctypes.byref(raw_dptr), ctypes.c_size_t(2048 * 1048576)))
if raw_2g_rc == 0:
    cuda.cuMemFree_v2(raw_dptr)

# 5. Direct CUDA VMM partial-unmap & multi-map accounting edge-case probe!
class CUmemLocation(ctypes.Structure):
    _fields_ = [("type", ctypes.c_int), ("id", ctypes.c_int)]
class CUmemAllocationProp(ctypes.Structure):
    _fields_ = [
        ("type", ctypes.c_int),
        ("requestedHandleTypes", ctypes.c_int),
        ("location", CUmemLocation),
        ("win32SecurityAttributes", ctypes.c_void_p),
        ("reserved", ctypes.c_ubyte * 64),
    ]
cuda.cuMemGetAllocationGranularity.argtypes = [ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(CUmemAllocationProp), ctypes.c_int]
cuda.cuMemCreate.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t, ctypes.POINTER(CUmemAllocationProp), ctypes.c_ulonglong]
cuda.cuMemRelease.argtypes = [ctypes.c_ulonglong]
cuda.cuMemAddressReserve.argtypes = [ctypes.POINTER(ctypes.c_ulonglong), ctypes.c_size_t, ctypes.c_size_t, ctypes.c_ulonglong, ctypes.c_ulonglong]
cuda.cuMemAddressFree.argtypes = [ctypes.c_ulonglong, ctypes.c_size_t]
cuda.cuMemMap.argtypes = [ctypes.c_ulonglong, ctypes.c_size_t, ctypes.c_size_t, ctypes.c_ulonglong, ctypes.c_ulonglong]
cuda.cuMemUnmap.argtypes = [ctypes.c_ulonglong, ctypes.c_size_t]

prop = CUmemAllocationProp()
prop.type = 1
prop.location = CUmemLocation(1, 0)
gran = ctypes.c_size_t(0)
cuda.cuMemGetAllocationGranularity(ctypes.byref(gran), ctypes.byref(prop), 1)
chunk = max(gran.value, 64 * 1048576)  # 64 MiB
half = chunk // 2

fb0, _ = torch.cuda.mem_get_info(0)
# Sub-probe: create 64 MiB handle, map at VA, release handle early, then unmap in TWO 32 MiB halves!
vh = ctypes.c_ulonglong(0)
va = ctypes.c_ulonglong(0)
partial_unmap_leak_mib = 0.0
if half >= gran.value and cuda.cuMemCreate(ctypes.byref(vh), chunk, ctypes.byref(prop), 0) == 0:
    if cuda.cuMemAddressReserve(ctypes.byref(va), chunk, gran.value, 0, 0) == 0:
        if cuda.cuMemMap(va.value, chunk, 0, vh.value, 0) == 0:
            cuda.cuMemRelease(vh.value)  # refs: 2 -> 1
            rc_u1 = cuda.cuMemUnmap(va.value, half)
            rc_u2 = cuda.cuMemUnmap(va.value + half, half)
        cuda.cuMemAddressFree(va.value, chunk)
    else:
        cuda.cuMemRelease(vh.value)
fb1, _ = torch.cuda.mem_get_info(0)
partial_unmap_leak_mib = round(((tot_init - fb1) - (tot_init - fb0)) / 1048576, 2)

# Sub-probe 2: What if one handle is mapped TWICE (aliased VA) and only one VA is unmapped?
fb2_before, _ = torch.cuda.mem_get_info(0)
vh2 = ctypes.c_ulonglong(0)
va2 = ctypes.c_ulonglong(0)
# Sub-probe 2b: What if cuMemCreate is called with prop.location.id under CUDA_VISIBLE_DEVICES or sub-offset cuMemUnmap(va + half, half) first, THEN cuMemUnmap(va, half)?
reverse_partial_unmap_leak_mib = 0.0
if half >= gran.value and cuda.cuMemCreate(ctypes.byref(vh2), chunk, ctypes.byref(prop), 0) == 0:
    if cuda.cuMemAddressReserve(ctypes.byref(va2), chunk, gran.value, 0, 0) == 0:
        if cuda.cuMemMap(va2.value, chunk, 0, vh2.value, 0) == 0:
            cuda.cuMemRelease(vh2.value)  # refs: 2 -> 1
            # Unmap upper half FIRST (key va2 + half is NOT in t_map!), THEN lower half!
            rc_hi = cuda.cuMemUnmap(va2.value + half, half)
            fb_mid, _ = torch.cuda.mem_get_info(0)
            premature_free_while_lower_still_mapped = (fb_mid - fb2_before)
            rc_lo = cuda.cuMemUnmap(va2.value, half)
        cuda.cuMemAddressFree(va2.value, chunk)
    else:
        cuda.cuMemRelease(vh2.value)
fb2_after, _ = torch.cuda.mem_get_info(0)
reverse_partial_unmap_leak_mib = round(((tot_init - fb2_after) - (tot_init - fb2_before)) / 1048576, 2)

print("STRESS_JSON:" + json.dumps({
    "ok": bool(oom_caught),
    "alloc_conf": os.environ.get("PYTORCH_CUDA_ALLOC_CONF"),
    "used_after_2048mib_alloc": used_after_2g_mib,
    "oom_caught_on_second_1536mib": oom_caught,
    "used_after_empty_cache_mib": used_after_empty_mib,
    "fresh_pytorch_2048mib_after_empty_cache_ok": fresh_pytorch_2g_ok,
    "fresh_pytorch_err": fresh_pytorch_err,
    "used_after_second_empty_cache_mib": used_after_second_empty_mib,
    "raw_cuMemAlloc_2048mib_after_vmm_release_rc": raw_2g_rc,
    "vmm_release_accounting_leak_in_pytorch_expandable": (not fresh_pytorch_2g_ok) or (raw_2g_rc != 0),
    "direct_vmm_partial_unmap_leak_mib": partial_unmap_leak_mib,
    "direct_vmm_reverse_partial_unmap_leak_mib": reverse_partial_unmap_leak_mib,
}))
"""
    r_vmm = _run_py("S4a_pytorch_expandable_segments_vmm_probe", vmm_pytorch_code, {
        "LD_PRELOAD": shim,
        "VGPU_MEM_LIMIT_MB": "3072",
        "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True",
    }, timeout=180)

    compile_code = r"""
import json, math, time, torch, torch.nn as nn

class TinyGPTBlock(nn.Module):
    def __init__(self, d=512):
        super().__init__()
        self.ln1 = nn.LayerNorm(d)
        self.attn = nn.MultiheadAttention(d, 8, batch_first=True)
        self.ln2 = nn.LayerNorm(d)
        self.ff = nn.Sequential(nn.Linear(d, d * 4), nn.GELU(), nn.Linear(d * 4, d))

    def forward(self, x):
        h = self.ln1(x)
        a, _ = self.attn(h, h, h, need_weights=False)
        x = x + a
        return x + self.ff(self.ln2(x))

torch.manual_seed(99)
model = TinyGPTBlock(512).cuda()
compiled = torch.compile(model)
opt = torch.optim.AdamW(model.parameters(), lr=1e-3)
x = torch.randn(16, 128, 512, device="cuda:0")
target = torch.randn(16, 128, 512, device="cuda:0")

t0 = time.monotonic()
losses = []
for _ in range(20):
    opt.zero_grad(set_to_none=True)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        out = compiled(x)
        loss = nn.functional.mse_loss(out, target)
    loss.backward()
    opt.step()
    losses.append(float(loss.item()))
torch.cuda.synchronize()
dt = time.monotonic() - t0
free_b, tot_b = torch.cuda.mem_get_info(0)

assert tot_b == 4096 * 1024 * 1024
assert all(math.isfinite(v) for v in losses) and losses[-1] < losses[0]
print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "steps": 20,
    "elapsed_s": round(dt, 3),
    "loss_start": round(losses[0], 4),
    "loss_end": round(losses[-1], 4),
    "peak_virtual_total_mib": tot_b >> 20,
}))
"""
    r_comp = _run_py("S4b_torch_compile_under_4096mib_slice", compile_code, {
        "LD_PRELOAD": shim,
        "VGPU_MEM_LIMIT_MB": "4096",
    }, timeout=240)

    passed = r_vmm["passed"] and r_comp["passed"]
    return {
        "test": "S4_vmm_expandable_segments_and_torch_compile",
        "passed": passed,
        "elapsed_ms": round(r_vmm["elapsed_ms"] + r_comp["elapsed_ms"], 2),
        "metrics": {
            "ok": passed,
            "vmm_expandable_segments": r_vmm["metrics"],
            "torch_compile": r_comp["metrics"],
        },
        "subresults": [r_vmm, r_comp],
    }


def run_s5_multigpu_probes_and_ddp(shim: str, gpu_count: int) -> dict[str, Any]:
    if gpu_count < 2:
        return {
            "test": "S5_multigpu_cross_device_async_nvml_and_ddp",
            "passed": True,
            "skipped": True,
            "elapsed_ms": 0.0,
            "metrics": {"ok": True, "skipped_reason": f"host has {gpu_count} GPU(s), need >= 2"},
        }

    # 5.1: Asymmetric caps (GPU 0 = 3072 MiB, GPU 1 = 6144 MiB) + 2-process NCCL DDP training
    ddp_code = r"""
import json, math, os, socket, subprocess, sys, torch

assert torch.cuda.device_count() >= 2
free0, tot0 = torch.cuda.mem_get_info(0)
free1, tot1 = torch.cuda.mem_get_info(1)
assert tot0 == 3072 * 1048576, f"GPU 0 expected 3072 MiB, got {tot0}"
assert tot1 == 6144 * 1048576, f"GPU 1 expected 6144 MiB, got {tot1}"

# GPU 0 MUST refuse 3584 MiB (3.5 GiB) and admit 2048 MiB
gpu0_refused_3584 = False
try:
    _ = torch.empty((896, 1024, 1024), dtype=torch.float32, device="cuda:0")
except torch.OutOfMemoryError:
    gpu0_refused_3584 = True
assert gpu0_refused_3584, "GPU 0 failed to enforce 3072 MiB cap!"

# GPU 1 MUST admit 4608 MiB (4.5 GiB) cleanly!
t_gpu1_4p5g = torch.empty((1152, 1024, 1024), dtype=torch.float32, device="cuda:1")
torch.cuda.synchronize(1)
gpu1_admitted_4608 = (t_gpu1_4p5g.numel() == 1152 * 1024 * 1024)
del t_gpu1_4p5g
torch.cuda.empty_cache()

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
port = str(sock.getsockname()[1])
sock.close()

worker = '''
import json, os, sys, torch, torch.nn as nn, torch.distributed as dist
from torch.nn.parallel import DistributedDataParallel as DDP

rank = int(sys.argv[1])
port = sys.argv[2]
os.environ["MASTER_ADDR"] = "127.0.0.1"
os.environ["MASTER_PORT"] = port
torch.cuda.set_device(rank)
dist.init_process_group("nccl", rank=rank, world_size=2)

_, tot = torch.cuda.mem_get_info(rank)
expected = (3072 if rank == 0 else 6144) * 1048576
assert tot == expected, f"rank {rank} virtual total {tot} != {expected}"

torch.manual_seed(123)
model = nn.Sequential(nn.Linear(512, 1024), nn.GELU(), nn.Linear(1024, 512), nn.GELU(), nn.Linear(512, 64)).cuda(rank)
ddp_model = DDP(model, device_ids=[rank])
opt = torch.optim.AdamW(ddp_model.parameters(), lr=2e-3)

torch.manual_seed(1000 + rank)
x = torch.randn(64, 512, device=f"cuda:{rank}")
y = torch.randint(0, 64, (64,), device=f"cuda:{rank}")

losses = []
for _ in range(20):
    opt.zero_grad(set_to_none=True)
    loss = nn.functional.cross_entropy(ddp_model(x), y)
    loss.backward()
    opt.step()
    losses.append(float(loss.item()))

check = torch.full((256, 256), float(rank + 1), device=f"cuda:{rank}")
dist.all_reduce(check, op=dist.ReduceOp.SUM)
torch.cuda.synchronize(rank)
assert float(check[0, 0].item()) == 3.0
w_norm = float(next(model.parameters()).detach().norm().item())
dist.destroy_process_group()
print(f"RANK_JSON_{rank}:" + json.dumps({"loss_start": round(losses[0], 4), "loss_end": round(losses[-1], 4), "w_norm": round(w_norm, 6)}))
'''

p0 = subprocess.Popen([sys.executable, "-c", worker, "0", port], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
p1 = subprocess.Popen([sys.executable, "-c", worker, "1", port], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
o0, e0 = p0.communicate(timeout=120)
o1, e1 = p1.communicate(timeout=120)
assert p0.returncode == 0 and p1.returncode == 0, f"DDP failed: r0={p0.returncode} {e0} | r1={p1.returncode} {e1}"

r0_data = next(json.loads(l.split(":", 1)[1]) for l in o0.splitlines() if l.startswith("RANK_JSON_0:"))
r1_data = next(json.loads(l.split(":", 1)[1]) for l in o1.splitlines() if l.startswith("RANK_JSON_1:"))
assert abs(r0_data["w_norm"] - r1_data["w_norm"]) < 1e-4, f"DDP weight desync: {r0_data} vs {r1_data}"

print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "gpu0_cap_mib": 3072,
    "gpu1_cap_mib": 6144,
    "gpu0_refused_3584mib": gpu0_refused_3584,
    "gpu1_admitted_4608mib": gpu1_admitted_4608,
    "ddp_rank0": r0_data,
    "ddp_rank1": r1_data,
    "ddp_weights_synced": True,
}))
"""
    r_ddp = _run_py("S5a_2gpu_asymmetric_caps_and_nccl_ddp", ddp_code, {
        "LD_PRELOAD": shim,
        "CUDA_DEVICE_MEMORY_LIMIT_0": "3072m",
        "CUDA_DEVICE_MEMORY_LIMIT_1": "6144m",
    }, timeout=180)

    # 5.2: Gap Probe #94 (Cross-Device cuMemAllocAsync & cuMemAllocFromPoolAsync)
    probe94_code = COMMON_CTYPES_HELPERS + r"""
import json, subprocess, threading

# Init primary contexts on BOTH GPU 0 (cap 2048 MiB) and GPU 1 (cap 6144 MiB)
_a0 = torch.empty(1, device="cuda:0")
_a1 = torch.empty(1, device="cuda:1")
torch.cuda.synchronize()

cuda = load_cuda_driver()
cuda.cuDeviceGetDefaultMemPool.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_int]
cuda.cuDeviceGetDefaultMemPool.restype = ctypes.c_int

torch.cuda.set_device(0)
_ = torch.empty(1, device="cuda:0")
stream0 = ctypes.c_void_p()
assert cuda.cuStreamCreate(ctypes.byref(stream0), 0) == 0
pool0 = ctypes.c_void_p()
assert cuda.cuDeviceGetDefaultMemPool(ctypes.byref(pool0), 0) == 0

torch.cuda.set_device(1)
_ = torch.empty(1, device="cuda:1")
stream1 = ctypes.c_void_p()
assert cuda.cuStreamCreate(ctypes.byref(stream1), 0) == 0
pool1 = ctypes.c_void_p()
assert cuda.cuDeviceGetDefaultMemPool(ctypes.byref(pool1), 1) == 0

def query_phys_used():
    s = subprocess.run(
        ["nvidia-smi", "--query-gpu=index,memory.used", "--format=csv,noheader,nounits"],
        capture_output=True, text=True, check=True,
    )
    out = {}
    for ln in s.stdout.strip().splitlines():
        i_s, m_s = [x.strip() for x in ln.split(",")]
        out[int(i_s)] = int(float(m_s))
    return out

# Case 94A: Active context = GPU 0 (cap 2048 MiB), call cuMemAllocAsync(3072 MiB, stream1 [GPU 1, cap 6144 MiB])
torch.cuda.set_device(0)
_ = torch.empty(1, device="cuda:0")
dptr_94a = ctypes.c_ulonglong(0)
rc_94a_gpu0ctx_to_gpu1stream = int(cuda.cuMemAllocAsync(ctypes.byref(dptr_94a), ctypes.c_size_t(3072 * 1048576), stream1))
if rc_94a_gpu0ctx_to_gpu1stream == 0:
    cuda.cuMemFreeAsync(dptr_94a, stream1)
    cuda.cuStreamSynchronize(stream1)

# Case 94B: Fresh thread with NO bound CUDA context (cur_dev() falls back to 0!), call cuMemAllocAsync(3072 MiB, stream1)
fresh_thread_res = {}
def unbound_thread_fn():
    cuda.cuCtxSetCurrent(ctypes.c_void_p(0))
    ctx_now = ctypes.c_void_p()
    cuda.cuCtxGetCurrent(ctypes.byref(ctx_now))
    dp = ctypes.c_ulonglong(0)
    rc = int(cuda.cuMemAllocAsync(ctypes.byref(dp), ctypes.c_size_t(3072 * 1048576), stream1))
    fresh_thread_res["had_bound_ctx"] = bool(ctx_now.value)
    fresh_thread_res["rc"] = rc
    if rc == 0:
        cuda.cuMemFreeAsync(dp, stream1)
        cuda.cuStreamSynchronize(stream1)

th = threading.Thread(target=unbound_thread_fn)
th.start()
th.join(timeout=30)

# Case 94C (CRITICAL SECURITY / CAP BYPASS PROBE):
# Active context = GPU 1 (cap 6144 MiB), call cuMemAllocFromPoolAsync(3072 MiB, pool0 [GPU 0!], stream0 [GPU 0!])
# GPU 0 hard cap is 2048 MiB! Does openvgpu.c charge GPU 1 (cur_dev()==1) and allow 3072 MiB onto physical GPU 0?!
torch.cuda.set_device(1)
_ = torch.empty(1, device="cuda:1")
free0_before, tot0_before = torch.cuda.mem_get_info(0)
free1_before, tot1_before = torch.cuda.mem_get_info(1)
phys_before = query_phys_used()

dptr_94c = ctypes.c_ulonglong(0)
rc_94c_gpu1ctx_to_gpu0pool = int(
    cuda.cuMemAllocFromPoolAsync(ctypes.byref(dptr_94c), ctypes.c_size_t(3072 * 1048576), pool0, stream0)
)
cuda.cuStreamSynchronize(stream0)

free0_during, _ = torch.cuda.mem_get_info(0)
free1_during, _ = torch.cuda.mem_get_info(1)
phys_used_mib = query_phys_used()

if rc_94c_gpu1ctx_to_gpu0pool == 0:
    cuda.cuMemFreeAsync(dptr_94c, stream0)
    cuda.cuStreamSynchronize(stream0)

cuda.cuStreamDestroy_v2(stream0)
cuda.cuStreamDestroy_v2(stream1)

gpu0_shim_charged_mib = round((free0_before - free0_during) / 1048576, 2)
gpu1_shim_charged_mib = round((free1_before - free1_during) / 1048576, 2)

bug_94_confirmed = (
    rc_94a_gpu0ctx_to_gpu1stream == 2
    or fresh_thread_res.get("rc") == 2
    or rc_94c_gpu1ctx_to_gpu0pool == 0
)

print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "bug_confirmed": bug_94_confirmed,
    "case_94a_gpu0ctx_alloc_3072m_on_gpu1_stream_rc": rc_94a_gpu0ctx_to_gpu1stream,
    "case_94b_unbound_thread_alloc_3072m_on_gpu1_stream": fresh_thread_res,
    "case_94c_cap_bypass_gpu1ctx_alloc_3072m_on_gpu0_pool": {
        "gpu0_cap_mib": 2048,
        "requested_on_gpu0_mib": 3072,
        "rc": rc_94c_gpu1ctx_to_gpu0pool,
        "cap_bypassed_on_gpu0": (rc_94c_gpu1ctx_to_gpu0pool == 0),
        "shim_charged_gpu0_mib": gpu0_shim_charged_mib,
        "shim_charged_gpu1_mib": gpu1_shim_charged_mib,
        "physical_nvidia_smi_used_mib_before": phys_before,
        "physical_nvidia_smi_used_mib_during_alloc": phys_used_mib,
        "physical_gpu0_delta_mib": phys_used_mib.get(0, 0) - phys_before.get(0, 0),
    },
}))
"""
    r_p94 = _run_py("S5b_gap_probe_94_cross_device_stream_pool_async", probe94_code, {
        "LD_PRELOAD": shim,
        "CUDA_DEVICE_MEMORY_LIMIT_0": "2048m",
        "CUDA_DEVICE_MEMORY_LIMIT_1": "6144m",
    }, timeout=120)

    # 5.3: Gap Probe #84 (NVML ordinal vs CUDA ordinal under CUDA_VISIBLE_DEVICES=1)
    probe84a_code = r"""
import ctypes, json, torch

# CUDA_VISIBLE_DEVICES=1 and VGPU_MEM_LIMIT_MB=3072 (exact env produced by `open-vgpu slice run --gpu 1 --mem 3072m`!)
assert torch.cuda.device_count() == 1
t = torch.empty((512, 1024, 1024), dtype=torch.float32, device="cuda:0")  # 2048 MiB on physical GPU 1!
torch.cuda.synchronize()
cuda_free, cuda_tot = torch.cuda.mem_get_info(0)
raw_u0 = str(torch.cuda.get_device_properties(0).uuid)
cuda_uuid = raw_u0 if raw_u0.startswith("GPU-") else ("GPU-" + raw_u0)

nvml = ctypes.CDLL("libnvidia-ml.so.1")
class NvmlMem(ctypes.Structure):
    _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]
nvml.nvmlInit_v2()

nvml_by_idx = {}
for idx in (0, 1):
    dh = ctypes.c_void_p()
    assert nvml.nvmlDeviceGetHandleByIndex_v2(ctypes.c_uint(idx), ctypes.byref(dh)) == 0
    m = NvmlMem()
    assert nvml.nvmlDeviceGetMemoryInfo(dh, ctypes.byref(m)) == 0
    ubuf = ctypes.create_string_buffer(96)
    nvml.nvmlDeviceGetUUID(dh, ubuf, ctypes.c_uint(96))
    nvml_by_idx[idx] = {
        "uuid": ubuf.value.decode(),
        "total_mib": round(m.total / 1048576, 2),
        "free_mib": round(m.free / 1048576, 2),
        "used_mib": round(m.used / 1048576, 2),
    }

# Physical GPU 1 is the device we actually allocated 2048 MiB on!
# Check if NVML index 0 falsely received the 2048 MiB used charge while NVML index 1 shows <200 MiB used (or wrong free)!
ordinal_mismatch = (nvml_by_idx[0]["used_mib"] >= 2000.0 and nvml_by_idx[1]["free_mib"] >= 2500.0)
print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "visible_cuda0_uuid": cuda_uuid,
    "cuda0_mem_get_info_used_mib": round((cuda_tot - cuda_free) / 1048576, 2),
    "nvml_index_0_idle_gpu": nvml_by_idx[0],
    "nvml_index_1_target_gpu": nvml_by_idx[1],
    "ordinal_divergence_confirmed": ordinal_mismatch,
}))
"""
    r_p84a = _run_py("S5c_gap_probe_84a_nvml_ordinal_under_cvd1_global_cap", probe84a_code, {
        "LD_PRELOAD": shim,
        "CUDA_VISIBLE_DEVICES": "1",
        "VGPU_MEM_LIMIT_MB": "3072",
    }, timeout=90)

    probe84b_code = r"""
import ctypes, json, torch

# CUDA_VISIBLE_DEVICES=1 and CUDA_DEVICE_MEMORY_LIMIT_0=3072m (per-visible-device HAMi convention)
free0, tot0 = torch.cuda.mem_get_info(0)
raw_u1 = str(torch.cuda.get_device_properties(0).uuid)
cuda_uuid = (raw_u1 if raw_u1.startswith("GPU-") else ("GPU-" + raw_u1)).encode()

nvml = ctypes.CDLL("libnvidia-ml.so.1")
nvml.nvmlDeviceGetHandleByUUID.argtypes = [ctypes.c_char_p, ctypes.POINTER(ctypes.c_void_p)]
nvml.nvmlDeviceGetHandleByUUID.restype = ctypes.c_int
class NvmlMem(ctypes.Structure):
    _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]
nvml.nvmlInit_v2()
dh = ctypes.c_void_p()
assert nvml.nvmlDeviceGetHandleByUUID(ctypes.c_char_p(cuda_uuid), ctypes.byref(dh)) == 0
m = NvmlMem()
assert nvml.nvmlDeviceGetMemoryInfo(dh, ctypes.byref(m)) == 0

cuda_tot_mib = round(tot0 / 1048576, 2)
nvml_tot_mib = round(m.total / 1048576, 2)
unclamped_nvml_leak = nvml_tot_mib > 4096.0

print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "cuda0_virtual_total_mib": cuda_tot_mib,
    "nvml_uuid_matched_total_mib": nvml_tot_mib,
    "nvml_unclamped_physical_vram_leaked": unclamped_nvml_leak,
}))
"""
    r_p84b = _run_py("S5d_gap_probe_84b_nvml_uuid_under_cvd1_indexed_cap", probe84b_code, {
        "LD_PRELOAD": shim,
        "CUDA_VISIBLE_DEVICES": "1",
        "CUDA_DEVICE_MEMORY_LIMIT_0": "3072m",
    }, timeout=90)

    passed = r_ddp["passed"] and r_p94["passed"] and r_p84a["passed"] and r_p84b["passed"]
    return {
        "test": "S5_multigpu_cross_device_async_nvml_and_ddp",
        "passed": passed,
        "elapsed_ms": round(r_ddp["elapsed_ms"] + r_p94["elapsed_ms"] + r_p84a["elapsed_ms"] + r_p84b["elapsed_ms"], 2),
        "metrics": {
            "ok": passed,
            "ddp_and_asymmetric_caps": r_ddp["metrics"],
            "gap_probe_94_cross_device_async": r_p94["metrics"],
            "gap_probe_84a_nvml_ordinal_cvd1_global": r_p84a["metrics"],
            "gap_probe_84b_nvml_ordinal_cvd1_indexed": r_p84b["metrics"],
        },
        "subresults": [r_ddp, r_p94, r_p84a, r_p84b],
    }


def run_s6_cli_lifecycle_and_sigterm_probe89(shim: str, repo_root: Path) -> dict[str, Any]:
    py_path = str(repo_root / "src")
    code = f"""
import json, os, signal, subprocess, sys, tempfile, time
from pathlib import Path

SHIM = {shim!r}
PY_PATH = {py_path!r}
env = {{**os.environ, "PYTHONPATH": PY_PATH, "OPEN_VGPU_NO_TELEMETRY": "1"}}

with tempfile.TemporaryDirectory() as td:
    state_dir = os.path.join(td, "state")
    os.makedirs(state_dir, mode=0o700)

    # 1. open-vgpu security-audit --json --shim-path <shim> + --manifest <pod.yaml>
    manifest_path = os.path.join(td, "pod.yaml")
    Path(manifest_path).write_text(
        "apiVersion: v1\\nkind: Pod\\nmetadata:\\n  name: demo-vgpu-pod\\nspec:\\n"
        "  automountServiceAccountToken: false\\n"
        "  containers:\\n  - name: worker\\n    image: pytorch/pytorch:2.4.0-cuda12.4-cudnn9-runtime\\n"
        "    securityContext:\\n      allowPrivilegeEscalation: false\\n      capabilities:\\n        drop: [ALL]\\n"
        "    resources:\\n      limits:\\n        open-vgpu.io/vgpu: '1'\\n",
        encoding="utf-8",
    )
    aud = subprocess.run(
        [sys.executable, "-m", "open_vgpu.cli", "--state-dir", state_dir,
         "security-audit", "--json", "--shim-path", SHIM, "--manifest", manifest_path],
        env=env, capture_output=True, text=True, timeout=30,
    )
    audit_report = json.loads(aud.stdout)

    # 2. Normal `open-vgpu slice run` lifecycle
    norm = subprocess.run(
        [sys.executable, "-m", "open_vgpu.cli", "--state-dir", state_dir,
         "slice", "run", "--gpu", "0", "--mem", "2048m", "--",
         sys.executable, "-c",
         "import torch; f, t = torch.cuda.mem_get_info(0); assert t == 2048 * 1048576; print('SLICE_RUN_OK')"],
        env=env, capture_output=True, text=True, timeout=60,
    )
    assert norm.returncode == 0 and "SLICE_RUN_OK" in norm.stdout, norm.stdout + norm.stderr

    ls_after_norm = subprocess.run(
        [sys.executable, "-m", "open_vgpu.cli", "--state-dir", state_dir, "slice", "list", "--active"],
        env=env, capture_output=True, text=True, check=True,
    )
    active_after_normal = len(json.loads(ls_after_norm.stdout)["slices"])
    assert active_after_normal == 0, f"Expected 0 active slices after normal exit, got {{active_after_normal}}"

    # 3. Gap Probe #89: Send SIGTERM to `open-vgpu slice run` while child holds GPU memory!
    child_pid = None
    p_slice = subprocess.Popen(
        [sys.executable, "-m", "open_vgpu.cli", "--state-dir", state_dir,
         "slice", "run", "--gpu", "0", "--mem", "2048m", "--",
         sys.executable, "-c",
         "import os, time, torch; x = torch.empty((128, 1024, 1024), dtype=torch.float32, device='cuda:0'); torch.cuda.synchronize(); print('CHILD_PID=' + str(os.getpid()), flush=True); time.sleep(120)"],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        line = p_slice.stdout.readline().strip()
        assert line.startswith("CHILD_PID="), f"Unexpected child output: {{line}}"
        child_pid = int(line.split("=", 1)[1])

        # Deliver SIGTERM directly to `open-vgpu slice run` CLI process
        p_slice.send_signal(signal.SIGTERM)
        cli_rc = p_slice.wait(timeout=15)
        time.sleep(0.25)

        # Check 89A: Did child GPU process survive orphaned?
        child_orphaned_alive = False
        try:
            os.kill(child_pid, 0)
            child_orphaned_alive = True
        except ProcessLookupError:
            child_orphaned_alive = False

        # Check 89B: Did ledger.json leak an active/reserved 2048 MiB slice?
        ls_after_sigterm = subprocess.run(
            [sys.executable, "-m", "open_vgpu.cli", "--state-dir", state_dir, "slice", "list", "--active"],
            env=env, capture_output=True, text=True, check=True,
        )
        leaked_slices = json.loads(ls_after_sigterm.stdout)["slices"]
        ledger_reservation_leaked = len(leaked_slices) > 0
    finally:
        if child_pid is not None:
            try:
                os.kill(child_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if p_slice.poll() is None:
            p_slice.kill()

    print("STRESS_JSON:" + json.dumps({{
        "ok": True,
        "security_audit_ok": bool(audit_report.get("ok")),
        "security_audit_summary": audit_report.get("summary"),
        "normal_slice_run_cleaned_up": (active_after_normal == 0),
        "gap_probe_89_sigterm_slice_run": {{
            "bug_confirmed": bool(child_orphaned_alive or ledger_reservation_leaked),
            "cli_exit_code_on_sigterm": cli_rc,
            "child_gpu_process_orphaned_alive": child_orphaned_alive,
            "ledger_slice_reservation_leaked": ledger_reservation_leaked,
            "leaked_active_slices_count": len(leaked_slices),
            "leaked_mem_mb": sum(int(s.get("mem_limit_mb", 0)) for s in leaked_slices),
        }},
    }}))
"""
    return _run_py("S6_cli_lifecycle_security_audit_and_sigterm_probe89", code, {}, timeout=120)


def run_s7_micro_overhead_benchmark(shim: str) -> dict[str, Any]:
    bench_worker = COMMON_CTYPES_HELPERS + r"""
import json, statistics, time

_anchor = torch.empty(16, device="cuda:0", dtype=torch.float32)
torch.cuda.synchronize()
cuda = load_cuda_driver()
cudart, cudart_path = load_cudart()

st = ctypes.c_void_p()
assert cudart.cudaStreamCreate(ctypes.byref(st)) == 0

# 1. 10,000 tiny CUDA kernel launches (PyTorch in-place scalar add_ on 16-float tensor)
for _ in range(500):
    _anchor.add_(1.0)
torch.cuda.synchronize()

# 1a. Batched async kernel dispatch rate (10,000 launches back-to-back + final sync)
t0 = time.perf_counter()
for _ in range(10000):
    _anchor.add_(1.0)
torch.cuda.synchronize()
batch_10k_total_s = time.perf_counter() - t0
async_dispatch_mean_us = round((batch_10k_total_s / 10000.0) * 1e6, 3)

# 1b. Per-launch synchronized kernel latency distribution across 10,000 launches
kernel_lat_us = []
for _ in range(10000):
    t1 = time.perf_counter()
    _anchor.add_(1.0)
    torch.cuda.synchronize()
    kernel_lat_us.append((time.perf_counter() - t1) * 1e6)
kernel_lat_us.sort()

# 2a. 2,000 synchronous cudaMalloc + cudaFree pairs (1 MiB each via libcudart)
for _ in range(50):
    p = ctypes.c_void_p()
    assert cudart.cudaMalloc(ctypes.byref(p), ctypes.c_size_t(1048576)) == 0
    assert cudart.cudaFree(p) == 0

malloc_sync_us = []
for _ in range(2000):
    p = ctypes.c_void_p()
    t1 = time.perf_counter()
    rc1 = cudart.cudaMalloc(ctypes.byref(p), ctypes.c_size_t(1048576))
    rc2 = cudart.cudaFree(p)
    malloc_sync_us.append((time.perf_counter() - t1) * 1e6)
    assert rc1 == 0 and rc2 == 0
malloc_sync_us.sort()

# 2b. 2,000 stream-ordered cudaMallocAsync + cudaFreeAsync pairs (1 MiB each via libcudart)
for _ in range(100):
    p = ctypes.c_void_p()
    assert cudart.cudaMallocAsync(ctypes.byref(p), ctypes.c_size_t(1048576), st) == 0
    assert cudart.cudaFreeAsync(p, st) == 0
cudart.cudaStreamSynchronize(st)

malloc_async_us = []
for _ in range(2000):
    p = ctypes.c_void_p()
    t1 = time.perf_counter()
    rc1 = cudart.cudaMallocAsync(ctypes.byref(p), ctypes.c_size_t(1048576), st)
    rc2 = cudart.cudaFreeAsync(p, st)
    malloc_async_us.append((time.perf_counter() - t1) * 1e6)
    assert rc1 == 0 and rc2 == 0
cudart.cudaStreamSynchronize(st)
cudart.cudaStreamDestroy(st)
malloc_async_us.sort()

def summarize(arr):
    n = len(arr)
    return {
        "count": n,
        "mean_us": round(sum(arr) / n, 3),
        "median_p50_us": round(arr[n // 2], 3),
        "p95_us": round(arr[int(n * 0.95)], 3),
        "p99_us": round(arr[int(n * 0.99)], 3),
    }

print("STRESS_JSON:" + json.dumps({
    "ok": True,
    "kernel_10k_async_dispatch_mean_us": async_dispatch_mean_us,
    "kernel_10k_sync_latency": summarize(kernel_lat_us),
    "cudaMalloc_cudaFree_2000_pairs": summarize(malloc_sync_us),
    "cudaMallocAsync_cudaFreeAsync_2000_pairs": summarize(malloc_async_us),
}))
"""
    clean_env = {k: v for k, v in os.environ.items() if k not in {"LD_PRELOAD", "VGPU_MEM_LIMIT_MB", "VGPU_MEM_LIMIT", "VGPU_SHARED"}}
    t0 = time.monotonic()
    p_native = subprocess.run([sys.executable, "-c", textwrap.dedent(bench_worker)], env=clean_env, capture_output=True, text=True, timeout=180)
    shim_env = {**clean_env, "LD_PRELOAD": shim, "VGPU_MEM_LIMIT_MB": "8192"}
    p_shim = subprocess.run([sys.executable, "-c", textwrap.dedent(bench_worker)], env=shim_env, capture_output=True, text=True, timeout=180)
    elapsed_ms = round((time.monotonic() - t0) * 1000.0, 2)

    def extract(proc: subprocess.CompletedProcess[str]) -> dict[str, Any]:
        for ln in proc.stdout.splitlines():
            if ln.startswith("STRESS_JSON:"):
                return json.loads(ln[len("STRESS_JSON:"):])
        return {}

    m_nat = extract(p_native)
    m_shm = extract(p_shim)
    ok = p_native.returncode == 0 and p_shim.returncode == 0 and bool(m_nat.get("ok")) and bool(m_shm.get("ok"))
    if not ok:
        return {
            "test": "S7_10000_kernel_and_2000_allocator_micro_overhead",
            "passed": False,
            "elapsed_ms": elapsed_ms,
            "native_stderr": p_native.stderr[-1500:],
            "shim_stderr": p_shim.stderr[-1500:],
            "metrics": {},
        }

    deltas = {
        "kernel_async_dispatch_delta_us": round(m_shm["kernel_10k_async_dispatch_mean_us"] - m_nat["kernel_10k_async_dispatch_mean_us"], 3),
        "kernel_sync_p50_delta_us": round(m_shm["kernel_10k_sync_latency"]["median_p50_us"] - m_nat["kernel_10k_sync_latency"]["median_p50_us"], 3),
        "kernel_sync_p99_delta_us": round(m_shm["kernel_10k_sync_latency"]["p99_us"] - m_nat["kernel_10k_sync_latency"]["p99_us"], 3),
        "cudaMalloc_sync_p50_delta_us": round(m_shm["cudaMalloc_cudaFree_2000_pairs"]["median_p50_us"] - m_nat["cudaMalloc_cudaFree_2000_pairs"]["median_p50_us"], 3),
        "cudaMalloc_sync_p99_delta_us": round(m_shm["cudaMalloc_cudaFree_2000_pairs"]["p99_us"] - m_nat["cudaMalloc_cudaFree_2000_pairs"]["p99_us"], 3),
        "cudaMallocAsync_p50_delta_us": round(m_shm["cudaMallocAsync_cudaFreeAsync_2000_pairs"]["median_p50_us"] - m_nat["cudaMallocAsync_cudaFreeAsync_2000_pairs"]["median_p50_us"], 3),
        "cudaMallocAsync_p99_delta_us": round(m_shm["cudaMallocAsync_cudaFreeAsync_2000_pairs"]["p99_us"] - m_nat["cudaMallocAsync_cudaFreeAsync_2000_pairs"]["p99_us"], 3),
    }
    return {
        "test": "S7_10000_kernel_and_2000_allocator_micro_overhead",
        "passed": True,
        "elapsed_ms": elapsed_ms,
        "metrics": {
            "ok": True,
            "native_cuda": m_nat,
            "libopenvgpu_shim": m_shm,
            "overhead_delta": deltas,
        },
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Run open-vgpu high-stress torture & gap-probe suite")
    ap.add_argument("--shim", required=True, help="Path to compiled libopenvgpu.so")
    ap.add_argument("--repo", required=True, help="Path to open-vgpu root directory")
    ap.add_argument("--out", default=None, help="Output JSON receipt path")
    args = ap.parse_args()

    shim = str(Path(args.shim).resolve())
    repo = Path(args.repo).resolve()
    gpus = _gpu_metadata()
    if not gpus:
        raise RuntimeError("No NVIDIA GPUs detected via nvidia-smi")

    t_start = time.monotonic()
    suite = [
        run_s1_32thread_race_hammer(shim),
        run_s2_adversarial_overflow_fuzzing(shim),
        run_s3_4tenant_storm_and_probe96(shim),
        run_s4_vmm_expandable_segments_and_compile(shim),
        run_s5_multigpu_probes_and_ddp(shim, len(gpus)),
        run_s6_cli_lifecycle_and_sigterm_probe89(shim, repo),
        run_s7_micro_overhead_benchmark(shim),
    ]
    total_elapsed_s = round(time.monotonic() - t_start, 3)

    # Summarize confirmed live-silicon gaps
    confirmed_gaps: list[dict[str, Any]] = []
    s3m = suite[2].get("metrics", {}).get("gap_probe_96_stale_vram_after_sigkill", {})
    if s3m.get("bug_confirmed"):
        confirmed_gaps.append({
            "id": "#96",
            "title": "Stale VGPU_SHARED VRAM reported by cuMemGetInfo & NVML after SIGKILL before next allocation",
            "evidence": s3m,
        })

    s4m = suite[3].get("metrics", {}).get("vmm_expandable_segments", {})
    if s4m.get("vmm_release_accounting_leak_in_pytorch_expandable"):
        confirmed_gaps.append({
            "id": "VMM-PyTorch-Release",
            "title": "CUDA VMM cuMemRelease/cuMemUnmap accounting leak under PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True",
            "evidence": s4m,
        })
    if s4m.get("direct_vmm_partial_unmap_leak_mib", 0) != 0 or s4m.get("direct_vmm_reverse_partial_unmap_leak_mib", 0) != 0:
        confirmed_gaps.append({
            "id": "VMM-Partial-Unmap",
            "title": "CUDA VMM partial-range cuMemUnmap accounting drift in t_map lookup loop",
            "evidence": {
                "direct_vmm_partial_unmap_leak_mib": s4m.get("direct_vmm_partial_unmap_leak_mib"),
                "direct_vmm_reverse_partial_unmap_leak_mib": s4m.get("direct_vmm_reverse_partial_unmap_leak_mib"),
            },
        })

    s5m = suite[4].get("metrics", {})
    if s5m.get("gap_probe_94_cross_device_async", {}).get("bug_confirmed"):
        confirmed_gaps.append({
            "id": "#94",
            "title": "Cross-GPU cuMemAllocAsync / cuMemAllocFromPoolAsync charges cur_dev() instead of stream/pool target GPU (causes false OOM & hard cap bypass)",
            "evidence": s5m["gap_probe_94_cross_device_async"],
        })
    if (
        s5m.get("gap_probe_84a_nvml_ordinal_cvd1_global", {}).get("ordinal_divergence_confirmed")
        or s5m.get("gap_probe_84b_nvml_ordinal_cvd1_indexed", {}).get("nvml_unclamped_physical_vram_leaked")
    ):
        confirmed_gaps.append({
            "id": "#84",
            "title": "NVML physical index vs CUDA visible device ordinal divergence under CUDA_VISIBLE_DEVICES",
            "evidence": {
                "84a_cvd1_global_cap": s5m.get("gap_probe_84a_nvml_ordinal_cvd1_global"),
                "84b_cvd1_indexed_cap": s5m.get("gap_probe_84b_nvml_ordinal_cvd1_indexed"),
            },
        })

    s6m = suite[5].get("metrics", {}).get("gap_probe_89_sigterm_slice_run", {})
    if s6m.get("bug_confirmed"):
        confirmed_gaps.append({
            "id": "#89",
            "title": "open-vgpu slice run leaves orphaned GPU child process and leaked reserved slice in ledger.json on SIGTERM",
            "evidence": s6m,
        })

    all_passed = all(r["passed"] for r in suite)
    receipt = {
        "timestamp_unix": round(time.time(), 3),
        "host": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
            "python": platform.python_version(),
        },
        "shim": shim,
        "gpus": gpus,
        "total_elapsed_s": total_elapsed_s,
        "all_passed": all_passed,
        "passed_count": sum(1 for r in suite if r["passed"]),
        "total_count": len(suite),
        "confirmed_gaps_count": len(confirmed_gaps),
        "confirmed_gaps": confirmed_gaps,
        "suite": suite,
    }
    out_text = json.dumps(receipt, indent=2, sort_keys=True)
    print(out_text)
    if args.out:
        out_p = Path(args.out)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(out_text + "\n", encoding="utf-8")
    return 0 if all_passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
