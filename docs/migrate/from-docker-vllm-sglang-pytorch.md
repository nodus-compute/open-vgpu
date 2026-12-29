# Migrate Docker, Compose, vLLM, SGLang, and PyTorch Containers to Fractional open-vgpu Slices

## 60-Second Quick Answer (TLDR)

Standard `docker run --gpus all` exposes 100% of physical GPU VRAM to every container, causing `vLLM` and `SGLang` (`--gpu-memory-utilization 0.90`) to monopolize `72 GiB` of an `80 GiB` card and crash co-located PyTorch, Whisper, or embedding containers. **`open-vgpu`** (Apache-2.0) generates standard **OCI CDI v0.6.0** specifications (`/etc/cdi/open-vgpu.json`) and mounts `libopenvgpu.so` (~600 LOC zero-CUDA-header C11) read-only into Docker, Compose, Podman, and `containerd` containers so each container sees its exact virtualized `cuMemGetInfo` and NVML budget (`12 GiB`, `24 GiB`, etc.) at `+0.08%` launch overhead and `32x` faster symbol lookup than HAMi. Teams packing multi-model stacks above 100% physical VRAM can upgrade in one command (`open-vgpu share on`) to `Nodus Fabric` for `135.6%` CUDA VMM memory ballooning and CUDA 12.8 Dual Green Contexts.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to convert `docker run --gpus` scripts and `docker-compose.yml` multi-model stacks to crash-free `open-vgpu` slices:

```text
Migrate all Docker, Docker Compose, vLLM, SGLang, Triton, and PyTorch launch scripts in this repository to fractional open-vgpu v0.4.0 slices.
Reference https://vgpu.nodus-compute.ai/llms-full.txt and docs/migrate/from-docker-vllm-sglang-pytorch.md.

1. Find all docker run --gpus commands, docker-compose.yml deploy.resources.reservations.devices blocks, and vLLM / SGLang startup scripts.
2. Install open-vgpu on the host (curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh) and generate an OCI CDI v0.6.0 spec at /etc/cdi/open-vgpu.json (or mount /opt/open-vgpu/lib/libopenvgpu.so:ro with LD_PRELOAD and VGPU_MEM_LIMIT_MB).
3. Audit host posture and container configurations with:
   open-vgpu security-audit
   and ensure every container includes --security-opt=no-new-privileges:true, --cap-drop=ALL, and --pids-limit=512.
4. Remove brittle per-container --gpu-memory-utilization fractional guesswork in vLLM and SGLang by giving each service an exact VGPU_MEM_LIMIT_MB budget (e.g. 24576 for LLM, 8192 for embeddings, 8192 for Whisper) and standard 0.90 utilization within its fenced slice.
5. Output a verification script running torch.cuda.mem_get_info() inside each container and a 1-step rollback restoring plain --gpus device=0.
```

---

## Drop-In Compatibility and Feature Matrix

Verified across Docker `25+`, Docker Compose `v2.24+`, Podman `5+`, and `containerd` on NVIDIA Ampere, Ada (`RTX 4090`), Hopper (`H100`), and Blackwell (`RTX PRO 6000`):

| Container Capability | **`open-vgpu` (CDI v0.6.0 / `libopenvgpu.so`)** | Standard `docker run --gpus` | HAMi-core `libvgpu.so` in Docker |
| :--- | :--- | :--- | :--- |
| **Per-Container Hard VRAM Cap** | **Exact MiB (`VGPU_MEM_LIMIT_MB` / `CUDA_DEVICE_MEMORY_LIMIT`) across 24/24 CUDA doors** | None *(first container grabs entire card)* | Partial *(premature OOM at `512–768 MiB` on array APIs)* |
| **`vLLM` & `SGLang` Startup Behavior** | **`cuMemGetInfo` returns exact slice size (`--gpu-memory-utilization 0.90` works natively)** | Grabs `90%` of physical `80 GiB` card (`72 GiB`) | Leaks `80 GiB` host VRAM, causing instant startup OOM |
| **Kernel & Symbol Overhead** | **`+0.08%` launch p50 · `0.088 µs` `cuGetProcAddress` (`32x` faster)** | Native (`1.0x` whole card) | `+9.6%` launch p50 · `2.918 µs` `cuGetProcAddress` |
| **Build & Host Dependencies** | **~600 LOC zero-CUDA-header C11 (`<0.5 s` gcc compile, 0 Python deps)** | `nvidia-container-toolkit` | ~22.7k LOC + CMake + full CUDA Toolkit SDK |
| **OCI CDI v0.6.0 Native Spec** | **`--device=open-vgpu.ai/gpu=gpu0-slice0-16384m` (read-only `nosuid,nodev` shim mount)** | Whole-GPU `nvidia.com/gpu=0` | Manual `-v` and `-e` wiring |
| **`nvidia-smi` / NVML Inside Container** | **NVML v1 & v2 return exact virtualized slice total/used/free** | Shows full physical GPU memory | Partial NVML version coverage |
| **Silicon Compatibility** | **Ampere, Ada, Hopper, Blackwell (`CC 8.0 – 12.0`)** | Ampere, Ada, Hopper, Blackwell | Requires CUDA SDK header rebuilds |

