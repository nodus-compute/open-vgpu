<p align="center">
  <a href="https://vgpu.nodus-compute.ai"><img src="docs/assets/readme/banner.svg" width="100%" alt="open-vgpu: slice any GPU, zero OOMs, stock speed. 32x faster cuGetProcAddress than HAMi-core, +0.08% kernel launch overhead, exact slice cuMemGetInfo."></a>
</p>

<p align="center">
  <a href="https://github.com/nodus-compute/open-vgpu/releases"><img alt="latest release" src="https://img.shields.io/github/v/release/nodus-compute/open-vgpu?label=release&color=ededed&style=flat-square&labelColor=0a0a0a"></a>
  <a href="https://github.com/nodus-compute/open-vgpu/actions/workflows/ci.yml"><img alt="ci" src="https://img.shields.io/github/actions/workflow/status/nodus-compute/open-vgpu/ci.yml?branch=main&label=ci&style=flat-square&labelColor=0a0a0a"></a>
  <a href="LICENSE"><img alt="license Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-ededed?style=flat-square&labelColor=0a0a0a"></a>
  <a href="https://github.com/nodus-compute/open-vgpu/stargazers"><img alt="github stars" src="https://img.shields.io/github/stars/nodus-compute/open-vgpu?style=flat-square&label=stars&color=ededed&labelColor=0a0a0a"></a>
  <a href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb"><img alt="colab demo" src="https://img.shields.io/badge/colab-free%20GPU%20demo-7aa7d9?style=flat-square&labelColor=0a0a0a"></a>
  <a href="docs/support-matrix.md"><img alt="GPUs Ampere, Ada, Hopper, Blackwell" src="https://img.shields.io/badge/GPUs-Ampere%20%C2%B7%20Ada%20%C2%B7%20Hopper%20%C2%B7%20Blackwell-6dbb9a?style=flat-square&labelColor=0a0a0a"></a>
  <a href="charts/open-vgpu/Chart.yaml"><img alt="Kubernetes Device Plugin, DRA, Helm" src="https://img.shields.io/badge/K8s-Device%20Plugin%20%C2%B7%20DRA%20%C2%B7%20Helm-a08fd6?style=flat-square&labelColor=0a0a0a"></a>
</p>

`open-vgpu` is sub-GPU virtualization for NVIDIA hosts and Kubernetes clusters.
It enforces exact per-slice VRAM caps and optional SM compute duty-cycle pacing
across `vLLM`, `SGLang`, `PyTorch`, `Triton`, and raw CUDA processes, so
co-located workloads see only their assigned memory instead of OOM-colliding on
the physical card. Kernel launch overhead is `+0.08%`, `cuGetProcAddress`
lookup is `32×` faster than `HAMi-core`, and prebuilt shims load cleanly on any
Linux distribution with `glibc 2.31+`.

