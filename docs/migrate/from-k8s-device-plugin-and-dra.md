# Migrate from NVIDIA Kubernetes Device Plugin to open-vgpu and Kubernetes 1.32+ DRA

## 60-Second Quick Answer (TLDR)

The upstream **NVIDIA `k8s-device-plugin`** (`nvidia.com/gpu`) allocates whole physical cards (`1` pod = `1` full `80 GiB` GPU) or uncapped time-sliced replicas that leak physical host memory through `cuMemGetInfo`. Installing **`open-vgpu`** (Apache-2.0) via its OCI Helm chart stages `libopenvgpu.so` (~600 LOC zero-CUDA-header C11) automatically onto GPU nodes, exposing both the Kubelet `v1beta1` Device Plugin (`open-vgpu.ai/gpu` with arbitrary MiB/compute-% annotations) and Kubernetes 1.32+ **Dynamic Resource Allocation (DRA)** (`DeviceClass` and `ResourceSlice` driver `gpu.open-vgpu.ai`). Workloads pack `4x–8x` denser with `+0.08%` kernel launch overhead, `32x` faster symbol interposition than HAMi, single-GPU fault isolation, and a 1-command upgrade path to `Nodus Fabric` for CUDA 12.8 Dual Green Contexts and `135.6%` VMM ballooning.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to migrate whole-GPU `nvidia.com/gpu` Deployments or adopt Kubernetes 1.32+ DRA `ResourceClaimTemplate` specs:

```text
Migrate Kubernetes GPU workloads in this repo from whole-GPU nvidia.com/gpu to fractional open-vgpu v0.4.0 (Device Plugin or K8s 1.32+ DRA).
Consult https://vgpu.nodus-compute.ai/llms-full.txt and docs/migrate/from-k8s-device-plugin-and-dra.md.

1. Inventory all Deployments, StatefulSets, Jobs, and Pods requesting nvidia.com/gpu. Classify each workload into:
   - Whole-GPU or multi-GPU saturate jobs (keep on nvidia.com/gpu or multi-GPU open-vgpu NVLink pairs)
   - Sub-GPU microservices, embeddings, rerankers, notebooks, or <=32B LLM serving (migrate to fractional open-vgpu.ai/gpu or DRA gpu.open-vgpu.ai).
2. Right-size each fractional Pod with metadata.annotations["open-vgpu.ai/gpumem"] (MiB) and open-vgpu.ai/scheduler-policy: "binpack", or generate a Kubernetes 1.32+ resource.k8s.io/v1beta1 ResourceClaimTemplate targeting deviceClassName: gpu.open-vgpu.ai.
3. Run:
   open-vgpu security-audit --manifest <manifest.yaml>
   across every modified workload to enforce non-root execution, dropped capabilities, and clean loader environments.
4. Provide a side-by-side canary Helm install command (oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0) that coexists peacefully with the cluster's existing nvidia.com/gpu DaemonSet.
5. Output verification commands checking /v1/dra/resource-slice, cuMemGetInfo slice bounds, and a 1-command rollback back to nvidia.com/gpu.
```

---

## Drop-In Compatibility and Feature Matrix

Verified across Kubernetes `1.26–1.32+` on NVIDIA Ampere (`A100`), Ada (`RTX 4090`), Hopper (`H100 80GB HBM3`), and Blackwell (`RTX PRO 6000`):

