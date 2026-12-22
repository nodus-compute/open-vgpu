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

---

## 3. Technical Entitlement Enforcement & Offline Enterprise Activation

Model A is enforced deterministically in code with **zero SaaS license-server runtime dependencies** and **zero risk of crashing running production GPU jobs**:

1. **Tier 1 (`open_vgpu_core` — Apache-2.0):** Always active out of the box with zero tokens, zero network access, and zero expiration.
2. **Tier 2 (`nodus_fabric_free_sharing` — Free with Idle Sharing):** Unlocked automatically while `open-vgpu share on --token nodus_et_...` maintains an outbound-only mTLS bridge with Nodus (includes a 72-hour transient network outage grace period). Turning `open-vgpu share off` without an Enterprise license never kills running workloads; subsequent local launches gracefully fall back to static `open_vgpu_core`.
3. **Tier 3 (`nodus_fabric_enterprise` — Offline Ed25519 Commercial License):** Verified 100% offline using an RFC 8032 Ed25519 signature (`nodus_lic_v1.<base64url_claims>.<base64url_ed25519_sig>`) checked against the embedded Nodus Enterprise Root Public Key (`efbdf06be3c26e008afc1678813378870c50e7841f1b3e495d539e3048bd1f6c`):
   - **Zero external idle-capacity offers:** `nodus-fabric` suppresses all external idle-GPU advertisements whenever an Enterprise license (`require_idle_sharing: false`) is active.
   - **14-day non-disruptive renewal grace window:** If a license passes `expires_at`, workloads continue uninterrupted for 14 days while `open-vgpu license status` surfaces `"in_grace_period": true`.
   - **Single-Host Activation:**
     ```sh
     open-vgpu license verify --file /path/to/enterprise-license.key
     sudo open-vgpu license activate --file /path/to/enterprise-license.key --system
     open-vgpu license status
     ```
   - **Air-Gapped Kubernetes DaemonSet Activation:** Mount your signed key as a Kubernetes `Secret` at `/etc/nodus/enterprise-license.key` (`0400`) on GPU nodes; both `open-vgpu` and `nodus-fabric` auto-discover `/etc/nodus/enterprise-license.key` on startup.
