<div align="center">

<a href="https://data-center.nodus-compute.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/header-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/header-light.svg" />
    <img alt="open-vgpu" src="docs/assets/readme/header-light.svg" width="440" />
  </picture>
</a>

<h3 align="center">
  Sub-GPU virtualization and fractional memory scheduling for AI workloads
</h3>

<p align="center">
  <a href="https://github.com/nodus-compute/open-vgpu/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nodus-compute/open-vgpu/ci.yml?branch=main&label=CI&color=10b981&logo=githubactions&logoColor=white" /></a>
  <a href="https://github.com/nodus-compute/open-vgpu/releases"><img alt="Release" src="https://img.shields.io/github/v/release/nodus-compute/open-vgpu?color=06b6d4&label=release&logo=github" /></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache%202.0-6366f1" /></a>
  <a href="docs/support-matrix.md"><img alt="NVIDIA GPUs" src="https://img.shields.io/badge/NVIDIA-Ampere%20%7C%20Ada%20%7C%20Hopper%20%7C%20Blackwell-76b900?logo=nvidia&logoColor=white" /></a>
  <a href="charts/open-vgpu/Chart.yaml"><img alt="Kubernetes" src="https://img.shields.io/badge/Kubernetes-Device%20Plugin%20%7C%20DRA%20%7C%20Helm-326ce5?logo=kubernetes&logoColor=white" /></a>
</p>

<p align="center">
  <a href="#quickstart"><b>Quickstart</b></a> ·
  <a href="#kubernetes--helm"><b>Kubernetes &amp; DRA</b></a> ·
  <a href="#benchmarks"><b>Benchmarks</b></a> ·
  <a href="#drop-in-hami-migration"><b>HAMi Migration</b></a> ·
  <a href="#open-vgpu-vs-nodus-fabric"><b>Nodus Fabric</b></a> ·
  <a href="https://research.nodus-compute.ai"><b>Research</b></a>
</p>

<img src="docs/assets/readme/cli-demo.svg" alt="open-vgpu CLI slice run, Helm install, and Nodus Fabric unlock" width="880" />

</div>

---

**`open-vgpu`** slices any NVIDIA GPU into exact, isolated VRAM partitions across PyTorch, vLLM, SGLang, Triton, and raw CUDA workloads on **Kubernetes**, **Docker**, or **bare-metal Linux** — with zero CUDA SDK headers and zero application changes.

**AI teams** run multiple training, vision, and LLM serving jobs side by side on the GPUs they already own without OOM collisions. **Infra teams** get a drop-in Kubernetes Device Plugin, K8s 1.32+ DRA driver, MutatingWebhook, Kueue/Volcano gang scheduler, hardware MIG manager, and Prometheus/Grafana metrics under **Apache-2.0**.

:fire: **Highlights**
- **[v0.3.2] Full Kubernetes stack**: Kubelet `v1beta1` gRPC Device Plugin, K8s 1.32+ DRA (`DeviceClass` / `ResourceSlice`), `MutatingAdmissionWebhook`, Kueue/Volcano atomic `ScheduleGang`, and built-in `/ui` operator console (`integrations/k8s-device-plugin/`).
- **Verified across 4 NVIDIA silicon generations**: Clean-room receipts checked in for **Ampere** (`A100 80GB`), **Ada** (`1× & 2× RTX 4090` NCCL), **Hopper** (`H100 80GB HBM3`), and **Blackwell** (`RTX PRO 6000 96GB`, CC `12.0`).
- **32× faster symbol interposition than HAMi-core**: Zero-CUDA-header C11 `libopenvgpu.so` compiles in `<0.5 s` with stock `gcc`, adds `+0.08%` kernel launch overhead (vs. `+9.6%` on HAMi), and virtualizes `cuMemGetInfo`, NVML v1/v2, and CUDA 2D/3D/mipmap arrays across all 24 lookup doors.
- **Elastic SM & VMM upgrade (`Nodus Fabric`)**: Recover **93% of solo H100 speed** during vLLM serving lulls via CUDA 12.8 Dual Green Contexts (`32 ↔ 132 SMs`) and pack **135.6% combined VRAM (`0 OOMs`)** via CUDA VMM ballooning — free when sharing idle GPU windows, or available offline via [Nodus Fabric Enterprise](LICENSING.md).

---

## Quickstart

Install on any Linux host (Ubuntu 22.04/24.04, Debian 12, RHEL 9; Python 3.10+, zero external dependencies):

```bash
# Option A: Python / uv CLI install from PyPI (auto-compiles bundled libopenvgpu.so on first slice run)
uv tool install open-vgpu
# or: pip install open-vgpu

# Option B: System-wide host installer (installs into /opt/open-vgpu/lib)
curl -fsSL https://raw.githubusercontent.com/nodus-compute/open-vgpu/main/install.sh | bash

open-vgpu quickstart
```

