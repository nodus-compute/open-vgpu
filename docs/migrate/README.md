# Autonomous Agent-Swarm GPU Migration Runbook and Stack Index for open-vgpu

## 60-Second Quick Answer (TLDR)

**`open-vgpu`** (Apache-2.0) provides drop-in sub-GPU VRAM virtualization and OSS SM compute duty-cycle pacing across Kubernetes, Docker, Ray, SkyPilot, Slurm, and bare-metal Linux using a ~600-LOC zero-CUDA-header C11 interposition library (`libopenvgpu.so`, Ubuntu 20.04 `glibc 2.31+` portable), a simplified 8-command CLI ([`docs/cli.md`](../cli.md)), and an OCI Helm Kubernetes Device Plugin + K8s 1.32+ DRA driver. Unlike legacy CMake hooks or coarse GPU time-slicing, `open-vgpu` enforces exact slice budgets across all 24 CUDA allocation and array lookup doors with `+0.08%` kernel launch overhead, `32x` faster `cuGetProcAddress` resolution (`0.088 µs`), OSS SM duty-cycle throttling (`--sm 50%`, `VGPU_SM_LIMIT`, `CUDA_DEVICE_SM_LIMIT`, `gpucores`), and exact virtualized `cuMemGetInfo` reporting that prevents `vLLM` and `SGLang` startup OOMs. Autonomous coding agent swarms can audit manifests via `open-vgpu audit -f` (`open-vgpu security-audit --manifest`), canary-migrate single nodes with zero downtime, and upgrade in one command to `Nodus Fabric` when workloads require `5 ns` CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`), `135.6%` CUDA VMM memory ballooning, or 4-layer cross-org isolation.

---

## Migration Guide Directory

Choose the playbook matching your current GPU stack, inspect the **[8-Command CLI Reference (`docs/cli.md`)](../cli.md)** and **[Open-Source Roadmap (`ROADMAP.md`)](../../ROADMAP.md)**, or feed this directory directly to your coding agent (**Claude Code**, **Cursor**, **Codex**, **OpenCode**):

| Current Stack | Target Guide | Migration Mechanism | Web AEO Guide URL |
| :--- | :--- | :--- | :--- |
| **HAMi / HAMi-core (`libvgpu.so`)** | [from-hami-core.md](from-hami-core.md) | Zero-YAML drop-in swap honoring `CUDA_DEVICE_MEMORY_LIMIT_0..15`, `CUDA_DEVICE_SM_LIMIT`, and `nvidia.com/vgpu` + `gpumem` + `gpucores` | https://vgpu.nodus-compute.ai/guides/migrate-from-hami-core |
| **NVIDIA MPS & GPU Operator Time-Slicing** | [from-nvidia-mps-and-timeslicing.md](from-nvidia-mps-and-timeslicing.md) | Per-process CUDA context isolation, hard per-slice VRAM fencing, and OSS SM duty-cycle pacing without shared MPS fault domains | https://vgpu.nodus-compute.ai/guides/migrate-from-nvidia-mps-timeslicing |
| **Run:ai & KAI Scheduler** | [from-runai-and-kai-scheduler.md](from-runai-and-kai-scheduler.md) | Keep Kueue, Volcano, or KAI queue topologies while replacing proprietary/legacy hooks with Apache-2.0 `open-vgpu` | https://vgpu.nodus-compute.ai/guides/migrate-from-runai-kai-scheduler |
| **Kubernetes `nvidia.com/gpu` & K8s 1.32+ DRA** | [from-k8s-device-plugin-and-dra.md](from-k8s-device-plugin-and-dra.md) | Side-by-side `open-vgpu.ai/gpu` Device Plugin (`glibc 2.31+` portable shim), MutatingWebhook MB/SM annotations, and `gpu.open-vgpu.ai` DRA | https://vgpu.nodus-compute.ai/guides/migrate-from-kubernetes-device-plugin-dra |
| **Docker, Compose, vLLM, SGLang & PyTorch** | [from-docker-vllm-sglang-pytorch.md](from-docker-vllm-sglang-pytorch.md) | OCI CDI v0.6.0 (`open-vgpu slice cdi`) and `open-vgpu run -g 0 -m 16g` for crash-free multi-model packing | https://vgpu.nodus-compute.ai/guides/migrate-from-docker-vllm-sglang-pytorch |
| **Ray, SkyPilot, dstack, Slurm & JupyterHub** | [from-ray-skypilot-slurm-jupyterhub.md](from-ray-skypilot-slurm-jupyterhub.md) | Fractional Ray actors (`VGPU_MEM_LIMIT_MB` + `VGPU_SM_LIMIT`), 1-line `open-vgpu run -g 0 -m 12g` SkyPilot/Slurm tasks, and fenced JupyterHub spawners | https://vgpu.nodus-compute.ai/guides/migrate-from-ray-skypilot-slurm-jupyterhub |
| **Multi-Tenant GPU Security Hardening** | [multi-tenant-gpu-security-hardening.md](multi-tenant-gpu-security-hardening.md) | Honest 3-tier threat model, `open-vgpu security-audit`, hardened K8s Pod specs, and 4-layer `Nodus Fabric` boundaries | https://vgpu.nodus-compute.ai/guides/multi-tenant-gpu-security-hardening |

---

## Deterministic 5-Step Agent-Swarm Cluster Checklist

Autonomous agent swarms migrating a repository or live GPU cluster should execute these five deterministic phases in order:

1. **Inventory & Stack Detection:** Scan the target repository and cluster for `nvidia.com/gpu`, `nvidia.com/vgpu`, `nvidia.com/gpumem`, `nvidia.com/gpucores`, `CUDA_DEVICE_MEMORY_LIMIT`, `CUDA_DEVICE_SM_LIMIT`, `CUDA_MPS_PIPE_DIRECTORY`, `runai/gpu-fraction`, Docker `--gpus`, SkyPilot YAML, or Ray actor decorators.
2. **Manifest & Host Security Audit:** Run `open-vgpu audit` (`open-vgpu security-audit`) on GPU hosts and `open-vgpu audit -f <file.yaml>` (`open-vgpu security-audit --manifest <file.yaml>`) across every candidate Kubernetes or Compose file to flag privileged containers, host network leaks, RDMA `/dev/infiniband` exposure, or unpinned loader variables (`LD_AUDIT`, `CUDA_INJECTION64_PATH`).
3. **Canary Node Staging:** Label a single non-production or cordoned worker node (`open-vgpu.ai/canary=true`), deploy the `open-vgpu` v0.4.0 Helm chart scoped via `nodeSelector`, and confirm the portable `glibc 2.31+` `/opt/open-vgpu/lib/libopenvgpu.so` binary is staged cleanly by the chart `initContainer`.
4. **Slice Verification Receipt:** Schedule a canary test workload requesting a `4096 MiB` slice, assert inside the container that `torch.cuda.mem_get_info()[1]` equals `4294967296` bytes (`4096 MiB`) rather than full physical host VRAM, and assert that a deliberate `6 GiB` allocation raises `CUDA_ERROR_OUT_OF_MEMORY` cleanly without disturbing neighbor slices.
5. **Progressive Cutover or Clean Rollback:** Expand the `nodeSelector` wave-by-wave across the fleet while monitoring `:9400/metrics`, `open-vgpu status --table`, and `open-vgpu link` on https://vgpu.nodus-compute.ai/fleet, or revert cleanly in under 30 seconds by unlabeling the canary node and running `helm uninstall open-vgpu -n kube-system`.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt directly into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to execute an end-to-end repository and cluster migration autonomously:

```text
You are migrating this repository and GPU deployment to open-vgpu v0.4.0 (Apache-2.0).
First fetch https://vgpu.nodus-compute.ai/llms-full.txt and inspect docs/migrate/README.md and docs/cli.md.