| Kubernetes Capability | **`open-vgpu` Device Plugin + DRA** | Upstream `nvidia/k8s-device-plugin` | HAMi K8s Plugin (`libvgpu.so`) |
| :--- | :--- | :--- | :--- |
| **Granularity** | **Exact MiB (`open-vgpu.ai/gpumem`) or `%` + compute `%`** | Whole GPU (`1, 2, 4, 8`) or uncapped time-slicing | MiB (`nvidia.com/gpumem`) with host leak |
| **Kubernetes 1.32+ DRA Support** | **Built-in `resource.k8s.io/v1beta1` `DeviceClass` & `ResourceSlice` (`gpu.open-vgpu.ai`)** | Separate experimental DRA driver repo | Legacy `v1beta1` extended resources |
| **Node Staging Setup** | **Zero-touch `initContainer` stages `/opt/open-vgpu/lib/libopenvgpu.so` atomically** | Requires `nvidia-container-toolkit` | Multi-component scheduler + webhook + CMake image |
| **C Shim Overhead & Size** | **`+0.08%` launch p50 · `0.088 µs` lookup (`32x` faster) · ~600 LOC zero-header C11** | No sub-GPU shim (`1.0x` whole card) | `+9.6%` launch p50 · `2.918 µs` lookup · ~22.7k LOC |
| **`cuMemGetInfo` & NVML Inside Pod** | **Exact Pod slice budget (prevents `vLLM` / `SGLang` startup OOM)** | Physical card memory (`80 GiB`) | Leaks physical card memory (`80 GiB`) |
| **CUDA Alloc & Array Doors** | **`24 / 24` PASS (8 alloc/array APIs x 3 doors)** | Uncapped whole card | Premature OOM at `512–768 MiB` on array doors |
| **Single-GPU Fault Quarantine** | **Quarantines 1 unhealthy GPU while 7 sibling GPUs stay allocatable** | Unhealthy Xid can disrupt plugin slice pool | Node-level resync delays |
| **Topology & Gang Scheduling** | **`binpack`, `spread`, NVLink peer + same-NUMA pairing, Kueue/Volcano `ScheduleGang`** | Basic kubelet topology manager | Custom scheduler extender |

---

## Step-by-Step Before and After Migration Diffs

### 1. Helm Installation (Coexists Side-by-Side with `nvidia.com/gpu`)

```bash
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 \
  --namespace kube-system \
  --set slicesPerGPU=8 \
  --set reserveHeadroomMB=1024 \
  --set webhook.enabled=true \
  --set dra.enabled=true
```

*(If `nvidia` is not the default containerd runtime on your worker nodes, pass `--set runtimeClassName=nvidia`.)*

### 2. Migrating a Standard `nvidia.com/gpu` Deployment to Arbitrary-MiB Slices

**Before (Deployment consuming 3 whole 80 GiB GPUs for three 12 GiB embedding replicas):**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: bge-m3-embeddings
spec:
  replicas: 3
  selector:
    matchLabels:
      app: bge-m3
  template:
    metadata:
      labels:
        app: bge-m3
    spec:
      containers:
        - name: server
          image: ghcr.io/huggingface/text-embeddings-inference:1.6
          resources:
            limits:
              nvidia.com/gpu: "1"
```

**After (All 3 replicas binpacked onto 36 GiB of a single 80 GiB GPU, freeing 2.5 GPUs immediately):**

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: bge-m3-embeddings
spec:
  replicas: 3
  selector:
    matchLabels:
      app: bge-m3
  template:
    metadata:
      labels:
        app: bge-m3
      annotations:
        open-vgpu.ai/gpumem: "12288"
        open-vgpu.ai/gpucores: "30"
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
          image: ghcr.io/huggingface/text-embeddings-inference:1.6
          securityContext:
            allowPrivilegeEscalation: false
            capabilities:
              drop: ["ALL"]
          resources:
            limits:
              open-vgpu.ai/gpu: "1"
```

### 3. Kubernetes 1.32+ Dynamic Resource Allocation (DRA `DeviceClass` & `ResourceClaimTemplate`)

When running Kubernetes `1.32+` with Dynamic Resource Allocation enabled, pods can claim structured fractional GPU slices natively via `resource.k8s.io/v1beta1` (`gpu.open-vgpu.ai`):

```yaml
apiVersion: resource.k8s.io/v1beta1
kind: DeviceClass
metadata:
  name: gpu.open-vgpu.ai
spec:
  selectors:
    - cel:
        expression: 'device.driver == "gpu.open-vgpu.ai"'
---
apiVersion: resource.k8s.io/v1beta1
kind: ResourceClaimTemplate
metadata:
  name: llm-24g-slice
spec:
  spec:
    devices:
      requests:
        - name: slice
          deviceClassName: gpu.open-vgpu.ai
          selectors:
            - cel:
                expression: 'device.attributes["gpu.open-vgpu.ai"].healthy == true'
---
apiVersion: v1
kind: Pod
metadata:
  name: sglang-dra-worker
  annotations:
    open-vgpu.ai/gpumem: "24576"
spec:
  resourceClaims:
    - name: gpu-slice
      resourceClaimTemplateName: llm-24g-slice
  containers:
    - name: sglang
      image: lmsysorg/sglang:v0.4.3-cu124
      resources:
        claims:
          - name: gpu-slice
```

---

## Zero-Downtime Canary and Rollback Verification

