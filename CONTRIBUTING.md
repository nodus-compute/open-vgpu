# Contributing to `open-vgpu`

Thank you for contributing to **`open-vgpu`**, the Apache-2.0 zero-dependency GPU virtualization core by Nodus Compute. If `open-vgpu` helps your workflow, please **[★ Star the repository on GitHub](https://github.com/nodus-compute/open-vgpu)** so you receive release updates and help other infrastructure engineers discover the project.

---

## 1. 60-Second Local Setup (Works on Any macOS or Linux Laptop — No GPU Required!)

`open-vgpu` has **zero external `pip` dependencies** (`dependencies = []`), zero CUDA SDK header requirements, and zero external Rust crates. You can develop and run the entire verification suite on a standard MacBook or Linux laptop without an NVIDIA GPU:

```bash
git clone https://github.com/nodus-compute/open-vgpu.git
cd open-vgpu

# Run fast surgical checks (Open-Core boundary + affected Python tests + optional C11/Rust/Go/Node)
./tools/check.sh

# Run the complete multi-runtime verification suite before opening a PR
./tools/check.sh --full
```

`./tools/check.sh` ([tools/check.sh](tools/check.sh)) automatically uses `.venv/bin/python` when present (falling back to `python3` stdlib), verifies the Open-Core boundary ([tools/check_opencore_boundary.py](tools/check_opencore_boundary.py)), selects affected Python tests via AST dependency analysis ([tools/affected_tests.py](tools/affected_tests.py)), builds and tests `libopenvgpu.so` when a C compiler is installed, and runs `cargo`, `go`, and `node` suites whenever those optional toolchains are on `PATH`.

---

## 2. Four Self-Contained Contributor Tracks

See **[ROADMAP.md](ROADMAP.md)** for our full 20-metric competitor comparison matrix and milestone details, or claim a task in 1 click using the **[Contributor Track Issue Form](https://github.com/nodus-compute/open-vgpu/issues/new?template=contributor_track.yml)** ([.github/ISSUE_TEMPLATE/contributor_track.yml](.github/ISSUE_TEMPLATE/contributor_track.yml)):

| Track | GPU Needed? | Typical Time | Where to Start |
| :--- | :---: | :---: | :--- |
| **Track 1 — Silicon Benchmark Receipts** | NVIDIA GPU or Free Colab T4 | `10–15 min` | Run `PYTHONPATH=src python3 benchmarks/workload_grid.py --out receipt.json` ([benchmarks/workload_grid.py](benchmarks/workload_grid.py)) or our [Free Colab GPU Stress Notebook](examples/colab/open_vgpu_quickstart_and_stress.ipynb), then post the JSON receipt to [Issue #50](https://github.com/nodus-compute/open-vgpu/issues/50) or update [docs/support-matrix.md](docs/support-matrix.md). |
| **Track 2 — Stack Integration Recipes** | **No GPU Required** | `30–60 min` | Add tested `SkyPilot`, `KAI Scheduler`, `Kueue`, `JupyterHub`, `Ray Serve`, or `vLLM`/`SGLang` fractional recipes under [deploy/examples/workloads.yaml](deploy/examples/workloads.yaml) and [docs/migrate/README.md](docs/migrate/README.md), verified with `open-vgpu audit -f <file.yaml> --strict`. |
| **Track 3 — Security Audit Rules** | **No GPU Required** | `30–45 min` | Add pure-stdlib Kubernetes YAML or host CVE lint rules in [src/open_vgpu/security_audit.py](src/open_vgpu/security_audit.py) with unit tests in [tests/test_security_hardening.py](tests/test_security_hardening.py). |
| **Track 4 — Core Systems (C11 / Rust / Go)** | **No GPU Required** | `1–3 hrs` | Improve C11 shim hooks and mock harnesses ([shim/openvgpu.c](shim/openvgpu.c), [shim/test_env_limits.c](shim/test_env_limits.c)), Rust CLI & metrics ([rust/src/main.rs](rust/src/main.rs)), or Go K8s Device Plugin & DRA ([integrations/k8s-device-plugin/cmd/open-vgpu-k8s-plugin/main.go](integrations/k8s-device-plugin/cmd/open-vgpu-k8s-plugin/main.go)). |

---

## 3. Repository Architecture Map

| Directory | Language & Footprint | Responsibility & Key Entrypoints |
| :--- | :--- | :--- |
| **`shim/`** | Pure C11 (`0` CUDA headers) | `libopenvgpu.so` dynamic interposer enforcing per-device VRAM & `--sm` limits across 24 CUDA/NVML hooks and 3 lookup doors ([shim/openvgpu.c](shim/openvgpu.c), [shim/build.sh](shim/build.sh), [shim/test_env_limits.c](shim/test_env_limits.c)). |
| **`src/open_vgpu/`** | Python `3.10+` (`dependencies = []`) | 8-command host CLI ([src/open_vgpu/cli.py](src/open_vgpu/cli.py), reference in [docs/cli.md](docs/cli.md)), GPU CVE & K8s YAML auditor ([src/open_vgpu/security_audit.py](src/open_vgpu/security_audit.py)), CDI generator, local dashboard, and fleet link. |
| **`rust/`** | Rust `2021` (`0` external crates) | `<2 ms` native container wrapper `open-vgpu-rs`, atomic `/dev/shm` slice ledger, CDI v0.6.0 emitter, and Prometheus `/metrics` server ([rust/src/main.rs](rust/src/main.rs)). |
| **`integrations/k8s-device-plugin/`** & **`charts/open-vgpu/`** | Go + Helm | Kubernetes Device Plugin, K8s 1.32+ DRA `ResourceSlice` driver, TLS 1.3 fail-closed CEL `MutatingAdmissionWebhook`, and Helm chart ([integrations/k8s-device-plugin/cmd/open-vgpu-k8s-plugin/main.go](integrations/k8s-device-plugin/cmd/open-vgpu-k8s-plugin/main.go), [charts/open-vgpu/Chart.yaml](charts/open-vgpu/Chart.yaml)). |
| **`docs/migrate/`** | Markdown + Audited YAML | Step-by-step stack migration playbooks from `HAMi-core`, `NVIDIA MPS`, `Run:ai / KAI Scheduler`, `K8s DRA`, `Docker/vLLM/SGLang`, and `Ray/SkyPilot/Slurm` ([docs/migrate/README.md](docs/migrate/README.md)). |

### Targeted Per-Surface Commands

- **All fast local checks:** `./tools/check.sh` (or `./tools/check.sh --full`)
- **C11 shim build & limit tests:** `sh shim/build.sh shim/build`
- **Go Kubernetes Device Plugin:** `cd integrations/k8s-device-plugin && go test -race -v ./...`
- **Rust CLI & Prometheus exporter:** `cd rust && cargo test --verbose`
- **Live GPU silicon verification grid:** `PYTHONPATH=src python3 benchmarks/workload_grid.py`

---

## 4. Pull Requests, Open-Core Boundary & CLA

1. **Open or claim an issue first** for larger architectural changes, or jump straight into any `good first issue`, `help wanted`, or [Contributor Track](ROADMAP.md) task.
2. **Preserve the zero-dependency Open-Core boundary:** `open-vgpu` remains strictly Apache-2.0 with `dependencies = []` in `pyproject.toml` and an empty `[dependencies]` section in `rust/Cargo.toml`. `./tools/check.sh` runs [tools/check_opencore_boundary.py](tools/check_opencore_boundary.py) automatically to verify every invariant.
3. **Never commit secrets, tokens, private keys, or machine-specific paths.** Keep prose clear and direct.
4. **Contributor License Agreement (`CLA.md`) & DCO:** You retain full copyright ownership of your contributions. After reading [CLA.md](CLA.md) (and [LICENSING.md](LICENSING.md) for our Model A guarantee that `open-vgpu` stays Apache-2.0 forever), post this exact comment on your first Pull Request:

```text
I have read the CLA Document and I hereby sign the CLA
```

Prefer signing commits with `git commit -s` as well.