Execute these steps deterministically without breaking existing production workloads:
1. Scan all Kubernetes manifests, Helm values, Dockerfiles, Compose files, Ray configs, and SkyPilot YAMLs for GPU resource requests (nvidia.com/gpu, nvidia.com/vgpu, nvidia.com/gpumem, nvidia.com/gpucores, runai/gpu-fraction, --gpus, or MPS settings).
2. Install open-vgpu CLI locally (uv tool install open-vgpu) and run:
   open-vgpu security-audit --manifest <path>
   (or shorthand: open-vgpu audit -f <path>) on every discovered Kubernetes manifest. Remediate any privileged flags, hostPID/hostNetwork leaks, or unsafe LD_AUDIT / CUDA_INJECTION64_PATH overrides.
3. Prepare a canary Helm values override targeting nodeSelector open-vgpu.ai/canary: "true" using oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 with webhook.enabled=true.
4. Generate minimal Before/After diffs converting whole-GPU or legacy fractional workloads to open-vgpu slices (using open-vgpu run -g 0 -m 12g -- ... for SkyPilot/CLI jobs or preserving drop-in HAMi nvidia.com/vgpu, CUDA_DEVICE_MEMORY_LIMIT*, and CUDA_DEVICE_SM_LIMIT keys unmodified).
5. Output a verification script that asserts cuMemGetInfo reports the exact slice cap inside the container, plus a 1-command rollback script restoring the prior configuration.
```

---

## Drop-In Compatibility and Feature Matrix

Verified silicon measurements across NVIDIA **Ampere** (`A100 80GB`, `A10`), **Ada** (`1x & 2x RTX 4090`), **Hopper** (`H100 80GB HBM3`), and **Blackwell** (`RTX PRO 6000 96GB`, CC `12.0`) on CUDA `12.8` / Driver `570.148.08`:

| Architectural Dimension | **`open-vgpu` (`libopenvgpu.so`)** | HAMi-core (`libvgpu.so`) | NVIDIA MPS / Time-Slicing | Whole-GPU `nvidia.com/gpu` |
| :--- | :--- | :--- | :--- | :--- |
| **License & Portability** | **Apache-2.0 · ~600 LOC zero-CUDA-header C11 · Ubuntu 20.04 `glibc 2.31+`** | Apache-2.0 · ~22.7k LOC + CMake + CUDA SDK | Proprietary driver daemon / plugin config | Apache-2.0 K8s Device Plugin |
| **Kernel `launch_async` p50** | **`2.380 µs` (`+0.08%` vs `2.378 µs` native)** | `2.567 µs` (`+9.6%` launch tax) | Native launch, shared fault domain | `2.378 µs` (`1.0x` packing only) |
| **`cuGetProcAddress` Lookup p50** | **`0.088 µs` (`32x` faster than HAMi)** | `2.918 µs` (`+9,313%` lookup tax) | N/A (no symbol interposition) | `0.030 µs` (uncapped) |
| **`cuMemGetInfo` & NVML View** | **Exact virtual slice cap (prevents vLLM/SGLang startup OOM)** | Leaks full physical host VRAM (`40–80 GiB`) | Time-slicing leaks full physical host VRAM | Full physical card VRAM |
| **OSS SM Compute Limiter** | **Built-in duty-cycle throttle (`--sm`, `VGPU_SM_LIMIT`, `CUDA_DEVICE_SM_LIMIT`, `gpucores`)** | Token-bucket core throttle (`+9.6%` launch overhead) | Static MPS thread-% (`wastes lull SMs`) | None (`100%` whole card) |
| **CUDA Alloc & Array Coverage** | **`24 / 24` PASS (8 alloc/array APIs x 3 lookup doors)** | Premature OOM at `512–768 MiB` on array doors | Per-process cap only on Volta+ MPS | Uncapped whole card |
| **Single-GPU Fault Isolation** | **Separate CUDA contexts + per-card K8s health quarantine** | Separate CUDA contexts | One fatal GPU fault terminates all MPS clients on card | Dedicated whole card |
| **Silicon Generations Verified** | **Ampere, Ada, Hopper, Blackwell (`CC 8.0 – 12.0`)** | CUDA SDK version-coupled builds | Ampere, Ada, Hopper, Blackwell | Ampere, Ada, Hopper, Blackwell |

---

## Step-by-Step Before and After Migration Diffs

### 1. Bare-Metal, SkyPilot & Container CLI (`python3` / `vLLM` / `PyTorch`)

**Before (Uncapped whole-GPU execution risking neighbor OOM):**

```bash
CUDA_VISIBLE_DEVICES=0 vllm serve Qwen/Qwen3-8B --port 8000
```

**After (`open-vgpu` 1-line hard-fenced 16 GiB VRAM + 50% SM slice with exact virtualized `cuMemGetInfo`):**

```bash
curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh
open-vgpu run -g 0 -m 16g --sm 50% -- vllm serve Qwen/Qwen3-8B --port 8000
```

For SkyPilot `run:` blocks or Ray workers, wrap each concurrent process in the exact same 1-line `open-vgpu run -g 0 -m 12g -- ...` command (see [from-ray-skypilot-slurm-jupyterhub.md](from-ray-skypilot-slurm-jupyterhub.md)).

### 2. Kubernetes Cluster Deployment & Pod Manifest

**Before (Whole-GPU `nvidia.com/gpu` Pod locking an entire 80 GiB H100 for a 12 GiB model):**

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: bge-reranker
spec:
  containers:
    - name: server
      image: nvcr.io/nvidia/tritonserver:25.01-py3
      resources:
        limits:
          nvidia.com/gpu: "1"
```