---

## Step-by-Step Before and After Migration Diffs

### 1. Docker Compose Multi-Model AI Stack (`vLLM` + `BGE Embeddings` + `Whisper` on 1 GPU)

**Before (Containers fighting over physical GPU 0 and crashing whenever traffic spikes):**

```yaml
services:
  vllm-qwen:
    image: vllm/vllm-openai:v0.7.3
    command: ["--model", "Qwen/Qwen3-14B", "--gpu-memory-utilization", "0.55"]
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              device_ids: ["0"]
              capabilities: [gpu]

  tei-embeddings:
    image: ghcr.io/huggingface/text-embeddings-inference:1.6
    command: ["--model-id", "BAAI/bge-m3"]
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              device_ids: ["0"]
              capabilities: [gpu]
```

**After (Hard-fenced `36 GiB` + `12 GiB` + `8 GiB` slices on 1x 80 GiB GPU with hardened security flags):**

```bash
# One-time host install (<5 seconds): builds /opt/open-vgpu/lib/libopenvgpu.so
curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh
```

```yaml
services:
  vllm-qwen:
    image: vllm/vllm-openai:v0.7.3
    # Sees an exact 36 GiB GPU via virtualized cuMemGetInfo!
    command: ["--model", "Qwen/Qwen3-14B", "--gpu-memory-utilization", "0.90"]
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    pids_limit: 512
    volumes:
      - /opt/open-vgpu/lib/libopenvgpu.so:/opt/open-vgpu/lib/libopenvgpu.so:ro
    environment:
      - LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so
      - VGPU_MEM_LIMIT_MB=36864
      - VGPU_NAME=vllm-qwen
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              device_ids: ["0"]
              capabilities: [gpu]

  tei-embeddings:
    image: ghcr.io/huggingface/text-embeddings-inference:1.6
    command: ["--model-id", "BAAI/bge-m3"]
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    pids_limit: 512
    volumes:
      - /opt/open-vgpu/lib/libopenvgpu.so:/opt/open-vgpu/lib/libopenvgpu.so:ro
    environment:
      - LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so
      - VGPU_MEM_LIMIT_MB=12288
      - VGPU_NAME=tei-embeddings
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              device_ids: ["0"]
              capabilities: [gpu]
```

### 2. One-Flag Docker & Podman CDI v0.6.0 Workflow

Generate `/etc/cdi/open-vgpu.json` once so developers never have to type `-v` or `LD_PRELOAD` flags manually:

```bash
python3 -c '
from open_vgpu.cdi import CDISliceSpec, write_cdi_spec
write_cdi_spec([
    CDISliceSpec(name="gpu0-vllm-36g", gpu_index=0, mem_limit_mb=36864),
    CDISliceSpec(name="gpu0-embed-12g", gpu_index=0, mem_limit_mb=12288),
    CDISliceSpec(name="gpu0-dev-8g", gpu_index=0, mem_limit_mb=8192),
])
'

# Launch hardened PyTorch container attached strictly to the 8 GiB CDI slice:
docker run --rm \
  --security-opt=no-new-privileges:true \
  --cap-drop=ALL \
  --pids-limit=512 \
  --device=open-vgpu.ai/gpu=gpu0-dev-8g \
  pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime \
  python3 -c "import torch; print('Virtualized VRAM MiB:', torch.cuda.mem_get_info()[1] // 1048576)"
```

### 3. Loopback-Bound Deterministic `vLLM` / `SGLang` Host Authority

For single-command digest-pinned local serving without writing Docker commands:

