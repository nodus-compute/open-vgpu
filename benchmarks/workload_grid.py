#!/usr/bin/env python3
"""Realistic Multi-Workload GPU Verification Grid for open-vgpu / Nodus Fabric.

Runs a 7-workload matrix against `libopenvgpu.so` (or any `--shim`, e.g. `libnvgpu.so`)
on any NVIDIA GPU architecture (Turing, Ampere, Ada, Hopper, Blackwell) and writes a
machine-verifiable JSON receipt:

  W1. Causal Transformer Fine-Tuning (MultiheadAttention + FFN + AdamW + loss convergence)
  W2. cuDNN 2D Vision Pipeline (Conv2d + BatchNorm2d + ReLU + backward)
  W3. Scaled Dot-Product Attention & Autoregressive KV-Cache Growth -> Hard Cap OOM & Recovery
  W4. CUDA Graph Capture & 1,000-Step High-Rate Replay (`torch.cuda.CUDAGraph`)
  W5. Multi-Process Shared Slice (`VGPU_SHARED`) + Sudden `SIGKILL` Dead-Slot Reclamation
  W6. HAMi-Core Drop-In Compatibility (`CUDA_DEVICE_MEMORY_LIMIT` & `_0`, virtualized `mem_get_info`)
  W7. Clean-Room Operator CLI Surface (`quickstart` -> `slice create/list/run/stop` -> `share on/status/off`)

Usage:
    PYTHONPATH=src python3 benchmarks/workload_grid.py --out /tmp/workload_grid_receipt.json
"""
from __future__ import annotations

import argparse
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]


def _gpu_metadata() -> dict[str, Any]:
    if not shutil.which("nvidia-smi"):
        return {"available": False}
    p = subprocess.run(
        [
            "nvidia-smi",
            "--query-gpu=index,name,driver_version,memory.total,compute_cap",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
    )
    if p.returncode != 0 or not p.stdout.strip():
        return {"available": False}
    gpus = []
    for line in p.stdout.strip().splitlines():
        parts = [x.strip() for x in line.split(",")]
        if len(parts) >= 5:
            gpus.append({
                "index": int(parts[0]),
                "name": parts[1],
                "driver_version": parts[2],
                "memory_total_mb": int(float(parts[3])),
                "compute_cap": parts[4],
            })
    return {"available": bool(gpus), "gpus": gpus}


def _ensure_shim(explicit_shim: str | None) -> Path:
    if explicit_shim:
        p = Path(explicit_shim).resolve()
        if not p.is_file():
            raise FileNotFoundError(f"Shim not found: {p}")
        return p
    default_installed = Path("/opt/open-vgpu/lib/libopenvgpu.so")
    if default_installed.is_file():
        return default_installed
    build_dir = ROOT / "shim" / "build"
    so = build_dir / "libopenvgpu.so"
    if not so.is_file():
        subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(build_dir)], check=True)
    return so


def _run_case(name: str, code: str, env_overrides: dict[str, str], timeout: int = 180) -> dict[str, Any]:
    t0 = time.monotonic()
    env = {**os.environ, **env_overrides}
    proc = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=timeout)
    elapsed_ms = round((time.monotonic() - t0) * 1000.0, 2)
    metrics: dict[str, Any] = {}
    for line in proc.stdout.splitlines():
        if line.startswith("GRID_JSON:"):
            metrics = json.loads(line[len("GRID_JSON:"):])
    ok = proc.returncode == 0 and bool(metrics.get("ok"))
    res: dict[str, Any] = {
        "workload": name,
        "passed": ok,
        "elapsed_ms": elapsed_ms,
        "metrics": metrics,
    }
    if not ok:
        res["returncode"] = proc.returncode
        res["stdout"] = proc.stdout[-1500:]
        res["stderr"] = proc.stderr[-1500:]
    return res