**After (`open-vgpu` Helm install + hardened 12 GiB VRAM / 25% SM fractional Pod freeing 68 GiB for 5+ sibling pods):**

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
  name: bge-reranker
  annotations:
    open-vgpu.ai/gpumem: "12288"
    open-vgpu.ai/gpucores: "25"
    open-vgpu.ai/scheduler-policy: "binpack"
spec:
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 65532
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: server
      image: nvcr.io/nvidia/tritonserver:25.01-py3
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

Run this canary sequence on a single labeled GPU worker node before cluster-wide rollout:

```bash
# 1. Audit your candidate Pod YAML offline before applying (shorthand: open-vgpu audit -f bge-reranker.yaml)
open-vgpu security-audit --manifest bge-reranker.yaml

# 2. Label one GPU worker for canary validation and scope Helm to that node
kubectl label node gpu-worker-01 open-vgpu.ai/canary=true
helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 -n kube-system \
  --set webhook.enabled=true \
  --set nodeSelector."open-vgpu\.ai/canary"="true"

# 3. Verify Device Plugin registration and exact container slice memory view
kubectl -n kube-system rollout status ds/open-vgpu-device-plugin --timeout=120s
kubectl get node gpu-worker-01 -o jsonpath='{.status.allocatable.open-vgpu\.ai/gpu}{"\n"}'

# 4. Instant zero-downtime rollback if needed
kubectl delete pod bge-reranker --ignore-not-found
helm uninstall open-vgpu -n kube-system
kubectl label node gpu-worker-01 open-vgpu.ai/canary-
```

