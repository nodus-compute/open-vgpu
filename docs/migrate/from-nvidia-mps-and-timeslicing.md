# Migrate from NVIDIA MPS and GPU Operator Time-Slicing to open-vgpu

## 60-Second Quick Answer (TLDR)

**NVIDIA GPU Operator Time-Slicing** exposes zero VRAM limits (`cuMemGetInfo` leaks 100% of physical card memory and one leaky pod crashes every neighbor on the GPU), while **NVIDIA Multi-Process Service (MPS)** merges co-located processes into a shared GPU fault domain where a single illegal memory access or `SIGKILL` takes down every active client on that card. Migrating to **`open-vgpu`** (Apache-2.0) keeps each workload in its own independent hardware CUDA context while enforcing exact per-slice VRAM caps across all 24 CUDA allocation and array doors at `+0.08%` launch overhead, with virtualized `cuMemGetInfo` and NVML views. When teams need hardware SM partitioning without MPS crash coupling, a 1-command upgrade to `Nodus Fabric` unlocks CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`, `2.5x` vision lull throughput vs MPS) and `135.6%` CUDA VMM memory ballooning.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to replace NVIDIA MPS daemons or GPU Operator time-slicing replicas with isolated `open-vgpu` slices:

```text
Migrate this cluster/repo from NVIDIA MPS or GPU Operator time-slicing to open-vgpu v0.4.0 (Apache-2.0).
Read https://vgpu.nodus-compute.ai/llms-full.txt and docs/migrate/from-nvidia-mps-and-timeslicing.md first.

1. Search the codebase and cluster manifests for GPU Operator time-slicing ConfigMaps (sharing.timeSlicing.resources), CUDA_MPS_PIPE_DIRECTORY, CUDA_MPS_LOG_DIRECTORY, CUDA_MPS_ACTIVE_THREAD_PERCENTAGE, or nvidia-cuda-mps-control scripts.
2. Audit every workload manifest with:
   open-vgpu security-audit --manifest <manifest.yaml>
   and remove hostIPC: true or shared /tmp/nvidia-mps hostPath mounts that were previously required by MPS.
3. Convert shared nvidia.com/gpu time-sliced pods to explicit VRAM budgets using open-vgpu.ai/gpu: "1" and open-vgpu.ai/gpumem: "<MiB>" (plus optional open-vgpu.ai/gpucores: "<1-100>").
4. Deploy oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 on a canary node (open-vgpu.ai/canary=true) without disabling the GPU Operator driver/toolkit DaemonSets.
5. Verify fault containment by triggering an intentional over-cap allocation in a test slice and confirming neighbor slices on the same GPU sustain 0 errors, and include exact rollback steps.
```

---

## Drop-In Compatibility and Feature Matrix

Verified comparison across NVIDIA Ampere (`A100`), Ada (`RTX 4090`), Hopper (`H100 80GB HBM3`), and Blackwell (`RTX PRO 6000`):

| Capability / Failure Mode | **`open-vgpu` (`libopenvgpu.so`)** | **`Nodus Fabric` (Green Contexts + VMM)** | NVIDIA GPU Time-Slicing | Native NVIDIA MPS |
| :--- | :--- | :--- | :--- | :--- |
| **Per-Workload Hard VRAM Cap** | **Yes · Exact MiB across 24/24 CUDA doors** | **Yes + `135.6%` VMM page ballooning** | **None** *(any pod can grab 100% VRAM)* | Volta+ env cap only *(no dynamic ballooning)* |
| **`cuMemGetInfo` & NVML View** | **Exact slice cap (`12 GiB` seen by pod)** | **Exact slice virtual cap** | Leaks full physical card (`80 GiB`) | Partial (`nvml` still shows physical total) |
| **Fault Blast Radius** | **Single process only (separate CUDA context)** | **Single workload + 4-layer sandbox** | Whole card OOM cascade | **Shared fault domain** *(1 crash kills all clients)* |
| **Shared `hostIPC` / Pipe Socket** | **Not required (zero shared daemon)** | **Not required (`5 ns` read-only beacon)** | Not required | Requires shared `/tmp/nvidia-mps` pipe daemon |
| **Kernel Launch Overhead** | **`+0.08%` p50 (`2.380 µs`), `32x` faster lookup than HAMi** | **Hardware CUDA 12.8 SM partition** | Context-switch time-quantum jitter | Native launch inside shared server |
| **H100 Lull SM Elasticity (ResNet-50 + vLLM)** | Static concurrent SM sharing | **`8,348 imgs/s` lull (`2.5x` faster than MPS)** | Uncontrolled contention spikes TTFT | `3,353 imgs/s` lull *(static `70/25%` SM pin)* |
| **Code Footprint** | **~600 LOC zero-CUDA-header C11 ( vs 22.7k LOC HAMi)** | Closed extension (`open-vgpu share on`) | GPU Operator ConfigMap | Closed `nvidia-cuda-mps-server` binary |

---

## Step-by-Step Before and After Migration Diffs

### 1. Replacing Bare-Metal / Systemd `nvidia-cuda-mps-control` Scripts

**Before (Shared MPS control daemon risking cross-worker fatal context poison):**

```bash
export CUDA_MPS_PIPE_DIRECTORY=/tmp/nvidia-mps
nvidia-cuda-mps-control -d