def run_grid(shim_path: Path, cap_mb: int = 4096) -> dict[str, Any]:
    meta = _gpu_metadata()
    if not meta.get("available"):
        raise RuntimeError("No NVIDIA GPU detected via nvidia-smi")

    shim = str(shim_path)
    base_env = {"LD_PRELOAD": shim, "VGPU_MEM_LIMIT_MB": str(cap_mb)}
    results: list[dict[str, Any]] = []

    # W1: Causal Transformer Fine-Tuning
    results.append(_run_case(
        "W1_causal_transformer_finetune",
        r"""
import json, math, time, torch, torch.nn as nn
torch.manual_seed(7)
B, T, D, V = 16, 128, 256, 2048
layer = nn.TransformerEncoderLayer(d_model=D, nhead=8, dim_feedforward=D*4, batch_first=True).cuda()
emb = nn.Embedding(V, D).cuda()
head = nn.Linear(D, V).cuda()
opt = torch.optim.AdamW(list(layer.parameters()) + list(emb.parameters()) + list(head.parameters()), lr=3e-4)
mask = nn.Transformer.generate_square_subsequent_mask(T, device="cuda")
x = torch.randint(0, V, (B, T), device="cuda")
y = torch.roll(x, shifts=-1, dims=1)
losses = []
t0 = time.monotonic()
for _ in range(30):
    opt.zero_grad(set_to_none=True)
    h = layer(emb(x), src_mask=mask, is_causal=True)
    loss = nn.functional.cross_entropy(head(h).reshape(-1, V), y.reshape(-1))
    loss.backward()
    opt.step()
    losses.append(float(loss.item()))
torch.cuda.synchronize()
dt = time.monotonic() - t0
assert all(math.isfinite(v) for v in losses) and losses[-1] < losses[0], losses
print("GRID_JSON:" + json.dumps({"ok": True, "steps": 30, "steps_per_s": round(30/dt, 2), "loss_start": round(losses[0], 4), "loss_end": round(losses[-1], 4)}))
""",
        base_env,
    ))

    # W2: cuDNN 2D Vision Pipeline
    results.append(_run_case(
        "W2_cudnn_vision_conv_stack",
        r"""
import json, time, torch, torch.nn as nn
torch.manual_seed(11)
model = nn.Sequential(
    nn.Conv2d(3, 64, 3, padding=1), nn.BatchNorm2d(64), nn.ReLU(),
    nn.Conv2d(64, 128, 3, stride=2, padding=1), nn.BatchNorm2d(128), nn.ReLU(),
    nn.AdaptiveAvgPool2d((1, 1)), nn.Flatten(), nn.Linear(128, 10),
).cuda()
opt = torch.optim.SGD(model.parameters(), lr=1e-2)
imgs = torch.randn(32, 3, 128, 128, device="cuda")
labels = torch.randint(0, 10, (32,), device="cuda")
t0 = time.monotonic()
for _ in range(25):
    opt.zero_grad(set_to_none=True)
    loss = nn.functional.cross_entropy(model(imgs), labels)
    loss.backward()
    opt.step()
torch.cuda.synchronize()
dt = time.monotonic() - t0
assert not torch.isnan(loss)
print("GRID_JSON:" + json.dumps({"ok": True, "images": 32*25, "imgs_per_s": round((32*25)/dt, 1)}))
""",
        base_env,
    ))

    # W3: SDPA Attention + Autoregressive KV-Cache Growth -> Hard Cap OOM & Clean Recovery
    results.append(_run_case(
        "W3_sdpa_kv_cache_oom_and_recovery",
        r"""
import json, torch, torch.nn.functional as F
free_b, total_b = torch.cuda.mem_get_info(0)
assert total_b <= 2048 * 1024 * 1024 + (32 << 20), f"Virtualized total leaked: {total_b}"
q = torch.randn(8, 16, 256, 64, device="cuda", dtype=torch.float16)
k = torch.randn(8, 16, 256, 64, device="cuda", dtype=torch.float16)
v = torch.randn(8, 16, 256, 64, device="cuda", dtype=torch.float16)
attn = F.scaled_dot_product_attention(q, k, v, is_causal=True)
assert not torch.isnan(attn).any()
# Grow KV blocks in 256 MiB chunks until exact 2048 MiB slice boundary refuses cleanly
blocks = []
oom_caught = False
try:
    for _ in range(16):
        blocks.append(torch.empty((64, 1024, 1024), dtype=torch.float32, device="cuda"))
except torch.OutOfMemoryError:
    oom_caught = True
admitted_mib = len(blocks) * 256
assert oom_caught and 1024 <= admitted_mib <= 2048, f"oom={oom_caught} admitted_mib={admitted_mib}"
blocks.clear()
torch.cuda.empty_cache()
# Must recover and admit a fresh 1024 MiB allocation cleanly!
recovered = torch.empty((256, 1024, 1024), dtype=torch.float32, device="cuda")
assert recovered.numel() == 256 * 1024 * 1024
print("GRID_JSON:" + json.dumps({"ok": True, "virtual_total_mib": total_b >> 20, "admitted_before_oom_mib": admitted_mib, "recovered_mib": 1024}))
""",
        {"LD_PRELOAD": shim, "VGPU_MEM_LIMIT_MB": "2048"},
    ))

    # W4: CUDA Graph Capture & 1,000 Replays
    results.append(_run_case(
        "W4_cuda_graph_capture_and_replay",
        r"""
import json, time, torch
a = torch.randn(1024, 1024, device="cuda", dtype=torch.float16)
b = torch.randn(1024, 1024, device="cuda", dtype=torch.float16)
out = torch.empty_like(a)
s = torch.cuda.Stream()
s.wait_stream(torch.cuda.current_stream())
with torch.cuda.stream(s):
    for _ in range(3):
        out.copy_(a @ b)
torch.cuda.current_stream().wait_stream(s)
g = torch.cuda.CUDAGraph()
with torch.cuda.graph(g):
    out.copy_(a @ b)
torch.cuda.synchronize()
t0 = time.monotonic()
for _ in range(1000):
    g.replay()
torch.cuda.synchronize()
dt = time.monotonic() - t0
ref = a @ b
max_err = float((out - ref).abs().max().item())
assert max_err == 0.0
print("GRID_JSON:" + json.dumps({"ok": True, "replays": 1000, "replays_per_s": round(1000/dt, 1), "max_err": max_err}))
""",
        base_env,
    ))

    # W5: Multi-Process Shared Slice + Sudden SIGKILL Reclamation
    with tempfile.TemporaryDirectory() as td:
        shm_path = str(Path(td) / "shared.shm")
        results.append(_run_case(
            "W5_multiproc_shared_cap_and_sigkill_reclaim",
            f"""
import json, os, signal, subprocess, sys
env = {{**os.environ, "LD_PRELOAD": {shim!r}, "VGPU_MEM_LIMIT_MB": "2048", "VGPU_SHARED": {shm_path!r}}}
c1 = subprocess.Popen([sys.executable, "-c",
    "import torch, time; x = torch.empty((350, 1024, 1024), dtype=torch.float32, device='cuda'); print('HELD', flush=True); time.sleep(60)"],
    env=env, stdout=subprocess.PIPE, text=True)
assert c1.stdout.readline().strip() == "HELD"
c2 = subprocess.run([sys.executable, "-c",
    "import torch\\ntry:\\n torch.empty((256, 1024, 1024), dtype=torch.float32, device='cuda')\\n sys.exit(9)\\nexcept torch.OutOfMemoryError:\\n print('CONTAINED')"],
    env=env, capture_output=True, text=True)
assert "CONTAINED" in c2.stdout, c2.stdout + c2.stderr
c1.send_signal(signal.SIGKILL)
c1.wait()
c3 = subprocess.run([sys.executable, "-c",
    "import torch; x = torch.empty((350, 1024, 1024), dtype=torch.float32, device='cuda'); print('RECLAIMED')"],
    env=env, capture_output=True, text=True, check=True)
assert "RECLAIMED" in c3.stdout
print("GRID_JSON:" + json.dumps({{"ok": True, "sigkill_reclaimed": True}}))
""",
            {},
        ))

    # W6: HAMi-Core Drop-In Compatibility
    env_hami = {"LD_PRELOAD": shim, "CUDA_DEVICE_MEMORY_LIMIT_0": "1536m"}
    results.append(_run_case(
        "W6_hami_dropin_env_compat",
        r"""
import json, torch
env_ok = True
free_b, total_b = torch.cuda.mem_get_info(0)
assert total_b == 1536 * 1024 * 1024, f"expected exact 1536 MiB virtual total, got {total_b}"
print("GRID_JSON:" + json.dumps({"ok": env_ok, "virtual_total_mib": total_b >> 20}))
""",
        env_hami,
    ))

    # W7: Clean-Room Operator CLI Surface (quickstart -> slice -> share on/status/off)
    with tempfile.TemporaryDirectory() as td:
        results.append(_run_case(
            "W7_operator_cli_e2e_surface",
            f"""
import json
from nodus_dc.cli import main as cli_main
sd = {td!r}
assert cli_main(["--state-dir", sd, "quickstart"]) == 0
assert cli_main(["--state-dir", sd, "slice", "create", "--gpu", "0", "--mem", "1024m"]) == 0
assert cli_main(["--state-dir", sd, "slice", "list", "--active"]) == 0
assert cli_main(["--state-dir", sd, "share", "on", "--token", "nodus_et_0123456789abcdef0123456789"]) == 0
assert cli_main(["--state-dir", sd, "share", "status"]) == 0
assert cli_main(["--state-dir", sd, "share", "off"]) == 0
print("GRID_JSON:" + json.dumps({{"ok": True, "commands_verified": 6}}))
""",
            {"PYTHONPATH": str(ROOT / "src")},
        ))

    all_passed = all(r["passed"] for r in results)
    return {
        "timestamp_unix": round(time.time(), 3),
        "host": {"system": platform.system(), "machine": platform.machine(), "python": platform.python_version()},
        "shim": str(shim_path),
        "gpus": meta["gpus"],
        "all_passed": all_passed,
        "passed_count": sum(1 for r in results if r["passed"]),
        "total_count": len(results),
        "grid": results,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Run realistic multi-workload GPU verification grid")
    ap.add_argument("--shim", default=None, help="Path to libopenvgpu.so or libnvgpu.so")
    ap.add_argument("--cap-mb", type=int, default=4096, help="Default slice VRAM cap in MiB")
    ap.add_argument("--out", default=None, help="Optional JSON receipt output path")
    args = ap.parse_args()

    shim_path = _ensure_shim(args.shim)
    receipt = run_grid(shim_path, cap_mb=args.cap_mb)
    text = json.dumps(receipt, indent=2, sort_keys=True)
    print(text)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    return 0 if receipt["all_passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
