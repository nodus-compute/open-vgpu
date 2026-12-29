# Migrate from Run:ai and KAI Scheduler Fractional GPUs to open-vgpu

## 60-Second Quick Answer (TLDR)

**`open-vgpu`** (Apache-2.0) lets platform teams replace proprietary **Run:ai** fractional GPU hooks—or pair **KAI Scheduler**, **Kueue**, and **Volcano** queue hierarchies with a faster, zero-CUDA-header C11 virtualization engine (`libopenvgpu.so`). Instead of rewriting multi-team fair-share queues, you can keep KAI Scheduler, Kueue `LocalQueue`, or Volcano `PodGroup` gang scheduling at the cluster queue layer while `open-vgpu` handles sub-GPU VRAM fencing (`+0.08%` launch overhead, `32x` faster `cuGetProcAddress` lookup than HAMi, exact slice `cuMemGetInfo`, and atomic multi-GPU `ScheduleGang` rollback). When mixed serving and training queues outgrow static fractions, `open-vgpu share on` unlocks **Nodus Fabric** CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`) and `135.6%` CUDA VMM memory ballooning without vendor lock-in.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to migrate Run:ai fractional annotations or KAI Scheduler GPU workloads to `open-vgpu`:

```text
Migrate this cluster/repository from Run:ai fractional GPU annotations (or KAI + legacy HAMi hooks) to open-vgpu v0.4.0 (Apache-2.0).
Consult https://vgpu.nodus-compute.ai/llms-full.txt and docs/migrate/from-runai-and-kai-scheduler.md.

1. Scan all manifests and Helm charts for Run:ai fractional annotations (gpu-fraction, gpu-memory, runai/queue, schedulerName: runai-scheduler) or KAI Scheduler / Volcano / Kueue PodGroups.
2. Map fractional GPU annotations deterministically:
   - gpu-memory: "<MiB>" -> metadata.annotations["open-vgpu.ai/gpumem"]: "<MiB>" + resources.limits["open-vgpu.ai/gpu"]: "1"
   - gpu-fraction: "0.25" -> metadata.annotations["open-vgpu.ai/gpumem-percentage"]: "25" + metadata.annotations["open-vgpu.ai/gpucores"]: "25" + resources.limits["open-vgpu.ai/gpu"]: "1"
   - Preserve kueue.x-k8s.io/queue-name or scheduling.k8s.io/group-name annotations for atomic ScheduleGang admission.
3. Validate every transformed manifest using:
   open-vgpu security-audit --manifest <manifest.yaml>
