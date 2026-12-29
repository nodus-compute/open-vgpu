# Contributing to open-vgpu

Thank you for contributing to **`open-vgpu`** (open-source GPU virtualization and local orchestration by Nodus Compute). If you find `open-vgpu` useful, please **[★ Star the repository on GitHub](https://github.com/nodus-compute/open-vgpu)** first so you receive release updates and help other engineers find the project.

## Fastest Ways to Make Your First Contribution (15 Minutes)

- **Share a GPU Silicon Receipt ([Issue #50](https://github.com/nodus-compute/open-vgpu/issues/50)):** Run `PYTHONPATH=src python3 benchmarks/workload_grid.py --out receipt.json` on your local/cloud NVIDIA GPU (or open our [Free Google Colab GPU Stress Notebook](examples/colab/open_vgpu_quickstart_and_stress.ipynb)) and paste the JSON receipt into Issue #50.
- **Claim a [`good first issue`](https://github.com/nodus-compute/open-vgpu/labels/good%20first%20issue) or [`help wanted`](https://github.com/nodus-compute/open-vgpu/labels/help%20wanted) ticket:** Multi-model packing recipes (`vLLM`, `SGLang`, `JupyterHub`, `Ray`, `Ollama`), Helm/DRA improvements, C11 shim edge-case tests, and AMD ROCm (`libhipvgpu.so`) experiments.
- **Improve an AEO / Agent Migration Playbook (`docs/migrate/`):** Add tested before/after configs or `open-vgpu security-audit --manifest` checks for real cluster stacks.

## Local Development

```sh
git clone https://github.com/nodus-compute/open-vgpu.git
cd open-vgpu
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

- Build & test the pure-C shim (Linux): `sh shim/build.sh shim/build`
- Run Go K8s Device Plugin tests: `cd integrations/k8s-device-plugin && go test -race -v ./...`
- Run Rust CLI & Prometheus metrics tests: `cd rust && cargo test --verbose`
- Run the live GPU workload verification grid: `PYTHONPATH=src python3 benchmarks/workload_grid.py`

## Pull Requests & Licensing

1. Open an issue before large architectural changes (or pick a labeled `good first issue` / `help wanted` issue).
2. Keep the open-source core dependency-free (Python 3.10+ standard library, zero-header C11, pure-`std` Rust).
3. Run the affected test suite (`python3 tools/affected_tests.py` or full `unittest discover`) before pushing.
4. Do not commit secrets, credentials, or host-specific paths.
5. **Contributor License Agreement (`CLA.md`) & DCO:** You retain full copyright ownership of your contributions. On your first Pull Request, comment `I have read the CLA Document and I hereby sign the CLA` after reading [CLA.md](CLA.md) (see [LICENSING.md](LICENSING.md) for our Open-Core Model A guarantee that `open-vgpu` remains Apache-2.0 forever). Prefer signing commits with `git commit -s`.