Run workloads inside hard-fenced GPU slices, manage hardware MIG, or burst overflow jobs:

```bash
# Run any CUDA / PyTorch / vLLM process inside a hard 12 GiB slice (+0.08% launch overhead)
open-vgpu slice run --gpu 0 --mem 12g -- python3 train.py

# Serve a local LLM on loopback with vLLM or SGLang
open-vgpu --allocation-authority standalone serve-model \
  --gpu 0 --engine vllm --model-dir /srv/models/qwen3-8b --port 18000

# Split or reset hardware NVIDIA MIG partitions on A100 / H100 / B200
open-vgpu --allocation-authority standalone mig split --gpu 0 --profiles 3g.20gb,3g.20gb

# Native <2 ms Rust CLI for container entrypoints & Prometheus node scraping
open-vgpu-rs run --gpu 0 --mem 8192 -- python3 infer.py
```

To use `open-vgpu` with your coding agent (**Claude Code**, **Codex**, **OpenCode**, **Cursor**), paste:

```text
Read https://raw.githubusercontent.com/nodus-compute/open-vgpu/main/llms.txt and AGENTS.md to configure fractional GPU slicing or Kubernetes scheduling on this cluster.
```

---

## Kubernetes & Helm

Deploy directly from GHCR's OCI registry — no `git clone` or manual node setup required (the chart's `initContainer` stages `libopenvgpu.so` onto each GPU worker automatically):

```bash
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.3.2 \
  --namespace kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true
```

- **Kubelet gRPC Device Plugin (`open-vgpu.ai/gpu`)**: Single-GPU fault isolation (one unhealthy card never takes down sibling GPUs on an 8-GPU node) and automatic re-registration across kubelet restarts.
- **Webhook reservations are signed and checked**: with an image newer than 0.3.2 the chart adds a validating webhook (Kubernetes 1.28+ for its `matchConditions`) and a Secret with the signing key. Rendering without a cluster (`helm template`, Argo CD) would make a new key each time: create the Secret yourself and set `webhook.reservationKeySecretCreate=false`, see `values.yaml`.
- **Arbitrary MB & compute-% pod annotations**: Annotate pods with `open-vgpu.ai/gpumem: "12288"` and topology policy (`binpack`, `spread`, NVLink, NUMA) via the mutating webhook.
- **Kubernetes 1.32+ DRA & Gang Scheduling**: Native `ResourceSlice` / `DeviceClass` driver plus atomic all-or-nothing multi-GPU `ScheduleGang` for Kueue and Volcano distributed jobs.
- **Observability**: Built-in Prometheus `/metrics`, read-only `/ui` operator console, and ready-to-import [Grafana dashboard](deploy/grafana/open-vgpu-dashboard.json).

---

## Drop-in HAMi Migration

`libopenvgpu.so` natively honors HAMi-core's `CUDA_DEVICE_MEMORY_LIMIT`, per-ordinal `CUDA_DEVICE_MEMORY_LIMIT_0..15`, and `CUDA_DEVICE_MEMORY_SHARED_CACHE` environment variables — swap one library path with zero pod manifest rewrites:

```bash
LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so CUDA_DEVICE_MEMORY_LIMIT=12g python3 train.py
```

Unlike HAMi-core (`libvgpu.so`), `libopenvgpu.so` returns the **exact virtual slice limit** from `cuMemGetInfo` and NVML instead of leaking physical 80 GiB host memory (preventing `vLLM` and `SGLang` startup OOMs).

---

## Benchmarks

<div align="center">
  <img src="docs/assets/readme/h100_benchmark_card.png" alt="Verified NVIDIA H100 80GB HBM3 benchmark: open-vgpu & Nodus Fabric vs NVIDIA MPS and HAMi-core" width="880" />
</div>

### 1. Core CUDA Interposition Overhead (`open-vgpu` vs. HAMi-core vs. Native CUDA)

Measured on NVIDIA A100-SXM4 and A10 (`driver 570.148.08`, `CUDA 12.8`, `1,024 MiB` virtual cap across all 8 CUDA allocation APIs and 3 lookup doors — `dlsym`, exported symbols, and `cuGetProcAddress/_v2`):

| Metric | Native CUDA | **`open-vgpu` (`libopenvgpu.so`)** | HAMi-core (`libvgpu.so`) |
| :--- | :---: | :---: | :---: |
| **Build footprint** | — | **~600 LOC C11 · 0 CUDA headers (<0.5 s)** | ~22.7k LOC + CMake + CUDA SDK |
| **Alloc + Array APIs × 3 Doors** | Uncapped | **24 / 24 PASS (exact 1,024 MiB cap)** | Premature OOM at **512–768 MiB** |
| **`cuMemGetInfo` Virtual View** | 40,442 MiB | **1,024 MiB (exact slice view)** | 40,442 MiB *(leaks host VRAM)* |
| **Kernel `launch_async` p50** | 2.378 µs | **2.380 µs (+0.08%)** | 2.567 µs (+9.6%) |
| **`cuGetProcAddress` lookup p50** | 0.030 µs | **0.088 µs (32× faster than HAMi)** | 2.918 µs (+9,313%) |