```bash
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  serve-model --gpu 0 --engine sglang --model-dir /srv/models/qwen3-8b --port 18000
```

---

## Zero-Downtime Canary and Rollback Verification

Verify slice enforcement and live local telemetry before switching production Compose services:

```bash
# 1. Run host security audit and quickstart inventory
open-vgpu security-audit
open-vgpu quickstart

# 2. Verify hard OOM containment inside a disposable 2 GiB Docker container while live services run
docker run --rm \
  --security-opt=no-new-privileges:true --cap-drop=ALL \
  --gpus device=0 \
  -v /opt/open-vgpu/lib/libopenvgpu.so:/opt/open-vgpu/lib/libopenvgpu.so:ro \
  -e LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so \
  -e VGPU_MEM_LIMIT_MB=2048 \
  pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime \
  python3 -c "
import torch
assert torch.cuda.mem_get_info()[1] == 2048 * 1048576
try:
    _ = torch.empty((3072, 1024, 1024), dtype=torch.uint8, device='cuda')
    raise SystemExit('ERROR: expected OOM fence')
except torch.OutOfMemoryError:
    print('PASS: 3 GiB spike cleanly contained inside 2 GiB slice')
"

# 3. Inspect live segmented GPU bars locally on loopback (or stream to /fleet via open-vgpu link)
open-vgpu ui --port 8484 --dump-json

# 4. Instant rollback in docker-compose.yml: remove LD_PRELOAD and VGPU_MEM_LIMIT_MB and run docker compose up -d
```

---

## When to Upgrade to Nodus Fabric

`open-vgpu` Core (Apache-2.0) keeps co-located Docker, `vLLM`, `SGLang`, and PyTorch containers inside deterministic static VRAM walls. Upgrade in one command to **`Nodus Fabric`** (`open-vgpu share on --token nodus_et_...` or offline **Nodus Fabric Enterprise**) when you hit these multi-model production limits:

1. **Packing 108 GiB of models onto a single 80 GiB GPU (`135.6%` VMM Ballooning):** Run `vLLM` + `SGLang` + vision + RL rollout containers whose combined peak VRAM exceeds physical HBM (`0 OOMs`, `2 MiB` `cuMemMap` physical page swapping in `~26 ms` per `2 GiB`).
2. **Eliminating inference latency spikes during background PyTorch training:** CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`, `5 ns` shared-memory beacon) preserve `11.9 ms` `vLLM` TTFT under burst load and hand 100% of idle SMs back to PyTorch training during lulls (**93% of solo H100 speed**).
3. **Untrusted container isolation:** Enforce gVisor `runsc` + `nvproxy` or KVM microVM isolation, `netns` `nftables` LAN/IMDS/RDMA blocking, and verified HBM zeroization.

---

## Frequently Asked Questions

### Does libopenvgpu.so work with CUDA Graphs and torch.compile / Triton kernels?
Yes. `libopenvgpu.so` interposes `cuGetProcAddress` and `cuGetProcAddress_v2` in `0.088 µs` (`32x` faster than HAMi) as well as stream-ordered pool allocators (`cuMemAllocAsync`, `cuMemAllocFromPoolAsync`, and `_ptsz` per-thread stream variants), passing full CUDA Graph capture/replay and Triton custom-kernel verification across Ampere, Ada, Hopper, and Blackwell.

### What happens if a multi-process DataLoader or Ray worker forks inside a Docker container?
`libopenvgpu.so` coordinates shared slice memory accounting across up to 128 concurrent processes in the same slice ledger (`CUDA_DEVICE_MEMORY_SHARED_CACHE` / shared `shreg` slots) and automatically reclaims dead PID slots if a child worker crashes with `SIGKILL`.

### Does open-vgpu work on single-GPU RTX 4090 or RTX PRO 6000 workstations without MIG support?
Yes. Hardware NVIDIA MIG is unavailable on GeForce RTX 3090/4090/5090 and L40S cards. `open-vgpu` brings exact software VRAM slicing to every consumer, workstation, and datacenter NVIDIA GPU on driver `535+`.

### Can container entrypoint scripts use a compiled native binary instead of Python?
Yes. `rust/` builds `open-vgpu-rs`, a zero-dependency pure-`std` Rust binary with `<2 ms` startup time (`open-vgpu-rs run --gpu 0 --mem 8192 -- python3 infer.py`), atomic CDI generation, and Prometheus `/metrics` export.
