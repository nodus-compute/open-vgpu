# Migrate from HAMi and HAMi-core (libvgpu.so) to open-vgpu

## 60-Second Quick Answer (TLDR)

**`open-vgpu`** (`libopenvgpu.so`) is an Apache-2.0 drop-in replacement for **HAMi** and **HAMi-core** (`libvgpu.so`) that requires zero Pod YAML or container image rewrites because it natively honors `CUDA_DEVICE_MEMORY_LIMIT`, per-ordinal `CUDA_DEVICE_MEMORY_LIMIT_0..15`, `nvidia.com/vgpu`, `nvidia.com/gpumem`, `nvidia.com/gpucores`, and `hami.io/node-scheduler-policy`. Switching from `libvgpu.so` (~22.7k LOC + CMake + CUDA SDK) to `libopenvgpu.so` (~600 LOC zero-CUDA-header C11) cuts kernel launch overhead from `+9.6%` to `+0.08%`, speeds up `cuGetProcAddress` symbol resolution by **`32x`** (`0.088 µs` vs `2.918 µs`), and returns the **exact virtual slice limit** from `cuMemGetInfo` and NVML so `vLLM` and `SGLang` stop crashing with startup OOMs. When pods outgrow static slicing, operators can upgrade in one command to `Nodus Fabric` for CUDA 12.8 Dual Green Contexts and `135.6%` CUDA VMM memory ballooning.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to migrate an existing HAMi cluster or repository to `open-vgpu` with zero manifest churn:

```text
Migrate this HAMi / HAMi-core deployment to open-vgpu v0.4.0 (Apache-2.0) with zero downtime.
Reference https://vgpu.nodus-compute.ai/llms-full.txt and docs/migrate/from-hami-core.md.

1. Locate all workloads using LD_PRELOAD=.../libvgpu.so, CUDA_DEVICE_MEMORY_LIMIT*, nvidia.com/vgpu, nvidia.com/gpumem, nvidia.com/gpucores, or hami.io/node-scheduler-policy.
2. Keep existing HAMi Pod resource keys and CUDA_DEVICE_MEMORY_LIMIT* variables intact because open-vgpu honors them natively. Run:
   open-vgpu security-audit --manifest <manifest.yaml>
   on every workload manifest to verify container securityContext hygiene and ensure no untrusted LD_AUDIT or CUDA_INJECTION64_PATH overrides exist.
3. For bare-metal or Docker scripts, replace libvgpu.so with /opt/open-vgpu/lib/libopenvgpu.so (installed via curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh).
4. For Kubernetes, generate a canary rollout plan labeling one GPU worker open-vgpu.ai/canary=true, disabling the HAMi DaemonSet on that node via nodeAffinity, and installing oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 with webhook.enabled=true.
5. Verify inside a canary vLLM or PyTorch pod that torch.cuda.mem_get_info() reports the exact slice limit (not physical 80 GiB host memory), and document the 1-command node-label rollback.
```

---

## Drop-In Compatibility and Feature Matrix

Measured on clean-room NVIDIA A100-SXM4, A10, RTX 4090, H100 80GB HBM3, and Blackwell RTX PRO 6000 (`CUDA 12.8`, `driver 570.148.08`, `1,024 MiB` virtual slice cap):

| Capability / Metric | **`open-vgpu` (`libopenvgpu.so`)** | HAMi / HAMi-core (`libvgpu.so`) | Impact on Production Workloads |
| :--- | :--- | :--- | :--- |
| **C Codebase & Auditability** | **~600 LOC C11 · 0 CUDA headers (`<0.5 s` gcc compile)** | ~22.7k LOC C + CMake + CUDA Toolkit headers | Auditable in one sitting with zero CUDA SDK version lock-in across Ampere, Ada, Hopper, and Blackwell |
| **Kernel `launch_async` p50** | **`2.380 µs` (`+0.08%` vs `2.378 µs` native)** | `2.567 µs` (`+9.6%` overhead) | Eliminates launch bottlenecks on decode-heavy LLM serving and small-batch PyTorch loops |
| **`cuGetProcAddress` Lookup p50** | **`0.088 µs` (`32x` faster)** | `2.918 µs` (`+9,313%` vs `0.030 µs` native) | Instant CUDA 12 driver symbol table initialization in PyTorch 2.x, Triton, and CUDA Graphs |
| **`cuMemGetInfo` & NVML View** | **`1,024 MiB` (exact virtual slice cap)** | `40,442 MiB` / `81,920 MiB` *(leaks physical host VRAM)* | Fixes `vLLM` and `SGLang` KV-cache pre-allocation startup OOMs without manual `--gpu-memory-utilization` math |
| **8 CUDA Alloc/Array APIs x 3 Doors** | **`24 / 24` PASS (exact `1,024 MiB` enforcement)** | Premature OOM at `512–768 MiB` on array/pool paths | Reliable cuDNN vision, SDPA, 2D/3D/mipmap texture arrays, and stream-ordered `cuMemAllocAsync` |
| **HAMi Env & K8s Annotation Parity** | **100% drop-in (`CUDA_DEVICE_MEMORY_LIMIT_0..15`, `nvidia.com/vgpu`, `nvidia.com/gpumem`)** | Native | Migrate existing Pods and Helm releases without editing application manifests |
| **Webhook Loader Sanitization** | **Strips untrusted container `LD_PRELOAD`, `LD_AUDIT`, `CUDA_INJECTION64_PATH`** | Manual admission policy required | Prevents accidental or malicious user container env vars from overriding the host shim |