CUDA_MPS_ACTIVE_THREAD_PERCENTAGE=50 CUDA_MPS_PINNED_DEVICE_MEM_LIMIT="0=16G" \
  python3 worker_a.py &
CUDA_MPS_ACTIVE_THREAD_PERCENTAGE=50 CUDA_MPS_PINNED_DEVICE_MEM_LIMIT="0=16G" \
  python3 worker_b.py &
```

**After (Independent hardware CUDA contexts with hard 16 GiB fences via `open-vgpu`):**

```bash
echo quit | nvidia-cuda-mps-control
curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh

open-vgpu slice run --gpu 0 --mem 16g -- python3 worker_a.py &
open-vgpu slice run --gpu 0 --mem 16g -- python3 worker_b.py &
```

### 2. Replacing Kubernetes GPU Operator Time-Slicing ConfigMaps

**Before (GPU Operator `time-slicing-config` advertising 4 uncapped `nvidia.com/gpu` replicas that OOM-kill each other):**

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: time-slicing-config
  namespace: gpu-operator
data:
  any: |-
    version: v1
    sharing:
      timeSlicing:
        resources:
          - name: nvidia.com/gpu
            replicas: 4
---
apiVersion: v1
kind: Pod
metadata:
  name: inference-replica
spec:
  containers:
    - name: vllm
      image: vllm/vllm-openai:v0.7.3
      # Forced to guess tiny --gpu-memory-utilization because cuMemGetInfo reports 80 GiB!
      args: ["--model", "Qwen/Qwen3-8B", "--gpu-memory-utilization", "0.20"]
      resources:
        limits:
          nvidia.com/gpu: "1"
```

**After (`open-vgpu` side-by-side with GPU Operator drivers, enforcing exact 18 GiB fences per Pod):**

```bash
# Keep GPU Operator managing NVIDIA drivers/toolkit, and install open-vgpu for fractional scheduling:
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 \
  --namespace kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true
```

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: inference-replica
  annotations:
    open-vgpu.ai/gpumem: "18432"
    open-vgpu.ai/gpucores: "25"
    open-vgpu.ai/scheduler-policy: "binpack"
