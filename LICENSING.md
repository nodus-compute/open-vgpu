# Open-Core & Commercial Licensing Guide (Model A)

`open-vgpu` follows a clean, predictable **Open-Core (Model A)** licensing structure designed to give developers, researchers, and Kubernetes platform teams zero legal friction while funding long-term GPU systems R&D.

---

## 1. Three-Tier Overview

| Tier | License | Offline / Air-Gapped | Price | What Is Included |
| :--- | :--- | :---: | :--- | :--- |
| **`open-vgpu` (Open-Source Core)** | **[Apache-2.0](LICENSE)** (OSI-approved) | Yes (100% offline) | **Free forever** | Pure-C zero-header `libopenvgpu.so` VRAM/NVML/CUDA-array shim, HAMi-core drop-in env compatibility, Go Kubernetes Device Plugin, DRA driver, MutatingWebhook, Kueue/Volcano gang scheduler, Helm chart, Grafana dashboard, built-in `/ui`, native Rust CLI (`open-vgpu-rs`), and hardware NVIDIA MIG management. |
| **`Nodus Fabric` (Idle-Sharing Tier)** | Nodus Fabric Runtime Terms | Outbound mTLS only (`IPAddressDeny` LAN firewall) | **Free** with Nodus account + idle-capacity sharing | Everything in `open-vgpu` **plus** dynamic CUDA 12.8 Dual-Green-Context SM switching (`32 <-> 132 SMs`), CUDA VMM dynamic memory ballooning (`>100%` combined peak VRAM), PyTorch VMM `CUDAPluggableAllocator`, 4-layer zero-lateral security, verified `nvgpu_scrub` HBM zeroization, and automatic owner payout accruals on unused GPU-hours (<50 ms owner preemption). |
| **`Nodus Fabric Enterprise` (Commercial)** | Nodus Commercial Enterprise License | Yes (air-gapped / VPC-isolated supported) | **Per-GPU / month** (zero idle sharing required) | Full `Nodus Fabric` runtime with **zero external idle-capacity sharing**, multi-cluster fleet control plane, SSO/RBAC, SOC 2 / Hardware Confidential Computing (`CC=ON`) audit receipts, dedicated support, and enterprise SLA. |

---

## 2. FAQ for Engineering & Legal Teams

### Will `open-vgpu` ever bait-and-switch to AGPL or block internal commercial use?
**No.** Every release of `open-vgpu` shipped in this repository is licensed under the standard OSI-approved **Apache License 2.0**. Indie developers, startups, academic labs, and commercial enterprises may use `open-vgpu` internally in production at any scale without paying royalties or sharing source code.

### Why is there a Contributor License Agreement (`CLA.md`)?
Like CNCF, LLVM, and major open-core infrastructure projects, we use a lightweight Apache-style CLA ([CLA.md](CLA.md)) where **contributors keep full copyright ownership** of their work while granting Nodus Compute clear rights to maintain `open-vgpu` under Apache-2.0 alongside `Nodus Fabric`.

### How do we upgrade from `open-vgpu` to `Nodus Fabric`?
- **Startups & AI teams (Free Idle-Sharing Tier):** Sign up at [data-center.nodus-compute.ai](https://data-center.nodus-compute.ai) and run:
  ```sh
  open-vgpu share on --token nodus_et_...
  ```
- **Regulated / Large Enterprises (Offline Commercial License):** Email **[enterprise@nodus-compute.ai](mailto:enterprise@nodus-compute.ai)** for an offline evaluation bundle and per-GPU quote.