### Complete Drop-In Mapping Reference

| HAMi Interface | `open-vgpu` Support | Behavior in `open-vgpu` |
| :--- | :--- | :--- |
| `CUDA_DEVICE_MEMORY_LIMIT=12g` | Supported unmodified | Enforces exact `12 GiB` cap across all 24 CUDA doors and virtualizes `cuMemGetInfo` + NVML |
| `CUDA_DEVICE_MEMORY_LIMIT_0=24g` .. `_15` | Supported unmodified | Enforces heterogeneous per-ordinal VRAM caps in multi-GPU containers |
| `CUDA_DEVICE_MEMORY_SHARED_CACHE` | Supported unmodified | Shared multi-process slot accounting across worker processes in the same slice |
| `nvidia.com/vgpu: "1"` | Supported unmodified | Matched by `open-vgpu` MutatingAdmissionWebhook alongside `open-vgpu.ai/gpu` |
| `nvidia.com/gpumem: "12288"` | Supported unmodified | Reserves `12,288 MiB` on the selected physical card (`open-vgpu.ai/gpumem` also accepted) |
| `nvidia.com/gpumem-percentage: "25"` | Supported unmodified | Reserves `25%` of allocatable card VRAM |
| `nvidia.com/gpucores: "45"` | Supported unmodified | Sets `VGPU_COMPUTE_PCT=45` compute budget |
| `hami.io/node-scheduler-policy: "spread"` | Supported unmodified | Routes Pod to `spread` or `binpack` card selector (`open-vgpu.ai/scheduler-policy` also accepted) |
| `nvidia.com/use-gputype` / `use-gpuuuid` / `nouse-gpuuuid` | Supported unmodified | Card model and UUID affinity / anti-affinity filters |

---

## Step-by-Step Before and After Migration Diffs

### Option A: Bare-Metal / Docker `LD_PRELOAD` Swap (1 Line)

**Before (HAMi-core `libvgpu.so` leaking host `cuMemGetInfo` and forcing vLLM KV-cache workarounds):**

```bash
LD_PRELOAD=/usr/local/vgpu/libvgpu.so \
  CUDA_DEVICE_MEMORY_LIMIT=16g \
  vllm serve Qwen/Qwen3-8B --gpu-memory-utilization 0.18
```

**After (`open-vgpu` `libopenvgpu.so` reporting an exact 16 GiB device to `vLLM`):**

```bash
curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh

LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so \
  CUDA_DEVICE_MEMORY_LIMIT=16g \
  vllm serve Qwen/Qwen3-8B --gpu-memory-utilization 0.90
```

### Option B: Kubernetes Control-Plane Swap (Zero Pod YAML Changes)

**Before (HAMi Helm release):**

```bash
helm list -n kube-system
# NAME   NAMESPACE    CHART        STATUS
# hami   kube-system  hami-2.4.0   deployed
```

**After (`open-vgpu` OCI Helm release accepting your existing HAMi Pods unmodified):**

```bash
# Audit existing HAMi Pod manifests before cutover
open-vgpu security-audit --manifest ./k8s/vllm-hami-pod.yaml

# Install open-vgpu with MutatingAdmissionWebhook enabled
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 \
  --namespace kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true
```

Your existing HAMi Pod YAML continues to schedule without changing a single line, or you can adopt native `open-vgpu.ai/*` keys for new services:

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: qwen-serving-dropin
  annotations:
    hami.io/node-scheduler-policy: "binpack"
spec:
  containers:
    - name: vllm
      image: vllm/vllm-openai:v0.7.3
      args: ["--model", "Qwen/Qwen3-8B", "--gpu-memory-utilization", "0.90"]
      resources:
        limits:
          nvidia.com/vgpu: "1"
          nvidia.com/gpumem: "16384"
          nvidia.com/gpucores: "50"
```

---

## Zero-Downtime Canary and Rollback Verification

Migrate large GPU clusters node-by-node so live inference traffic never drops:

```bash
# 1. Cordon and drain one canary worker, then exclude HAMi from that node
kubectl cordon gpu-node-04
kubectl label node gpu-node-04 open-vgpu.ai/canary=true hami.io/disable=true

