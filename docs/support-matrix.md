# Hardware Support & Qualification Matrix (`open-vgpu` v0.3.2)

`open-vgpu` compiles with zero CUDA SDK headers (`shim/openvgpu.c`, C11 `dlopen`/`dlsym`/`cuGetProcAddress/_v2`) and runs on Linux `x86_64` and `arm64` hosts with Python `3.10+` and NVIDIA drivers `535+` (CUDA `11.8` through `12.8+`).

---

## 1. Silicon-Verified GPU Architectures

Every architecture below has been verified on clean-room Linux hardware across our 10-workload CUDA / PyTorch / cuDNN / CUDA-Graph / NCCL / HAMi-compatibility grid ([`benchmarks/workload_grid.py`](../benchmarks/workload_grid.py)):

| Architecture | Compute Capability | Tested Hardware | Checked-In Silicon Receipt | Verified Capabilities |
| :--- | :---: | :--- | :--- | :--- |
| **NVIDIA Ampere** | `CC 8.0 / 8.6` | `NVIDIA A100-SXM4-80GB`, `A10` | [`benchmarks/workload_grid_ampere.json`](../benchmarks/workload_grid_ampere.json) | 24/24 CUDA alloc + array doors, exact `cuMemGetInfo` & NVML virtualization, hardware MIG `split`/`reset`, vLLM/SGLang serving, PyTorch training. |
| **NVIDIA Ada Lovelace** | `CC 8.9` | `1× & 2× GeForce RTX 4090` | [`benchmarks/workload_grid_ada.json`](../benchmarks/workload_grid_ada.json)<br>[`benchmarks/workload_grid_2x_gpu_nccl.json`](../benchmarks/workload_grid_2x_gpu_nccl.json) | Single-GPU & multi-GPU NCCL `all_reduce`, Triton custom kernels, CUDA 2D/3D/mipmap arrays, per-ordinal `CUDA_DEVICE_MEMORY_LIMIT_0..1`, `SIGKILL` recovery. |
| **NVIDIA Hopper** | `CC 9.0` | `NVIDIA H100 80GB HBM3` | [`docs/assets/readme/h100_benchmark_card.png`](assets/readme/h100_benchmark_card.png) | Software fractional slicing, hardware MIG, CUDA Graphs, FP8 `vLLM` serving + co-located training/vision, plus `Nodus Fabric` Dual Green Contexts & VMM Ballooning (`135.6%` VRAM, `0 OOMs`). |
| **NVIDIA Blackwell** | `CC 12.0` | `RTX PRO 6000 Blackwell 96GB`, `2× RTX PRO 4000` | Verified on CUDA `12.8` / Driver `570+` | Zero-CUDA-header C11 interposition across Blackwell driver ABI without recompiling against CUDA SDK headers. |

---

## 2. Component & Platform Matrix

| Component | Supported Environment | Notes |
| :--- | :--- | :--- |
| **`libopenvgpu.so` (C11 Shim)** | Linux `glibc 2.31+` (`Ubuntu 22.04/24.04`, `Debian 12`, `RHEL 9`) | Zero external libraries; compiles in `<0.5 s` with stock `gcc` or `clang`. Honors both `VGPU_MEM_LIMIT_MB` and HAMi `CUDA_DEVICE_MEMORY_LIMIT[_0..15]`. |
| **`open-vgpu` Python CLI & Daemon** | Python `3.10`, `3.11`, `3.12`, `3.13` (`dependencies = []`) | Install via `uv tool install open-vgpu`, `pip install open-vgpu`, or `install.sh`. Durable SQLite generation-fenced leases + local dashboard (`127.0.0.1:7441`). |
| **`open-vgpu-k8s-plugin` (Go)** | Kubernetes `1.26+` (Device Plugin + Webhook), `1.32+` (DRA `ResourceSlice`) | Install via `helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.3.2 -n kube-system`. Zero-touch `initContainer` stages `libopenvgpu.so` onto nodes automatically. |
| **`open-vgpu-rs` (Rust CLI)** | Rust `1.63+` (`edition = "2021"`, zero external crates) | `<2 ms` container entrypoint wrapper, atomic slice ledger, CDI v0.6.0 generator, and Prometheus `/metrics` exporter. |
| **Hardware NVIDIA MIG** | `A30`, `A100`, `H100`, `H200`, `B200` | Managed via `open-vgpu --allocation-authority standalone mig split` / `mig reset`. |
| **Security & Multi-Tenancy** | Single-org (`open-vgpu` Apache-2.0) vs. Multi-tenant (`Nodus Fabric`) | `open-vgpu` provides crash-free VRAM fencing within a trusted cluster (`trusted_host`). Cross-org or hostile multi-tenant isolation requires `Nodus Fabric` (4-layer LAN/RDMA firewall + `runsc`/microVM + verified `nvgpu_scrub` HBM zeroization); see [threat-model.md](threat-model.md). |
