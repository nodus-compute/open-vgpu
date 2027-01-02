<p align="center">
  <a href="https://vgpu.nodus-compute.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/header-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/header-light.svg" />
      <img alt="open-vgpu" src="docs/assets/readme/header-light.svg" width="420" />
    </picture>
  </a>
</p>

<h1 align="center">Pack multiple AI workloads onto one GPU</h1>

<p align="center">
  <a href="https://github.com/nodus-compute/open-vgpu/stargazers"><img alt="Star on GitHub" src="https://img.shields.io/github/stars/nodus-compute/open-vgpu?style=flat&logo=github&label=%E2%98%85%20Star&color=f59e0b&labelColor=111722" /></a>
  <a href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb"><img alt="Open in Colab" src="https://colab.research.google.com/assets/colab-badge.svg" /></a>
  <a href="https://github.com/nodus-compute/open-vgpu/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/nodus-compute/open-vgpu/ci.yml?branch=main&label=CI&color=10b981&logo=githubactions&logoColor=white" /></a>
  <a href="https://github.com/nodus-compute/open-vgpu/releases"><img alt="Release" src="https://img.shields.io/github/v/release/nodus-compute/open-vgpu?color=654a7d&label=release&logo=github" /></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache%202.0-211c29" /></a>
  <a href="docs/support-matrix.md"><img alt="NVIDIA GPUs" src="https://img.shields.io/badge/NVIDIA-Ampere%20%7C%20Ada%20%7C%20Hopper%20%7C%20Blackwell-76b900?logo=nvidia&logoColor=white" /></a>
  <a href="charts/open-vgpu/Chart.yaml"><img alt="Kubernetes" src="https://img.shields.io/badge/Kubernetes-Device%20Plugin%20%7C%20DRA%20%7C%20Helm-326ce5?logo=kubernetes&logoColor=white" /></a>
</p>

<p align="center">
  Exact fractional VRAM fences and SM compute pacing for PyTorch, vLLM, and SGLang.<br />
  Run across bare-metal Linux, Docker, and Kubernetes with zero code changes.
</p>

<p align="center">
  <a href="#quickstart"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/nav-quickstart-dark.svg" /><img src="docs/assets/readme/nav-quickstart-light.svg" alt="Quickstart" height="42" /></picture></a>&nbsp;
  <a href="https://vgpu.nodus-compute.ai/fleet"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/nav-console-dark.svg" /><img src="docs/assets/readme/nav-console-light.svg" alt="Fleet Console" height="42" /></picture></a>&nbsp;
  <a href="https://vgpu.nodus-compute.ai/guides"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/nav-guides-dark.svg" /><img src="docs/assets/readme/nav-guides-light.svg" alt="Migration Guides" height="42" /></picture></a>&nbsp;
  <a href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/nav-colab-dark.svg" /><img src="docs/assets/readme/nav-colab-light.svg" alt="Colab Demo" height="42" /></picture></a>
</p>

<p align="center">
  <img src="docs/assets/readme/cli-demo.svg" alt="open-vgpu install, slice run, and Kubernetes Helm install" width="880" />
</p>

<br />

## How It Works

`open-vgpu` interposes CUDA and NVML in userspace so co-located serving, training, and notebook jobs stay inside hard VRAM and SM boundaries without crashing neighbors.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/slice-flow-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/slice-flow-light.svg" />
    <img src="docs/assets/readme/slice-flow-light.svg" alt="How open-vgpu slices one physical GPU across isolated workloads" width="880" />
  </picture>
</p>