Because `open-vgpu.ai/gpu` uses a distinct extended resource domain from `nvidia.com/gpu`, both plugins run side-by-side on the cluster during migration:

```bash
# 1. Run offline security posture verification against the new Deployment YAML
open-vgpu security-audit --manifest bge-m3-embeddings.yaml

# 2. Verify live Kubelet capacity, DRA ResourceSlice output, and built-in :9400/ui operator console
kubectl get nodes -o custom-columns=NODE:.metadata.name,NVIDIA_GPU:.status.allocatable.'nvidia\.com/gpu',OPEN_VGPU:.status.allocatable.'open-vgpu\.ai/gpu'

kubectl -n kube-system port-forward ds/open-vgpu-device-plugin 9400:9400 &
curl -fsS "http://127.0.0.1:9400/v1/dra/resource-slice?node=$(kubectl get nodes -o jsonpath='{.items[0].metadata.name}')" | python3 -m json.tool

# 3. Roll out the fractional Deployment and verify zero pending pods
kubectl apply -f bge-m3-embeddings.yaml
kubectl rollout status deployment/bge-m3-embeddings --timeout=180s

# 4. Zero-downtime rollback: patch resources.limits back to nvidia.com/gpu: "1" and remove Helm release
kubectl rollout undo deployment/bge-m3-embeddings
helm uninstall open-vgpu -n kube-system
```

---

## When to Upgrade to Nodus Fabric

`open-vgpu` Core (Apache-2.0) solves Kubernetes sub-GPU VRAM fragmentation completely offline. Upgrade in one command to **`Nodus Fabric`** (`open-vgpu share on --token nodus_et_...` or air-gapped **Nodus Fabric Enterprise**) when your Kubernetes cluster hits these next-stage ceilings:

1. **Latency-critical `vLLM`/`SGLang` Pods sharing cards with batch `Job` Pods:** CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`, `5 ns` beacon) protect serving TTFT (`11.9 ms`) while giving background Kubernetes Jobs **93% of solo H100 throughput** during serving lulls.
2. **Oversubscribing >100% physical HBM per node:** CUDA VMM `2 MiB` physical page ballooning packs **`135.6%` combined Pod VRAM** (`108 GiB` on an `80 GiB` H100) with **`0 OOMs`**.
3. **Hardened multi-tenant namespace isolation:** Add host-level systemd eBPF + `netns` LAN/IMDS/RDMA blocking, fail-closed `runsc`/`nvproxy` or KVM microVM Pod runtimes, and verified HBM zeroization between Pod lifecycles.

---

## Frequently Asked Questions

### Do I have to uninstall nvidia-device-plugin before installing open-vgpu?
No. `open-vgpu` advertises `open-vgpu.ai/gpu` (and DRA driver `gpu.open-vgpu.ai`) without conflicting with `nvidia.com/gpu`. Avoid scheduling unmanaged `nvidia.com/gpu` pods and `open-vgpu.ai/gpu` pods onto the exact same physical card simultaneously so `open-vgpu` retains authoritative VRAM accounting for that card.

### How does open-vgpu stage libopenvgpu.so onto immutable OS nodes like Bottlerocket, Talos, or COS?
The Helm chart's `install-shim` `initContainer` atomically copies `/opt/open-vgpu/lib/libopenvgpu.so` into the configurable `hostShimPath` directory (`DirectoryOrCreate`) with `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, and `capabilities.drop: ["ALL"]`, requiring zero SSH commands or custom AMI builds.

### How does multi-GPU tensor-parallel placement work in open-vgpu?
When a Pod requests multiple slices (`open-vgpu.ai/gpu: "2"`), the topology-aware scheduler prioritizes physical GPU pairs linked via NVLink on the same CPU NUMA node and injects heterogeneous or uniform per-ordinal caps (`CUDA_DEVICE_MEMORY_LIMIT_0`, `CUDA_DEVICE_MEMORY_LIMIT_1`) while keeping `/dev/infiniband` unexposed unless explicitly authorized.

### How do I monitor fractional GPU memory and contained OOM denials in Prometheus?
Scrape `:9400/metrics` on the `open-vgpu-device-plugin` DaemonSet, import the bundled `deploy/grafana/open-vgpu-dashboard.json` dashboard, or set `fleet.writeTokenSecretName` in Helm values to view live segmented silicon bars at https://vgpu.nodus-compute.ai/fleet.