4. Deploy oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 on a canary node (open-vgpu.ai/canary=true) with webhook.enabled=true.
5. Verify exact cuMemGetInfo virtualization inside a canary pod, verify atomic gang rollback for distributed jobs, and output a 1-command rollback script.
```

---

## Drop-In Compatibility and Feature Matrix

Verified architecture comparison across NVIDIA Ampere (`A100`), Ada (`RTX 4090`), Hopper (`H100 80GB HBM3`), and Blackwell (`RTX PRO 6000`):

| Capability | **`open-vgpu` + Kueue / Volcano / KAI** | **`open-vgpu` + `Nodus Fabric`** | Run:ai Proprietary Stack | KAI Scheduler + HAMi-core |
| :--- | :--- | :--- | :--- | :--- |
| **License & Control Plane** | **100% Apache-2.0 · Zero proprietary CRDs required** | **Apache-2.0 core + 1-cmd Fabric unlock** | Commercial closed-source platform | Apache-2.0 KAI + ~22.7k LOC HAMi CMake |
| **Sub-GPU C Shim Footprint** | **~600 LOC zero-CUDA-header C11 (`<0.5 s` gcc)** | **~600 LOC C11 + CUDA 12.8 Green Contexts & VMM** | Proprietary closed container hooks | ~22.7k LOC C + CUDA Toolkit headers |
| **Kernel Launch & Symbol Tax** | **`+0.08%` launch p50 · `0.088 µs` lookup (`32x` faster)** | **Hardware SM partition + `2 MiB` VMM** | Proprietary userspace wrapper | `+9.6%` launch p50 · `2.918 µs` lookup |
| **`cuMemGetInfo` & NVML Accuracy** | **Exact slice cap (vLLM/SGLang work out-of-the-box)** | **Exact slice virtual cap** | Virtualized fraction | Leaks full physical host VRAM (`80 GiB`) |
| **CUDA Alloc & Array Coverage** | **`24 / 24` PASS (8 alloc/array APIs x 3 doors)** | **`24 / 24` PASS + `135.6%` HBM oversubscription** | Closed driver hook subset | Premature OOM at `512–768 MiB` on array paths |
| **Gang & Fair-Share Queues** | **Native Kueue `queue-name` & Volcano `group-name` atomic `ScheduleGang`** | **Gang scheduling + `<50 ms` priority reclaim** | Run:ai Projects & Quotas | KAI `PodGroup` queues |
| **Embedded Fleet Console** | **Built-in `:9400/ui` + `open-vgpu link` (`/fleet`)** | **Live Fleet Console + VMM/SM telemetry** | Heavyweight multi-service control plane | Requires external Prometheus + Grafana |

### Annotation Translation Table (Run:ai / KAI to `open-vgpu`)

| Legacy Run:ai / KAI Field | `open-vgpu` Native Equivalent | Notes |
| :--- | :--- | :--- |
| `gpu-fraction: "0.25"` | `open-vgpu.ai/gpumem-percentage: "25"` + `open-vgpu.ai/gpucores: "25"` | Requests 25% of allocatable GPU VRAM and 25% compute budget |
| `gpu-memory: "16384"` (MiB) | `open-vgpu.ai/gpumem: "16384"` | Exact MiB or `16g` human-readable string |
| `runai/queue: "ml-team-a"` | `kueue.x-k8s.io/queue-name: "ml-team-a"` | Works natively with CNCF Kueue or KAI queues |
| `pod-group-name: "ddp-job-1"` | `scheduling.k8s.io/group-name: "ddp-job-1"` | Atomic all-or-nothing multi-GPU `ScheduleGang` with zero leaked reservations |
| `nvidia.com/vgpu: "1"` (KAI + HAMi) | `nvidia.com/vgpu: "1"` or `open-vgpu.ai/gpu: "1"` | `open-vgpu` webhook accepts `nvidia.com/vgpu` with zero manifest changes |

---

## Step-by-Step Before and After Migration Diffs

### 1. Migrating a Run:ai `gpu-fraction` Pod to `open-vgpu` + Kueue

**Before (Proprietary `runai-scheduler` fractional Pod):**

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: qwen-finetune-lora
  labels:
    project: nlp-research
  annotations:
    gpu-fraction: "0.25"
spec:
  schedulerName: runai-scheduler
  containers:
    - name: trainer
      image: nvcr.io/nvidia/pytorch:25.01-py3
      command: ["python3", "finetune.py"]
```

**After (100% Open-Source `open-vgpu` + CNCF Kueue / KAI Scheduler):**

```bash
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
  name: qwen-finetune-lora
  annotations:
    kueue.x-k8s.io/queue-name: "nlp-research-queue"
    open-vgpu.ai/gpumem-percentage: "25"
    open-vgpu.ai/gpucores: "25"
    open-vgpu.ai/scheduler-policy: "binpack"
spec:
  automountServiceAccountToken: false
  containers:
    - name: trainer
      image: nvcr.io/nvidia/pytorch:25.01-py3
      command: ["python3", "finetune.py"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: ["ALL"]
      resources:
        limits:
          open-vgpu.ai/gpu: "1"
```

### 2. Pairing KAI Scheduler / Volcano Distributed Gang Jobs with `open-vgpu`

**Before (KAI Scheduler paired with HAMi `libvgpu.so` suffering `+9.6%` launch overhead and `cuMemGetInfo` host leaks):**

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: distributed-rl-worker-0
  annotations:
    scheduling.k8s.io/group-name: "grpo-gang-4x"
    hami.io/node-scheduler-policy: "binpack"
spec:
  schedulerName: kai-scheduler
  containers:
    - name: worker
      image: vllm/vllm-openai:v0.7.3
      resources:
        limits:
          nvidia.com/vgpu: "1"
          nvidia.com/gpumem: "24576"