[Fleet Hub](https://vgpu.nodus-compute.ai) · [CLI Directory](docs/cli.md) ·
[Migration Guides](https://vgpu.nodus-compute.ai/guides) · [Measured](#measured) ·
[Comparison](#comparison) · [Roadmap](ROADMAP.md) ·
[Colab Demo](https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb)

<p align="center">
  <img src="docs/assets/readme/slice-flow.svg" width="100%" alt="Co-located vLLM, SGLang, PyTorch, Kubernetes DRA, and SkyPilot workloads pass through open-vgpu's zero-header C11 libopenvgpu.so fence into isolated VRAM and SM slices on one physical GPU">
</p>

## Quickstart

Linux GPU host (`glibc 2.31+` on Ubuntu 20.04+, Debian 11+, RHEL 8+, Talos, or Bottlerocket, Python 3.10+, zero external dependencies):

```bash
curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh        # install /opt/open-vgpu/lib + CLI
open-vgpu run -g 0 -m 12g -- python3 train.py                   # hard 12 GiB VRAM slice (+0.08% launch)
open-vgpu run -g 0 -m 50% --sm 50% -- vllm serve Qwen/Qwen3-8B  # 50% VRAM + 50% SM compute pacing
open-vgpu status --table                                        # inspect GPUs, slices, and runtime tier
open-vgpu audit -f deploy.yaml                                  # audit host posture and K8s YAML
```

You can also install from PyPI with `uv tool install open-vgpu` (which builds the bundled `libopenvgpu.so` on first use). Every workflow fits into 8 primary commands in [docs/cli.md](docs/cli.md), while keeping all legacy subcommands (`open-vgpu slice run`, `open-vgpu security-audit`, `open-vgpu link`) backward-compatible:

| Command  | Example                                                 | Purpose                                                     |
| :------- | :------------------------------------------------------ | :---------------------------------------------------------- |
| `run`    | `open-vgpu run -g 0 -m 12g --sm 50% -- python3 main.py` | Run any command inside a fenced VRAM and SM slice           |
| `status` | `open-vgpu status --table`                              | Inspect physical GPUs, active slices, MIG, and runtime tier |
| `slice`  | `open-vgpu slice cdi -g 0 --slices 4`                   | Manage persistent slices and emit OCI CDI v0.6.0 specs      |
| `mig`    | `open-vgpu mig split -g 0 -p 3g.20gb,3g.20gb`           | Split, list, or reset hardware NVIDIA MIG partitions        |
| `audit`  | `open-vgpu audit -f deploy.yaml`                        | Audit shim integrity, loader env, and K8s manifests         |
| `ui`     | `open-vgpu ui --port 8484`                              | Open the local silicon console or sync a live fleet link    |
| `share`  | `open-vgpu share on --token nodus_et_...`               | Toggle `Nodus Fabric` elasticity and idle-window sharing    |
| `cloud`  | `open-vgpu cloud submit --gpu h100 -- ...`              | Authenticate, burst overflow jobs, or activate licenses     |

For coding agents (**Claude Code**, **Codex**, **OpenCode**, **Cursor**), share [`llms.txt`](llms.txt), [`llms-full.txt`](https://vgpu.nodus-compute.ai/llms-full.txt), and [`AGENTS.md`](AGENTS.md).

## Measured

`libopenvgpu.so` against native CUDA and `HAMi-core` (`libvgpu.so`) on NVIDIA A100-SXM4 and A10 (`driver 570.148.08`, `CUDA 12.8`, `1,024 MiB` virtual slice cap across all 8 allocation APIs and 3 lookup doors):

| Metric                         | Native CUDA | `open-vgpu`              | `HAMi-core`                 |
| :----------------------------- | :---------- | :----------------------- | :-------------------------- |
| Source and build               | —           | **~600 LOC C11, <0.5 s** | ~22.7k LOC, CMake, CUDA SDK |
| Alloc + Array APIs × 3 doors   | Uncapped    | **24 / 24 exact cap**    | OOM at 512–768 MiB          |
| `cuMemGetInfo` reported memory | 40,442 MiB  | **1,024 MiB (slice)**    | 40,442 MiB (leaks host)     |
| Kernel `launch_async` p50      | 2.378 µs    | **2.380 µs (+0.08%)**    | 2.567 µs (+9.6%)            |
| `cuGetProcAddress` lookup p50  | 0.030 µs    | **0.088 µs (32× HAMi)**  | 2.918 µs (+9,313%)          |

Co-located serving and training on **1× NVIDIA H100 80GB HBM3**, running live `vLLM` (`Qwen2.5-1.5B`, `12 RPS → 10 s lull → 32 RPS burst`) alongside continuous background training and vision ([silicon receipts](benchmarks/)):

| Co-located workload on 1× H100 | `HAMi-core`           | Native NVIDIA MPS     | `Nodus Fabric v4.1`                |
| :----------------------------- | :-------------------- | :-------------------- | :--------------------------------- |
| Transformer fine-tune + `vLLM` | 1,702 steps · 19.7 ms | 2,650 steps · 11.7 ms | **2,905 steps (+71%) · 11.9 ms**   |
| ResNet-50 vision + `vLLM`      | 86,944 imgs · 24.7 ms | 87,808 imgs · 11.4 ms | **146,560 imgs (+69%) · 8,348/s**  |
| 108 GiB peak on 80 GiB H100    | OOM (static cap)      | OOM (static cap)      | **0 OOMs · 135.6% VMM (26 ms/2G)** |

<p align="center">
  <img src="docs/assets/readme/h100_benchmark_card.png" width="100%" alt="Verified NVIDIA H100 80GB HBM3 benchmark comparing open-vgpu and Nodus Fabric against NVIDIA MPS and HAMi-core">
</p>

## How it works

`libopenvgpu.so` is a ~600-line, zero-CUDA-header C11 library that compiles in under half a second with stock `gcc`. It interposes all 8 CUDA memory, async-pool, VMM, and 2D/3D/mipmap array allocation APIs across all 3 symbol lookup doors (`dlsym`, exported ELF symbols, and `cuGetProcAddress` / `_v2`), virtualizes `cuMemGetInfo`, `cuDeviceTotalMem`, and NVML v1/v2 so `vLLM` and `SGLang` size KV caches to the slice instead of physical HBM, and paces kernel launches whenever `--sm` (`VGPU_SM_LIMIT` or `CUDA_DEVICE_SM_LIMIT`) is set. Each workload keeps its own isolated CUDA context, while `open-vgpu crypto` provides zero-dependency RFC 8439 ChaCha20-Poly1305 secret and checkpoint sealing and `open-vgpu audit -f` (`open-vgpu security-audit`) checks host loader hygiene and Kubernetes manifests against GPU stack CVEs.

Details: [CLI reference](docs/cli.md),
[serving profiles](docs/serving-profiles.md),
[PyTorch training](docs/training.md),
[security architecture](SECURITY_ARCHITECTURE.md),
[threat model](docs/threat-model.md),
[hardware matrix](docs/support-matrix.md),
[REST and Unix-socket API](docs/api.md).

## Comparison

`open-vgpu` enforces node-level VRAM and SM isolation while composing directly with cluster queue schedulers (`KAI Scheduler`, `Kueue`, `Volcano`) and cloud orchestrators (`SkyPilot`, `dstack`). Full 20-metric matrix in [ROADMAP.md](ROADMAP.md):

| Stack               | Sub-GPU VRAM fence        | Virtual `cuMemGetInfo` | SM compute control          | Fault domain and role                 |
| :------------------ | :------------------------ | :--------------------- | :-------------------------- | :------------------------------------ |
| **`open-vgpu`**     | **Exact MiB (24/24)**     | **Exact slice view**   | **OSS duty-cycle (`--sm`)** | Separate contexts, `glibc 2.31+`      |
| `Project-HAMi`      | Partial (premature OOM)   | Leaks host 80 GiB      | Token-bucket (`+9.6%`)      | Separate contexts, CUDA SDK build     |
| NVIDIA Time-Slicing | None (uncapped OOMs)      | Physical host VRAM     | Equal time quantum          | Separate contexts, zero memory cap    |
| NVIDIA MPS          | Volta+ env cap only       | Env cap                | Static thread-%             | Shared server (1 fault kills card)    |
| NVIDIA MIG + DRA    | Hardware silicon (`<=7`)  | Hardware slice         | Fixed GPC/SM slice          | A100/H100/B200 only (`open-vgpu mig`) |
| `KAI Scheduler`     | None (queue control only) | None                   | Queue quota accounting      | Pair with `open-vgpu` on nodes        |
| `SkyPilot`          | Whole-VM GPU task default | None                   | Cloud VM selection          | Run `open-vgpu run` inside `run:`     |
| **`Nodus Fabric`**  | **Dynamic 2 MiB VMM**     | **135.6% ballooning**  | **5 ns Green Contexts**     | 4-layer `runsc` / microVM boundary    |

`libopenvgpu.so` is a drop-in replacement for `HAMi-core` (`libvgpu.so`), honoring `CUDA_DEVICE_MEMORY_LIMIT`, per-ordinal `CUDA_DEVICE_MEMORY_LIMIT_0..15`, and `CUDA_DEVICE_SM_LIMIT` with zero pod manifest rewrites:

```bash
LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so \
  CUDA_DEVICE_MEMORY_LIMIT=12g CUDA_DEVICE_SM_LIMIT=50 python3 train.py
```

Step-by-step diffs for HAMi, NVIDIA MPS and Time-Slicing, Run:ai and KAI Scheduler, Kubernetes 1.32+ DRA, Docker / vLLM / SGLang, and Ray / SkyPilot / Slurm / JupyterHub live in [docs/migrate/README.md](docs/migrate/README.md) and [vgpu.nodus-compute.ai/guides](https://vgpu.nodus-compute.ai/guides).

## Kubernetes

Install directly from GHCR's OCI registry. The chart's `initContainer` stages a portable `glibc 2.31+` `libopenvgpu.so` onto Ubuntu 20.04+, Debian 11+, RHEL 8+, Talos, and Bottlerocket nodes without host compilers or `git clone`:

```bash
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 --namespace kube-system --set slicesPerGPU=8
```

The Go plugin (`ghcr.io/nodus-compute/open-vgpu-k8s-plugin`) ships a kubelet `v1beta1` Device Plugin (`open-vgpu.ai/gpu`) with per-GPU fault isolation, a Kubernetes 1.32+ DRA driver (`gpu.open-vgpu.ai`), an optional TLS 1.3 `MutatingAdmissionWebhook` (`gpumem`, `gpucores` SM pacing, and `binpack`/`spread`/NVLink/NUMA topology), atomic `ScheduleGang` for Kueue and Volcano, and Prometheus `/metrics` plus `/ui`. Configure `open-vgpu-webhook-tls` in [charts/open-vgpu/values.yaml](charts/open-vgpu/values.yaml) before enabling `webhook.enabled=true`.

Details: [Kubernetes manifests](kubernetes/README.md),
[operator workflows](docs/operator-workflows.md),
[SGLang multi-model preset](deploy/examples/sglang-multi-model/README.md),
[Grafana dashboard](deploy/grafana/open-vgpu-dashboard.json).

## Fleet UI and telemetry

Inspect fractional slices, packing ratios, and consolidation savings locally on loopback (`127.0.0.1:8484`), or link multiple GPU hosts into a live shareable dashboard at [vgpu.nodus-compute.ai](https://vgpu.nodus-compute.ai):

```bash
open-vgpu ui --port 8484                                        # local silicon console on 127.0.0.1
open-vgpu ui link --name prod-gpu-cluster                       # sync fleet to vgpu.nodus-compute.ai/fleet
open-vgpu telemetry status                                      # inspect zero-PII anonymous ping payload
open-vgpu telemetry disable                                     # opt out (or OPEN_VGPU_NO_ANALYTICS=1)
```

Telemetry (`open_vgpu.telemetry.v1`) records only a hashed random install UUID, OS/arch, GPU model/count, and active slice count — zero hostnames, paths, IPs, or CLI arguments — and turns off automatically under offline `Nodus Fabric Enterprise` licenses.

## `open-vgpu` vs. Nodus Fabric

`open-vgpu` follows an **Open-Core (Model A)** licensing boundary ([LICENSING.md](LICENSING.md)): the core repository stays **Apache-2.0 forever** with zero feature crippling or required accounts.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/architecture-light.svg">
    <img src="docs/assets/readme/architecture-light.svg" width="100%" alt="open-vgpu Apache-2.0 core, Nodus Fabric free idle-sharing tier, and Nodus Fabric Enterprise air-gapped tier">
  </picture>
</p>

| Edition                       | License and price                 | Network posture            | Scope                                                       |
| :---------------------------- | :-------------------------------- | :------------------------- | :---------------------------------------------------------- |
| **`open-vgpu` (Core)**        | **Apache-2.0 (free)**             | 100% offline               | Static VRAM slicing, OSS `--sm` pacing, K8s/DRA/Helm, MIG   |
| **`Nodus Fabric`**            | **Free** (`share on`)             | Outbound mTLS (`LAN deny`) | Dual Green Contexts, 135.6% VMM, `<50 ms` reclaim, payouts  |
| **`Nodus Fabric Enterprise`** | **Per-GPU / mo** (`nodus_lic_v1`) | 100% air-gapped            | Full Fabric elasticity, zero idle sharing, RBAC, CC=ON, SLA |

Enterprise inquiries: [`enterprise@nodus-compute.ai`](mailto:enterprise@nodus-compute.ai).

## Develop and contribute

`./tools/check.sh` · `PYTHONPATH=src python3 -m unittest discover -s tests` ·
`cd rust && cargo test` · `cd integrations/k8s-device-plugin && go test -race ./...`

We review pull requests daily across 4 self-contained contributor tracks (3 require no GPU):

| Track | GPU needed     | Entry point                                                                                                                                                                                                                                                                  |
| :---- | :------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | Yes (or Colab) | Silicon benchmark receipts (`benchmarks/workload_grid.py`, [Issue #50](https://github.com/nodus-compute/open-vgpu/issues/50), [Colab Demo](https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb)) |
| **2** | No             | Packing recipes for `SkyPilot`, `KAI Scheduler`, `Kueue`, `vLLM`, and `SGLang` (`deploy/examples/`)                                                                                                                                                                          |
| **3** | No             | Static manifest and CVE checks in `open-vgpu audit -f` (`src/open_vgpu/security_audit.py`)                                                                                                                                                                                   |
| **4** | Optional       | Core C11 shim, `open-vgpu-rs`, Go DRA/scheduler, and AMD ROCm exploration ([Issue #52](https://github.com/nodus-compute/open-vgpu/issues/52))                                                                                                                                |

Roadmap and contribution docs: [ROADMAP.md](ROADMAP.md) · [CONTRIBUTING.md](CONTRIBUTING.md) ·
[CLA.md](CLA.md) · [GOVERNANCE.md](GOVERNANCE.md) · [SECURITY.md](SECURITY.md) ·
[`llms.txt`](llms.txt) · [`llms-full.txt`](https://vgpu.nodus-compute.ai/llms-full.txt) · [`AGENTS.md`](AGENTS.md).

## License

Apache-2.0 ([LICENSE](LICENSE)).
