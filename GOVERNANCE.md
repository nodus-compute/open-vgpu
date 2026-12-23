# Project Governance & Maintainer Workflow

`open-vgpu` is maintained in the open by **Nodus Compute** alongside external community contributors under the [Apache-2.0 License](LICENSE) and [Code of Conduct](CODE_OF_CONDUCT.md).

## Roles

- **Users:** Anyone running `open-vgpu` on workstations, bare-metal GPU servers, Docker, or Kubernetes.
- **Contributors:** Anyone who submits bug reports, benchmarks, documentation, or pull requests under [CONTRIBUTING.md](CONTRIBUTING.md) and [CLA.md](CLA.md).
- **Maintainers:** Listed in [MAINTAINERS.md](MAINTAINERS.md); responsible for reviewing PRs, maintaining zero-dependency C/Go/Rust/Python quality gates, running multi-architecture silicon verification, and cutting signed releases.

## Core Technical Invariants (Enforced on Every PR)

1. **Zero external build bloat:**
   - `shim/openvgpu.c` must compile with standard `gcc`/`clang` + `glibc` in `<1 s` with **zero CUDA Toolkit headers** and strict `-Wall -Wextra -Werror`.
   - `src/open_vgpu/` must use **only the Python 3.10+ standard library** (`dependencies = []`).
   - `rust/` (`open-vgpu-rs`) must use **only the Rust standard library** (`[dependencies]` empty).
2. **HAMi-core drop-in compatibility:** Existing HAMi environment variables (`CUDA_DEVICE_MEMORY_LIMIT`, `CUDA_DEVICE_MEMORY_LIMIT_<0..15>`, `CUDA_DEVICE_MEMORY_SHARED_CACHE`) and pod resource annotations (`nvidia.com/gpumem`, `nvidia.com/gpucores`, `nvidia.com/vgpu`) must continue to work seamlessly.
3. **Security & fail-closed defaults:** Containers run non-root (`readOnlyRootFilesystem: true`, `allowPrivilegeEscalation: false`, `drop: ["ALL"]`) and never expose host RDMA/InfiniBand (`/dev/infiniband`, `/dev/rdma*`) or container-runtime sockets by default.
4. **Honest benchmarking:** Every published benchmark must compare against properly configured, working baselines on real GPU silicon with checked-in JSON receipts under `benchmarks/`.