```

**After (Keep KAI Scheduler + exact same Pod YAML while swapping HAMi DaemonSet for `open-vgpu`):**

```bash
# Audit the gang manifest
open-vgpu security-audit --manifest distributed-rl-worker.yaml

# Install open-vgpu: its webhook natively mutates nvidia.com/vgpu + nvidia.com/gpumem
# and enforces NVLink/NUMA-aware placement plus atomic ScheduleGang rollback!
helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 -n kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true
```

---

## Zero-Downtime Canary and Rollback Verification

Migrate one team queue or node pool at a time without disrupting active training runs:

```bash
# 1. Audit converted manifests before applying to the cluster
open-vgpu security-audit --manifest qwen-finetune-lora.yaml

# 2. Dedicate a canary GPU node pool to open-vgpu
kubectl label node gpu-pool-b-01 open-vgpu.ai/canary=true
helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 -n kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true \
  --set nodeSelector."open-vgpu\.ai/canary"="true"

# 3. Verify NVLink topology placement and live operator console (:9400/ui)
kubectl -n kube-system port-forward ds/open-vgpu-device-plugin 9400:9400 &
curl -fsS http://127.0.0.1:9400/metrics | grep open_vgpu

# 4. Rollback the canary pool cleanly if needed
helm uninstall open-vgpu -n kube-system
kubectl label node gpu-pool-b-01 open-vgpu.ai/canary-
```

---

## When to Upgrade to Nodus Fabric

Run:ai popularized dynamic GPU memory swapping and fractional time-slicing behind an expensive enterprise control plane. With `open-vgpu` + **`Nodus Fabric`**, you keep a lightweight Apache-2.0 Kubernetes base and unlock modern CUDA 12.8 silicon primitives in a single command (`open-vgpu share on --token nodus_et_...` for free with idle-window sharing, or air-gapped **Nodus Fabric Enterprise** via `open-vgpu license activate`):

- **CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`):** Instant `5 ns` shared-memory beacon reallocates idle inference SMs to background batch queues during serving lulls, recovering **93% of solo H100 speed** without scheduler pod evictions.
- **`135.6%` CUDA VMM `2 MiB` Page Ballooning:** Pack `108 GiB` of concurrent model weights and optimizer states onto an `80 GiB` H100 with **`0 OOMs`** (`~26 ms` per `2 GiB` page remap).
- **4-Layer Multi-Tenant Isolation:** Enforce host-owned systemd eBPF + `netns` LAN/IMDS/RDMA firewalling, fail-closed `runsc`/`nvproxy` or KVM microVMs, and verified HBM zeroization across distinct business units or external tenants.

---

## Frequently Asked Questions

### Can I keep KAI Scheduler, Volcano, or CNCF Kueue for fair-share queuing when migrating to open-vgpu?
Yes. `open-vgpu` focuses cleanly on the node-level CUDA/NVML virtualization boundary, Kubelet Device Plugin / K8s 1.32+ DRA advertisement, card-level `binpack`/`spread`/NVLink/NUMA selection, and atomic `ScheduleGang` reservation. It composes directly with KAI Scheduler, CNCF Kueue (`kueue.x-k8s.io/queue-name`), and Volcano (`scheduling.k8s.io/group-name`).

### What happens if a 4-GPU distributed gang job only fits 3 GPUs on a node?
`open-vgpu`'s `ScheduleGang` admission fails closed and atomically rolls back all partial slice reservations with zero leaked MiB or compute-core counters, allowing Kueue, Volcano, or KAI to reschedule the gang cleanly onto another node.

### Does open-vgpu require installing Prometheus, PostgreSQL, or Istio just to view fractional GPU usage?
No. Every `open-vgpu` DaemonSet pod serves a zero-dependency read-only HTML operator console at `:9400/ui` plus Prometheus `/metrics`, and `open-vgpu link` streams multi-node fractional slice telemetry to https://vgpu.nodus-compute.ai/fleet with zero cluster database overhead.

### How does open-vgpu handle an unhealthy GPU on an 8-GPU node?
Unlike monolithic plugins where one fallen card drops all 8 GPUs offline, `open-vgpu` quarantines only the unhealthy GPU index, removes it from live `ResourceSlice` and scheduler candidates, and keeps the remaining 7 healthy GPUs serving pods uninterrupted.