### 2. Co-Located H100 80GB HBM3 Serving + Training (`Nodus Fabric v4.1` vs. MPS & HAMi)

Apples-to-apples run on the same **NVIDIA H100 80GB HBM3** serving live `vLLM` (`Qwen2.5-1.5B`, `12 RPS → 10s Lull → 32 RPS Burst`) co-located with continuous training and vision workloads ([silicon receipts](benchmarks/)):

| Workload on 1× H100 80GB HBM3 | **HAMi-core** *(official `-O3`)* | **Native NVIDIA MPS** *(70/25%)* | **Nodus Fabric v4.1** *(Dual Green Contexts + VMM)* |
| :--- | :---: | :---: | :---: |
| **Causal Transformer Fine-Tune + vLLM** | `1,702` steps (`60.7/s` lull) · `19.7 ms` TTFT | `2,650` steps (`101.6/s` lull) · `11.7 ms` TTFT | **`2,905` steps (+71% vs HAMi, +10% vs MPS)** · **`140.4/s` lull** · **`11.9 ms` TTFT** |
| **ResNet-50 Vision Stack + vLLM** | `86,944` imgs (`2,299/s` lull) · `24.7 ms` TTFT | `87,808` imgs (`3,353/s` lull) · `11.4 ms` TTFT | **`146,560` imgs (+69% vs HAMi, +67% vs MPS)** · **`8,348/s` lull (2.5× MPS)** |
| **135.6% Oversubscribed Multi-Model VRAM (108 GiB peak on 80 GiB H100)** | OOM (static cap) | OOM (static cap) | **0 OOMs · 100% bit-exact** (`26 ms` per 2 GiB CUDA VMM ballooning) |

---

## `open-vgpu` vs. Nodus Fabric

`open-vgpu` follows a transparent **Open-Core (Model A)** structure ([LICENSING.md](LICENSING.md)) — the core repository stays **Apache-2.0 forever** with zero phone-home or feature crippling.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/architecture-light.svg" />
    <img src="docs/assets/readme/architecture-light.svg" alt="open-vgpu Apache-2.0 core, Nodus Fabric idle-sharing tier, and Nodus Fabric Enterprise offline tier" width="920" />
  </picture>
</div>

<br />

| Edition | License & Price | Network / Air-Gap | Best For |
| :--- | :--- | :---: | :--- |
| **`open-vgpu` (Core)** | **[Apache-2.0](LICENSE) — Free forever** | 100% offline | Single-org static VRAM slicing, drop-in HAMi replacement, Kubernetes Device Plugin / DRA / Helm, hardware MIG. |
| **`Nodus Fabric` (Idle-Sharing)** | **Free** (`open-vgpu share on --token ...`) | Outbound mTLS only (`IPAddressDeny` LAN firewall) | Startups & AI labs unlocking **Dual Green Contexts + VMM Ballooning** for free while earning payouts on idle GPU windows (`<50 ms` local owner reclaim). |
| **`Nodus Fabric Enterprise`** | **Per-GPU / month** ([`enterprise@nodus-compute.ai`](mailto:enterprise@nodus-compute.ai)) | 100% offline (`nodus_lic_v1` Ed25519 key) | Regulated & large enterprise fleets needing full `Nodus Fabric` elasticity and 4-layer security with **zero external idle sharing**, RBAC, `CC=ON` receipts, and 24/7 SLA. |

---

## Documentation

- **Deployment & K8s**: [Operator workflows](docs/operator-workflows.md) · [Kubernetes manifests](kubernetes/README.md) · [Helm chart](charts/open-vgpu/Chart.yaml) · [Grafana dashboard](deploy/grafana/open-vgpu-dashboard.json)
- **Workloads**: [vLLM & SGLang serving profiles](docs/serving-profiles.md) · [PyTorch training & checkpoints](docs/training.md) · [Hardware qualification matrix](docs/support-matrix.md)
- **Security & Governance**: [Multi-tenant security architecture](SECURITY_ARCHITECTURE.md) · [Threat model](docs/threat-model.md) · [Licensing (Model A)](LICENSING.md) · [Governance](GOVERNANCE.md) · [CLA](CLA.md)
- **For Agents**: [`llms.txt`](llms.txt) · [`AGENTS.md`](AGENTS.md) · [REST & Unix-socket API](docs/api.md)

## Contributing & Security

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and [CLA.md](CLA.md). Report security vulnerabilities via [SECURITY.md](SECURITY.md).

## License

Licensed under the [Apache License 2.0](LICENSE).