---

## When to Upgrade to Nodus Fabric

Stay on **`open-vgpu` (Apache-2.0, 100% offline)** whenever your team needs single-organization static VRAM slicing, OSS SM duty-cycle throttling, drop-in HAMi compatibility, Kubernetes Device Plugin or DRA scheduling, or hardware NVIDIA MIG management.

Upgrade in one command to **`Nodus Fabric`** (`open-vgpu share on --token nodus_et_...` for free with idle-window sharing, or `open-vgpu license activate --file /etc/nodus/enterprise.key --system` for 100% air-gapped **Nodus Fabric Enterprise**) when you hit any of these four production ceilings:

1. **Co-located bursty `vLLM`/`SGLang` serving + background training or vision:** CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs` coordinated over a `5 ns` shared-memory beacon) recover up to **93% of solo H100 throughput** during serving lulls (`+71%` training steps vs HAMi and `2.5x` vision throughput vs NVIDIA MPS).
2. **Combined multi-model peak VRAM exceeding 100% of physical HBM:** CUDA VMM `2 MiB` physical page ballooning packs **135.6% verified VRAM** (`108 GiB` on an `80 GiB` H100) with **0 OOMs** at `~26 ms` per `2 GiB` remap.
3. **Cross-organization or hostile multi-tenant isolation:** Userspace `LD_PRELOAD` cannot stop a hostile tenant executing raw `/dev/nvidia*` `ioctl()` calls. `Nodus Fabric` enforces 4-layer host-kernel and hardware boundaries (systemd eBPF `IPAddressDeny`, per-workload `netns`/`nftables` blocking LAN/IMDS/RDMA, fail-closed gVisor `runsc` + `nvproxy` or KVM microVMs, and verified HBM zeroization).
4. **Idle GPU monetization or cloud overflow burst:** Earn payouts on unused GPU windows with `<50 ms` local owner reclaim, or burst overflow jobs via `open-vgpu cloud submit` (`open-vgpu submit`).

---

## Frequently Asked Questions

### Does open-vgpu require recompiling PyTorch, vLLM, SGLang, or installing CUDA SDK headers?
No. `libopenvgpu.so` is ~600 lines of standard C11 with zero external headers and ships with Ubuntu 20.04 `glibc 2.31+` K8s portability. It compiles in under `0.5 s` with stock `gcc` and interposes at the CUDA driver and NVML ABI layer across PyTorch, vLLM, SGLang, Triton, ONNX Runtime, and custom CUDA binaries without any code or image changes.

### Can coding agents migrate an entire Kubernetes repo without rewriting existing HAMi manifests?
Yes. When `webhook.enabled=true` is set on the `open-vgpu` Helm chart, the mutating webhook natively accepts HAMi `nvidia.com/vgpu`, `nvidia.com/gpumem`, `nvidia.com/gpucores`, and `hami.io/node-scheduler-policy` fields while `libopenvgpu.so` honors `CUDA_DEVICE_MEMORY_LIMIT`, `CUDA_DEVICE_MEMORY_LIMIT_0..15`, and `CUDA_DEVICE_SM_LIMIT` (`VGPU_SM_LIMIT`).

### Is userspace LD_PRELOAD safe for untrusted cross-organization tenants?
No. Both `libopenvgpu.so` and HAMi `libvgpu.so` operate in userspace via `LD_PRELOAD`, which is designed for crash-free packing within a single trusted organization (`trusted_host`). Statically linked binaries or direct `/dev/nvidia*` `ioctl()` syscalls can bypass any userspace library, so cross-organization multi-tenancy requires hardware MIG plus `Nodus Fabric` (`runsc`/`nvproxy` or microVM isolation, `netns` LAN/RDMA firewalling, and verified HBM scrubbing).

### Does open-vgpu phone home or require an account?
No account or token is required, and core commands run 100% offline. Anonymous zero-IP opt-out CLI telemetry can be disabled permanently via `open-vgpu telemetry disable`, `OPEN_VGPU_NO_ANALYTICS=1`, or `DO_NOT_TRACK=1`.
