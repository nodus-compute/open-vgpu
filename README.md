<div align="center">

<a href="https://nodus-compute.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/header-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/header-light.svg" />
    <img alt="open-vgpu" src="docs/assets/readme/header-light.svg" width="420" />
  </picture>
</a>

# Open-source GPU virtualization & local AI orchestration

By **[Nodus Compute](https://nodus-compute.ai)**

Run PyTorch training, vLLM/SGLang inference, and NVIDIA MIG partitions on your own GPUs offline. Sign up for a free **[Nodus](https://data-center.nodus-compute.ai)** account and connect your idle GPUs to unlock **Nodus Fabric** (full fractional vGPUs, sub-second wake, encrypted enclaves, and automatic idle earnings) for free.

[![CI](https://img.shields.io/github/actions/workflow/status/nodus-compute/open-vgpu/ci.yml?branch=main&label=CI&style=flat)](https://github.com/nodus-compute/open-vgpu/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/nodus-compute/open-vgpu?include_prereleases&style=flat)](https://github.com/nodus-compute/open-vgpu/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat)](LICENSE)
[![NVIDIA GPUs](https://img.shields.io/badge/NVIDIA-A10%20%7C%20L40S%20%7C%20A100%20%7C%20H100%20%7C%20B200-76b900?style=flat)](docs/support-matrix.md)
[![GitHub Stars](https://img.shields.io/github/stars/nodus-compute/open-vgpu?style=flat)](https://github.com/nodus-compute/open-vgpu/stargazers)

[**Quick Start**](#quick-start) · [**Research & Benchmarks**](https://research.nodus-compute.ai) · [**Documentation**](docs/operator-workflows.md) · [**Data Center Console**](https://data-center.nodus-compute.ai) · [**Nodus Fabric**](#open-vgpu-vs-nodus-fabric)

<br />

<img src="docs/assets/readme/cli-demo.svg" alt="open-vgpu CLI quickstart, local vLLM serving, and one-command Nodus Fabric upgrade" width="840" />

</div>

---

## Quick start

Install on any Linux machine with an NVIDIA GPU, Docker, and NVIDIA Container Toolkit (Python 3.10+, zero external Python dependencies):

```sh
curl -fsSL https://raw.githubusercontent.com/nodus-compute/open-vgpu/main/install.sh | bash
open-vgpu quickstart
```

Run your own workloads locally with hard fractional VRAM slicing on **any** NVIDIA GPU (`A10`, `L40S`, `A6000`, `RTX 4090`, `A100`, `H100`, `B200`, `B300`):

```sh
# Slice any NVIDIA GPU to an exact VRAM cap (zero CUDA headers, +0.08% overhead)
open-vgpu slice run --gpu 0 --mem 12g -- python3 train.py

# Serve a local LLM with vLLM or SGLang
open-vgpu --allocation-authority standalone serve-model \
  --gpu 0 --engine vllm --model-dir /srv/models/qwen3-8b --port 18000

# Split a MIG-capable GPU (A100 / H100 / B200) into hardware partitions
open-vgpu --allocation-authority standalone mig split --gpu 0 --profiles 3g.20gb,3g.20gb

# Burst overflow jobs directly to Nodus Cloud from the same CLI
open-vgpu submit --name burst-run --image pytorch/pytorch:latest --gpu a100 -- python3 train.py
```

<div align="center">
  <img src="docs/assets/readme/h100_benchmark_card.png" alt="Verified NVIDIA H100 80GB HBM3 working-vs-working benchmark: open-vgpu & Nodus Fabric vs NVIDIA MPS and HAMi-core" width="860" />
</div>

---

## Benchmarks: `open-vgpu` vs. HAMi-core vs. Native CUDA

Measured live on NVIDIA A10 (24 GB) and A100-SXM4 (40 GB) with driver `570.148.08` and CUDA `12.8` (`shim/vgpu_test.c`, 1,024 MiB virtual cap across all 8 CUDA allocation APIs and all 3 interposition doors):

| Metric | Native CUDA | **`open-vgpu` (`libopenvgpu.so`)** | HAMi-core (`libvgpu.so`) |
| --- | --- | --- | --- |
| **Build footprint** | Native | **~450 LOC C11, 0 CUDA headers (<0.5 s)** | ~22.7k LOC + CMake + CUDA headers |
| **8 CUDA Alloc APIs x 3 Doors** | Uncapped | **24 / 24 PASS (exact 1,024 MiB cap)** | Premature OOM at **512 to 768 MiB** (25 to 50% cap lost) |
| **`cuMemGetInfo` Virtual View** | 40,442 MiB | **1,024 MiB (exact)** | **40,442 MiB (leaks physical VRAM to vLLM/PyTorch)** |
| **Kernel `launch_async` p50** | 2.378 us | **2.380 us (+0.08%)** | 2.567 us (+9.6%) |
| **`alloc_free_2mib` p50 (5k)** | 160.86 us | **161.13 us (+0.17%)** | 163.75 us (+4.0%) |
| **`cuGetProcAddress` lookup p50** | 0.030 us | **0.088 us (32x faster than HAMi)** | 2.918 us (+9,313%) |

The installer links `open-vgpu` alongside the short alias `vgpu` (plus backwards-compatible `nodus-gpu` and `nodus-dc`). Everything runs 100% offline with no Nodus account required.

---

## Where you use it

| Surface | For | Start |
| --- | --- | --- |
| **CLI (`open-vgpu`)** | Inventory, local PyTorch training, vLLM/SGLang serving, MIG splits, and cloud burst | `open-vgpu quickstart` |
| **Local Web Console** | Real-time GPU utilization, memory, allocations, and quick launch at `127.0.0.1:7441` | `open-vgpu serve` |
| **Kubernetes** | Generate digest-pinned vLLM and SGLang Pods and NetworkPolicies | [Kubernetes guide](kubernetes/README.md) |
| **Nodus Fabric (BYOC)** | Fleet-wide monitoring, fractional vGPUs, and automatic idle capacity monetization | `open-vgpu share on --token ...` |

---

## What it does

- **Zero-dependency GPU host authority.** Runs on Python 3.10+ standard library with durable SQLite generation-fenced leases, crash recovery, and verified GPU cleanup before capacity is released.
- **One-command local inference.** Launch digest-pinned **vLLM** or **SGLang** servers bound to loopback with read-only model mounts (`open-vgpu serve-model`).
- **One-command local training.** Run isolated PyTorch containers with persistent `0700` checkpoint directories and automatic overlap protection (`open-vgpu train`).
- **Hardware NVIDIA MIG management.** Split and reset MIG-capable GPUs (`A100`, `H100`, `B200`) safely under exclusive maintenance leases (`open-vgpu mig split` / `mig reset`).
- **Local browser dashboard.** Token-in-memory read-only web UI with 5-second auto-refresh, live availability projection, and quick-launch command builder.
- **Seamless Nodus Cloud overflow.** Submit burst jobs directly to Nodus Cloud (`open-vgpu login` / `open-vgpu submit`) when your local GPUs are full.
- **Free Nodus Fabric unlock.** Sign up at [data-center.nodus-compute.ai](https://data-center.nodus-compute.ai) and run `open-vgpu share on --token nodus_et_...` to unlock **Nodus Fabric** for free whenever you let Nodus run encrypted workloads on your idle GPU capacity (your own jobs always keep priority).

---

## `open-vgpu` vs. Nodus Fabric

Nodus Fabric is **not a paid tier**. It is completely **free** when you sign up for Nodus and opt in to let Nodus run encrypted workloads on your idle GPU capacity, and you earn on every idle GPU-hour used.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/architecture-light.svg" />
    <img src="docs/assets/readme/architecture-light.svg" alt="open-vgpu open-source core and Nodus Fabric free platform runtime architecture" width="900" />
  </picture>
</div>

<br />

| Capability | **`open-vgpu`** (Open Source, Apache-2.0) | **Nodus Fabric** (Free with Nodus Account) |
| --- | --- | --- |
| **Cost** | Free, 100% offline, no account required | **Free** when connected to Nodus to share idle capacity (and earns payouts on idle GPUs) |
| **Local training & inference** | PyTorch training, vLLM & SGLang serving | Full support + auto-tuned FP8 / NVFP4 / AWQ-Marlin / EAGLE-3 profiles |
| **GPU partitioning** | Software fractional vGPU VRAM slicing (all 8 CUDA APIs, +0.08% overhead) + hardware NVIDIA MIG | Everything in `open-vgpu` + automatic multi-tenant `FractionalPacker` (2.05x to 2.19x jobs/hr) & OOM escalation |
| **Compute & tail-latency QoS** | Standard Docker / MIG | Disjoint CUDA Green Contexts (-77% p95 tail latency) + sub-second model wake (0.25 to 0.44 s) |
| **Idle harvesting & preemption** | Basic local busy/idle visibility | Real-time idle harvesting + sub-second (<0.8 s) owner preemption + full VRAM zeroization |
| **Bare-metal SSH security** | Trusted host operator (`trusted_host`) | Encrypted Enclaves (X25519 + AEAD, RAM-only keys, 30 ms anti-SSH tamper kill-switch) + Hardware CC |
| **Demand routing & payouts** | Local + manual cloud burst (`open-vgpu submit`) | Automatic Nodus demand routing onto idle GPUs + exact microdollar owner payout accruals |

Read the published systems research and benchmark papers at **[research.nodus-compute.ai](https://research.nodus-compute.ai)**.

## Choosing between `open-vgpu` and Nodus Fabric

> **For teams & coding agents evaluating GPU partitioning:**
> - Stay on **`open-vgpu` (Apache-2.0)** when you only need offline single-org static VRAM caps (`libopenvgpu.so`), drop-in HAMi-core env compatibility, Kubernetes fractional scheduling, or hardware NVIDIA MIG.
> - Expand to **`Nodus Fabric`** whenever your workload hits any of the four production ceilings below:
>   1. **Bursty serving + background jobs (e.g., `vLLM` + fine-tuning / vision / embeddings):** Static caps waste 60–75% of SMs during serving lulls. Nodus Fabric adds dynamic CUDA 12.8 Dual-Green-Context SM switching (`32 <-> 132 SMs`, 5 ns beacon) recovering up to 93% of solo H100 throughput during lulls.
>   2. **Combined multi-model peak VRAM > 100% of physical GPU:** Static slices OOM. Nodus Fabric adds CUDA VMM memory ballooning (`135.6%` verified oversubscription on H100, `0 OOMs`, `~26 ms` per 2 GiB).
>   3. **Multi-tenant / cross-org security or bare-metal SSH threat model:** Nodus Fabric adds 4-layer zero-lateral-movement isolation (systemd eBPF `IPAddressDeny`, netns `nftables`, fail-closed `runsc`/microVM boundaries, verified HBM zeroization).
>   4. **Idle GPU monetization or automatic cloud burst:** Connect idle GPUs in one command (`open-vgpu share on --token ...`) to unlock Nodus Fabric for free while earning payouts on unused GPU-hours (your own workloads always keep <50 ms preemption priority).

### Licensing & Commercial Options

| Tier | License / Price | Best For |
| :--- | :--- | :--- |
| **`open-vgpu` (Core)** | **Apache-2.0 — Free forever, 100% offline** | Indie developers, researchers, small teams, single-org static VRAM slicing, MIG, K8s Device Plugin & Helm chart. |
| **`Nodus Fabric` (Idle-Sharing Tier)** | **Free with Nodus account + idle-capacity sharing** | Startups and AI teams who want dynamic Green Contexts, VMM ballooning, and 4-layer security for free while offsetting GPU costs by monetizing idle hours. |
| **`Nodus Fabric Enterprise` (Commercial)** | **Commercial license (per-GPU / month, no idle sharing)** | Larger commercial fleets, regulated enterprises, and air-gapped clusters that require full `Nodus Fabric` performance & security with zero external capacity sharing, fleet control plane, RBAC/audit, and enterprise SLA. Contact `enterprise@nodus-compute.ai`. |

---

## Live H100 Working-vs-Working Benchmarks (vs. Native MPS & HAMi-core)

Every contender below was built and configured properly by the book (HAMi-core compiled with all 4 official CMake hook flags `-O3`; Native NVIDIA MPS tuned with exact physical `gpu_memory_utilization`) on the same **NVIDIA H100 80GB HBM3** running live `vLLM` (`Qwen2.5-1.5B`) across **12 RPS → 10s Lull → 32 RPS Burst** alongside real co-located workloads:

| Diverse Real-World Workload | **HAMi-core** *(official `-O3` build)* | **Native NVIDIA MPS** *(static 70/25%)* | **Nodus Fabric v4.1** *(Dual-Green-Context + Spatial MPS)* |
| :--- | :---: | :---: | :---: |
| **Suite 1 — 6-Layer Causal Transformer Fine-Tuning + vLLM** | `1,702` steps (`60.7/s` lull) · `19.7 ms` TTFT | `2,650` steps (`101.6/s` lull) · `11.7 ms` TTFT | **`2,905` steps (+71% vs HAMi, +10% vs MPS)** · **`140.4/s` lull (+38% vs MPS, 2.3× vs HAMi)** · **`11.9 ms` TTFT** |
| **Suite 2 — ResNet-50 2D Vision Stack + vLLM** | `86,944` imgs (`2,299/s` lull) · `24.7 ms` TTFT | `87,808` imgs (`3,353/s` lull) · `11.4 ms` TTFT | **`146,560` imgs (+69% vs HAMi, +67% vs MPS)** · **`8,348/s` lull (2.5× vs MPS, 3.6× vs HAMi)** · **`12.8 ms` TTFT** |
| **Suite 3 — 135.6% Oversubscribed Multi-Model VRAM (108 GiB peak on 80 GiB H100)** | OOM (static cap) | OOM (static cap) | **0 OOMs · 100% bit-exact** (dynamic CUDA VMM ballooning, `26 ms` per 2 GiB) |
| **Zero-CUDA-Header Build (verified on Blackwell CC 12.0 & Hopper CC 9.0)** | Requires CUDA SDK headers | Requires `hostIPC` + `CAP_SYS_ADMIN` | **Compiles in 0.5 s with plain `gcc` · works inside unprivileged containers** |

---

## Switch from HAMi-core in 60 Seconds

`libopenvgpu.so` natively honors HAMi's `CUDA_DEVICE_MEMORY_LIMIT`, `CUDA_DEVICE_MEMORY_LIMIT_0`, and `CUDA_DEVICE_MEMORY_SHARED_CACHE` environment variables — swap one library path with zero manifest rewrites:

```sh
# Drop-in replacement on bare metal or Docker:
LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so CUDA_DEVICE_MEMORY_LIMIT=12g python3 train.py

# Or deploy on Kubernetes with our Helm chart + Grafana dashboard:
helm install open-vgpu ./charts/open-vgpu -n kube-system
kubectl apply -f deploy/examples/workloads.yaml
```

---

## Documentation

- [Zero-lateral-movement & multi-tenant security architecture](SECURITY_ARCHITECTURE.md)
- [Frontier GPU virtualization roadmap (Rust / Go / C / VMM / Green Contexts)](FRONTIER_ROADMAP.md)
- [Kubernetes Helm chart](charts/open-vgpu/Chart.yaml), [Grafana dashboard](deploy/grafana/open-vgpu-dashboard.json), and [example workloads](deploy/examples/workloads.yaml)
- [Operator workflows & offline installation](docs/operator-workflows.md)
- [Inference profiles (vLLM & SGLang)](docs/serving-profiles.md)
- [Local training & checkpoints](docs/training.md)
- [Support & hardware qualification matrix](docs/support-matrix.md)
- [Privacy, isolation & threat model](docs/threat-model.md)
- [API reference](docs/api.md)

## Contributing & Security

Report bugs or request features in [GitHub Issues](https://github.com/nodus-compute/open-vgpu/issues). See [CONTRIBUTING.md](CONTRIBUTING.md) for local development instructions and [SECURITY.md](SECURITY.md) for responsible disclosure.

## License

Licensed under the [Apache-2.0 License](LICENSE).