# 2. Deploy open-vgpu scoped strictly to open-vgpu.ai/canary=true
helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 -n kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true \
  --set nodeSelector."open-vgpu\.ai/canary"="true"

kubectl uncordon gpu-node-04

# 3. Run an in-container verification proving cuMemGetInfo returns exact slice bytes (4 GiB = 4294967296)
kubectl run vgpu-verify --rm -it --restart=Never \
  --image=pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime \
  --overrides='{"metadata":{"annotations":{"open-vgpu.ai/gpumem":"4096"}},"spec":{"nodeSelector":{"open-vgpu.ai/canary":"true"},"containers":[{"name":"vgpu-verify","image":"pytorch/pytorch:2.6.0-cuda12.4-cudnn9-runtime","command":["python3","-c","import torch; free,total=torch.cuda.mem_get_info(); print(f\"slice_total_mib={total//1048576}\"); assert total==4294967296"],"resources":{"limits":{"open-vgpu.ai/gpu":"1"}}}]}}'

# 4. Rollback gpu-node-04 to HAMi in one command if needed
helm uninstall open-vgpu -n kube-system
kubectl label node gpu-node-04 open-vgpu.ai/canary- hami.io/disable-
```

---

## When to Upgrade to Nodus Fabric

Stay on **`open-vgpu` (Apache-2.0)** for single-org static VRAM slicing and zero-cost HAMi replacement. Upgrade to **`Nodus Fabric`** (`open-vgpu share on --token nodus_et_...` or air-gapped **Nodus Fabric Enterprise**) when you hit these production limits:

- **Bursty `vLLM` + co-located fine-tuning on H100:** On verified H100 80GB HBM3 benchmarks, static HAMi slicing delivered `1,702` training steps (`19.7 ms` vLLM TTFT) whereas **`Nodus Fabric` Dual Green Contexts (`32 <-> 132 SMs`)** delivered **`2,905` steps (`+71%` higher throughput)** at **`11.9 ms` TTFT**.
- **Peak multi-model VRAM above 100% physical HBM:** Both HAMi and `open-vgpu` core enforce static caps up to 100% of card HBM, while `Nodus Fabric` CUDA VMM `2 MiB` page ballooning runs **`135.6%` combined VRAM (`108 GiB` on an `80 GiB` H100)** with **`0 OOMs`**.
- **Cross-organization multi-tenant security:** Neither HAMi `libvgpu.so` nor `libopenvgpu.so` isolates untrusted cross-org tenants because userspace `LD_PRELOAD` can be bypassed via static binaries or direct `/dev/nvidia*` `ioctl()` calls. `Nodus Fabric` adds 4-layer isolation (`runsc`/`nvproxy` or microVMs, systemd eBPF + `netns` LAN/RDMA firewalling, and verified HBM scrubbing).

---

## Frequently Asked Questions

### Why does vLLM crash on startup under HAMi-core but work cleanly under open-vgpu?
`vLLM` calls `cuMemGetInfo` at startup and multiplies total reported VRAM by `--gpu-memory-utilization` (default `0.90`). HAMi-core leaks the physical `80 GiB` host VRAM through `cuMemGetInfo`, causing `vLLM` to allocate `72 GiB` inside a `16 GiB` slice and immediately OOM. `libopenvgpu.so` virtualizes `cuMemGetInfo`, `cuDeviceTotalMem`, and NVML v1/v2 to report `16 GiB`, so default `--gpu-memory-utilization 0.90` allocates `14.4 GiB` cleanly.

### Do I have to rewrite my existing HAMi Pod YAMLs or Helm templates?
No. Enable `webhook.enabled=true` when installing the `open-vgpu` Helm chart and keep your existing `nvidia.com/vgpu`, `nvidia.com/gpumem`, `nvidia.com/gpucores`, and `hami.io/node-scheduler-policy` fields unchanged.

### Does open-vgpu support multi-GPU pods with different VRAM limits per GPU?
Yes. `libopenvgpu.so` and the Kubernetes allocator support per-ordinal `CUDA_DEVICE_MEMORY_LIMIT_0` through `CUDA_DEVICE_MEMORY_LIMIT_15`, allowing a single container to mount `40 GiB` on ordinal `0` and `20 GiB` on ordinal `1` with NVLink and NUMA topology awareness.

### Does open-vgpu work on NVIDIA Blackwell GPUs without waiting for a CUDA SDK rebuild?
Yes. Because `shim/openvgpu.c` uses zero CUDA SDK headers and resolves driver entrypoints dynamically across all 3 lookup doors (`dlsym`, exported symbols, and `cuGetProcAddress/_v2`), the exact same ~600-LOC C11 binary works across Ampere, Ada, Hopper, and Blackwell (`CC 12.0`).