| Layer | What it provides |
| :--- | :--- |
| **Fractional GPU CLI** | Run any process inside an exact VRAM and SM cap (`open-vgpu run -g 0 -m 24g --sm 40% -- ...`). |
| **Kubernetes & DRA** | One-command Helm chart with Kubelet Device Plugin, K8s 1.32+ DRA, Auto-Slicing Webhook, and gang scheduling. |
| **Auto-Slicing Console** | Set fleet-wide slicing guardrails once via `open-vgpu ui` or [vgpu.nodus-compute.ai/fleet](https://vgpu.nodus-compute.ai/fleet). |
| **Zero-Header C11 Core** | ~600 LOC `libopenvgpu.so` with `+0.08%` launch overhead, exact slice `cuMemGetInfo`, and drop-in HAMi compatibility. |

<br />

## Quickstart

Install on any Linux GPU host (`glibc 2.31+`, Python 3.10+):

```bash
curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh
# or via uv / PyPI:
uv tool install open-vgpu
```

Run any workload inside an isolated GPU slice:

```bash
# Hard-fence a 12 GiB training slice
open-vgpu run -g 0 -m 12g -- python3 train.py

# Co-locate LLM serving with 24 GiB VRAM + 40% SM pacing
open-vgpu run -g 0 -m 24g --sm 40% -- vllm serve Qwen/Qwen3-14B --port 8000

# Inspect active GPU slices
open-vgpu status --table
```

<details>
<summary><b>8-Command CLI Reference &amp; Drop-In HAMi Compatibility</b></summary>

<br />

See [`docs/cli.md`](docs/cli.md) for full flags and legacy command aliases:

| Command | Example | Purpose |
| :--- | :--- | :--- |
| **`run`** | `open-vgpu run -g 0 -m 12g --sm 50% -- python3 train.py` | Run a command inside a VRAM and SM slice |
| **`status`** | `open-vgpu status --table` | Inspect physical GPUs and active slices |
| **`audit`** | `open-vgpu audit -f deploy.yaml` | Audit host posture and K8s YAML (`open-vgpu security-audit` alias) |
| **`slice`** | `open-vgpu slice cdi` | Manage persistent slices and OCI CDI v0.6.0 specs |
| **`mig`** | `open-vgpu mig split --gpu 0 --profiles 3g.20gb,3g.20gb` | Configure hardware NVIDIA MIG partitions |
| **`ui`** | `open-vgpu ui --port 8484` | Open the local loopback GPU console |
| **`share`** | `open-vgpu share on --token nodus_et_...` | Enable `Nodus Fabric` elasticity (`open-vgpu link` for `/fleet`) |
| **`cloud`** | `open-vgpu cloud submit --gpu h100 -- ...` | Burst overflow jobs to Nodus Cloud |

`libopenvgpu.so` also honors HAMi-core environment variables directly with zero manifest changes:

```bash
LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so \
  CUDA_DEVICE_MEMORY_LIMIT=12g \
  CUDA_DEVICE_SM_LIMIT=50 \
  python3 train.py
```

</details>

<br />

## Kubernetes & Fleet Auto-Slicing

Deploy from GHCR onto any Kubernetes cluster (`Ubuntu 20.04+`, `Debian 11+`, `RHEL 8+`, `Talos`, `Bottlerocket`):

```bash
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.5.0 \
  --namespace kube-system \
  --set slicesPerGPU=8
```

Request fractional VRAM and SM limits per pod, or let fleet auto-slicing policies inject defaults automatically:

```yaml
metadata:
  annotations:
    open-vgpu.ai/gpumem: "24576"
    open-vgpu.ai/gpucores: "40"
spec:
  containers:
    - name: vllm
      resources:
        limits:
          open-vgpu.ai/gpu: "1"
```

Visualize slices locally or link hosts into the live auto-slicing console at **[vgpu.nodus-compute.ai/fleet](https://vgpu.nodus-compute.ai/fleet)**:

```bash
open-vgpu ui --port 8484
open-vgpu link --daemon --name "prod-gpu-cluster"
```

<details>
<summary><b>Coding Agent Setup &amp; Telemetry Controls</b></summary>

<br />

Give your coding agent (**Claude Code**, **Codex**, **Cursor**, **Antigravity**) full cluster context:

```text
Read https://vgpu.nodus-compute.ai/llms-full.txt, AGENTS.md, and docs/why-open-vgpu.md to configure fractional GPU slicing on this cluster.
```

Inspect or disable anonymous zero-PII CLI usage pings at any time:

```bash
open-vgpu telemetry status
open-vgpu telemetry disable   # or export OPEN_VGPU_NO_ANALYTICS=1
```

</details>

<br />

## Comparison

`open-vgpu` replaces fragile CMake shims and shared-crash MPS daemons while composing cleanly with **SkyPilot**, **KAI Scheduler**, **Kueue**, **Volcano**, and **dstack**.

| Stack | Hard VRAM Cap | Virtual `cuMemGetInfo` | SM Pacing | Fault Domain | Over-100% VRAM |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`open-vgpu`** *(Apache-2.0)* | **Exact MiB (`24/24` doors)** | **Exact slice limit** | **OSS duty-cycle (`--sm`)** | **Isolated contexts** | Static (`≤ 100%`) |
| **HAMi-core** (`libvgpu.so`) | Partial (`512–768 MiB` bug) | Leaks host `80 GiB` | Token bucket (`+9.6%` tax) | Isolated contexts | Static (`≤ 100%`) |
| **NVIDIA Time-Slicing** | None (`0` fence) | Leaks host `80 GiB` | Equal time quantum | Isolated contexts | Static (`≤ 100%`) |
| **NVIDIA MPS** | Volta+ env cap | Static cap | Static thread % | Shared crash domain | Static (`≤ 100%`) |
| **NVIDIA MIG** | Fixed silicon profiles | Hardware slice | Fixed GPC slice | Hardware boundary | Fixed (`A100/H100/B200`) |
| **`Nodus Fabric`** *(Upgrade)* | **Exact + `2 MiB` VMM** | **Exact slice limit** | **`5 ns` Green Contexts** | **Isolated + microVM** | **`135.6%` (`0` OOMs)** |

Step-by-step migration diffs are available in **[`docs/migrate/`](docs/migrate/README.md)** and **[vgpu.nodus-compute.ai/guides](https://vgpu.nodus-compute.ai/guides)**.

<br />

## Benchmarks

<p align="center">
  <img src="docs/assets/readme/h100_benchmark_card.png" alt="Verified NVIDIA H100 80GB HBM3 benchmark comparing open-vgpu, Nodus Fabric, NVIDIA MPS, and HAMi-core" width="880" />
</p>

| Metric (`A100` / `H100`, `CUDA 12.8`) | Native CUDA | **`open-vgpu`** | HAMi-core (`libvgpu.so`) |
| :--- | :---: | :---: | :---: |
| **Build footprint** | — | **~600 LOC C11 · 0 headers** | ~22.7k LOC + CMake + SDK |
| **24-door VRAM enforcement** | Uncapped | **24 / 24 exact cap** | Premature OOM (`512–768 MiB`) |
| **`cuMemGetInfo` view** | Host `40–80 GiB` | **Exact slice MiB** | Leaks host `40–80 GiB` |
| **Kernel launch p50** | `2.378 µs` | **`2.380 µs` (`+0.08%`)** | `2.567 µs` (`+9.6%`) |
| **`cuGetProcAddress` p50** | `0.030 µs` | **`0.088 µs` (`32×` faster)** | `2.918 µs` (`+9,313%`) |

Full silicon receipts across **Ampere**, **Ada**, **Hopper**, and **Blackwell** live in [`benchmarks/`](benchmarks/) and [`docs/why-open-vgpu.md`](docs/why-open-vgpu.md).

<br />

## `open-vgpu` vs. Nodus Fabric

`open-vgpu` follows an **Open-Core** model ([`LICENSING.md`](LICENSING.md)) where the core repository stays **Apache-2.0 forever** and runs 100% offline.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/architecture-light.svg" />
    <img src="docs/assets/readme/architecture-light.svg" alt="open-vgpu Apache-2.0 core, Nodus Fabric, and Nodus Fabric Enterprise" width="880" />
  </picture>
</p>

| Edition | License | Air-Gap | Best For |
| :--- | :--- | :---: | :--- |
| **`open-vgpu`** | **[Apache-2.0](LICENSE) (Free)** | 100% offline | Static VRAM & SM slicing, HAMi drop-in, Kubernetes Device Plugin / DRA / Helm, hardware MIG |
| **`Nodus Fabric`** | **Free** (`open-vgpu share on`) | Outbound mTLS | `5 ns` Dual Green Contexts (`93%` lull speed) + `135.6%` VMM ballooning with idle-window payouts |
| **`Nodus Fabric Enterprise`** | **Per-GPU** ([`enterprise@nodus-compute.ai`](mailto:enterprise@nodus-compute.ai)) | 100% offline | Air-gapped enterprise fleets needing full elasticity and 4-layer isolation with zero external sharing |

<br />

## Documentation & Contributing

- **Guides & CLI:** [CLI Reference](docs/cli.md) · [Migration Playbooks](docs/migrate/README.md) · [Web Guides](https://vgpu.nodus-compute.ai/guides) · [Operator Workflows](docs/operator-workflows.md)
- **Kubernetes & Workloads:** [Helm Chart](charts/open-vgpu/Chart.yaml) · [Grafana Dashboard](deploy/grafana/open-vgpu-dashboard.json) · [vLLM & SGLang Profiles](docs/serving-profiles.md) · [Hardware Matrix](docs/support-matrix.md)
- **Security & Governance:** [Security Architecture](SECURITY_ARCHITECTURE.md) · [Threat Model](docs/threat-model.md) · [Licensing](LICENSING.md) · [Security Policy](SECURITY.md)
- **Agents & Deep Specs:** [Technical Evaluation Guide](docs/why-open-vgpu.md) · [`AGENTS.md`](AGENTS.md) · [`CLAUDE.md`](CLAUDE.md) · [`llms.txt`](llms.txt) · [`llms-full.txt`](https://vgpu.nodus-compute.ai/llms-full.txt)
- **Contributing:** Pick a starter track (3 of 4 require no GPU) in [`ROADMAP.md`](ROADMAP.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

Licensed under the [Apache License 2.0](LICENSE).