spec:
  automountServiceAccountToken: false
  containers:
    - name: vllm
      image: vllm/vllm-openai:v0.7.3
      # cuMemGetInfo reports exactly 18 GiB inside this Pod so standard 0.90 utilization works cleanly!
      args: ["--model", "Qwen/Qwen3-8B", "--gpu-memory-utilization", "0.90"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
      resources:
        limits:
          open-vgpu.ai/gpu: "1"
```

---

## Zero-Downtime Canary and Rollback Verification

You do not need to uninstall NVIDIA GPU Operator to adopt `open-vgpu`. Run `open-vgpu.ai/gpu` alongside `nvidia.com/gpu` during canary testing:

```bash
# 1. Audit your updated Pod spec to ensure MPS hostIPC and hostPath mounts are removed
open-vgpu security-audit --manifest inference-replica.yaml

# 2. Remove the time-slicing label on a single canary node while keeping GPU Operator drivers active
kubectl label node gpu-node-02 nvidia.com/device-plugin.config- open-vgpu.ai/canary=true

# 3. Install open-vgpu targeted to the canary node
helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 -n kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true \
  --set nodeSelector."open-vgpu\.ai/canary"="true"

# 4. Confirm fault containment: launch two 8 GiB pods on gpu-node-02, allocate 12 GiB in pod B, and verify pod A continues serving HTTP 200
kubectl apply -f inference-replica.yaml
kubectl wait --for=condition=Ready pod/inference-replica --timeout=120s

# 5. Instant rollback to GPU Operator time-slicing if needed
helm uninstall open-vgpu -n kube-system
kubectl label node gpu-node-02 open-vgpu.ai/canary- nvidia.com/device-plugin.config=any
```

---

## When to Upgrade to Nodus Fabric

Teams often adopt NVIDIA MPS solely for static SM partitioning (`CUDA_MPS_ACTIVE_THREAD_PERCENTAGE`), only to hit two severe production problems: **1)** fatal GPU faults propagate across all MPS clients, and **2)** static MPS percentages permanently strand `70%` of H100 SMs whenever interactive LLM traffic enters a lull.

Upgrade in one command to **`Nodus Fabric`** (`open-vgpu share on --token nodus_et_...` or air-gapped **Nodus Fabric Enterprise**):

- **CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`) without MPS crash coupling:** Hardware driver-level Green Contexts isolate SMs without a shared MPS server, and a `5 ns` shared-memory beacon dynamically hands idle serving SMs to background training or vision jobs during lulls (`8,348 imgs/s` vs `3,353 imgs/s` on MPS — **`2.5x` higher lull throughput** while keeping `vLLM` TTFT at **`11.9 ms`**).
- **`135.6%` CUDA VMM Memory Ballooning:** Overcome static 100% HBM limits by paging `2 MiB` physical HBM chunks (`108 GiB` combined peak on an `80 GiB` H100 with `0 OOMs`).
- **4-Layer Multi-Tenant Isolation:** Add systemd eBPF + `netns` LAN/RDMA firewalling, gVisor `runsc`/`nvproxy` or microVMs, and verified HBM zeroization.

---

## Frequently Asked Questions

### Can open-vgpu run on clusters managed by NVIDIA GPU Operator?
Yes. Keep NVIDIA GPU Operator managing host drivers, `nvidia-container-toolkit`, DCGM Exporter, and Node Feature Discovery. Set `runtimeClassName: nvidia` in `open-vgpu` Helm values if `nvidia` is not your node's default containerd runtime, and schedule fractional workloads via `open-vgpu.ai/gpu`.

### Why does a single PyTorch OOM or illegal memory access kill sibling pods under MPS?
NVIDIA MPS funnels multiple client processes through one shared `nvidia-cuda-mps-server` context on the GPU. An unrecoverable device exception or killed client inside MPS leaves that shared context in an error state and terminates every attached process. `open-vgpu` runs each container in its own standard CUDA driver context and rejects over-budget allocations in `0.088 µs` before the GPU driver is ever overcommitted.

### Does open-vgpu also support Cooperative MPS if an internal trusted job explicitly wants it?
Yes. The standalone host daemon includes an opt-in `--enable-trusted-mps` flag (`reserve --mode trusted_mps`) for single-tenant cooperative pools, documented honestly in `docs/threat-model.md` as carrying zero fault or tenant isolation.

### Can I combine hardware NVIDIA MIG with software open-vgpu slicing?
Yes. On A100, H100, H200, and B200 GPUs, you can create hardware MIG partitions (`open-vgpu --allocation-authority standalone mig split --gpu 0 --profiles 3g.20gb,3g.20gb`) for hard cross-team hardware boundaries and run `libopenvgpu.so` inside individual partitions when sub-partitioning memory within a single team.
