# Open-vGPU & Nodus Fabric — Frontier GPU Virtualization Roadmap & Architecture

> [!NOTE]
> Looking for our **20-metric competitor comparison matrix** (`open-vgpu` vs. `Project-HAMi`, `NVIDIA MPS/Time-Slicing`, `MIG + DRA`, `KAI Scheduler`, and `SkyPilot`), near-term `v0.4.x -> v0.5.0` milestones, or **No-GPU-Required Contributor Tracks**? Start in **[ROADMAP.md](ROADMAP.md)** and the 1-page CLI directory **[docs/cli.md](docs/cli.md)**. This document covers the multi-phase systems architecture connecting `open-vgpu` and `Nodus Fabric`.

This blueprint defines how **open-vgpu** (Apache-2.0 open-source core) and **Nodus Fabric** (free-with-Nodus-account production runtime) achieve generational leadership over NVIDIA MPS, MIG, HAMi-core, and GPU-over-IP proxies across workstations, edge servers, Kubernetes clusters, and datacenter H100/B200 fleets.

---

## 1. Layered Language Architecture (Best Tool for Each Layer)

| Layer | Components | Language | Why |
| :--- | :--- | :--- | :--- |
| **Data Plane (CUDA/NVML/VMM Hot Path)** | `libopenvgpu.so`, `libnvgpu.so` v3, `libnvgpu_balloon.so`, `nvgpu_scrub` | **Pure C (zero CUDA headers)** | `0.0%` launch overhead (`7.37 µs` vs `7.43 µs` native on H100), zero GC pauses, compiles in 0.5 s with plain `gcc` on any Linux box. |
| **Control Plane & Instant CLI** | `open-vgpu-rs` (`rust/`) & future `nodus-fabricd` | **Rust** | Single ~1.5 MB static binary, `<2 ms` startup, zero Python runtime dependency, memory-safe sub-millisecond scheduling (`LithOS`-grade). |
| **Kubernetes & Container Ecosystem** | `integrations/k8s-device-plugin/` (Go), CDI v0.6.0 (`src/open_vgpu/cdi.py`), `nodusd` (Go) | **Go** | Native Kubelet Device Plugin & CDI ecosystem fit, acting as a drop-in crash-free replacement for HAMi-core. |
| **ML SDK & Benchmarks** | `open-vgpu` Python CLI, PyTorch/vLLM/SGLang harnesses | **Python** | Ergonomic for ML engineers without ever touching the CUDA execution hot path. |

---

## 2. The 5 Real-World Customer Adoption Wedges

| Wedge | Target User | Concrete Problem Solved | Entry Point |
| :--- | :--- | :--- | :--- |
| **1. Multi-User Dev, Notebooks & Labs** | Startups, universities, research labs with 1–8 GPUs & 10–30 engineers | Stop 1 Jupyter notebook from locking an entire $30k H100 or HP Z8 workstation at 5% utilization and isolate teammates from OOM crashes. | `open-vgpu-rs exec` / `docker run --device=open-vgpu.ai/gpu=...` / K8s DaemonSet |
| **2. Multi-Model AI App Packing** | Production AI apps & edge AI (healthcare, retail, defense) | Pack **Chat LLM + Embeddings + Reranker + Guardrail + Whisper/Vision** onto 1 GPU (3×–4× lower hardware cost) with **0.43 s L1 wake** and **CUDA VMM dynamic memory ballooning**. | `open-vgpu` CDI/K8s → `Nodus Fabric` (`VMMBalloonPool` + L1 Wake) |
| **3. Hybrid Inference + Background Training / Evals / RL** | AI product & post-training teams | Fill 60–80% off-peak & inter-burst inference headroom with LoRA fine-tuning, evals, and RL rollouts without hurting chat TTFT/TPOT (`+40%` free H100 compute within `0.64 ms` of solo TPOT). | `Nodus Fabric` (`VGPU_PRIORITY=foreground|background` lock-free beacon + `GPCPlacer`) |
| **4. Fast Parallel GPU CI/CD Runners** | ML infra & framework teams | Run 4–8 isolated GPU unit/eval test containers simultaneously on 1 CI GPU instead of paying for 8 idle CI GPUs. | `open-vgpu` Docker/CDI + K8s plugin |
| **5. Enterprise & Neocloud Idle Capacity Monetization** | Labs, startups, cloud credit holders, workstation fleets | Turn idle nights/weekends into secure compute with **4-layer zero-lateral-movement security**, `0.6 s` owner preemption, and verified `nvgpu_scrub` VRAM wipe. | Free upgrade from `open-vgpu` → `Nodus Fabric` + Nodus Compute |

---

## 3. Frontier Technical Moat (Implemented & Next Phases)

### Phase 1 — Distribution Wedge (**SHIPPED**)
- **Pure-C Zero-Header Virtualization (`libopenvgpu.so`):** 24/24 CUDA APIs across all 3 doors, virtualized `cuMemGetInfo` + `nvmlDeviceGetMemoryInfo` (boots vLLM v1 cleanly on A100 & H100 where Native MPS and HAMi-core both crashed!).
- **CDI v0.6.0 & Docker Wrapper (`src/open_vgpu/cdi.py`)** + **Go Kubernetes Device Plugin (`integrations/k8s-device-plugin/`)** + **Rust Native CLI & Ledger (`rust/`)**.
- **4-Layer Zero-Lateral-Movement Security (`SECURITY_ARCHITECTURE.md`):** Host-owned systemd eBPF `IPAddressDeny`, per-workload `netns`/`nftables` + RDMA deny, gVisor `runsc`/`childvm` cross-org gate, and strict OCI seccomp-bpf.

### Phase 2 — Elastic Memory & Adaptive Silicon QoS (**CORE IMPLEMENTED IN `nodus-fabric`**)
- **CUDA VMM Dynamic GPU Memory Ballooning (`shim/vmm_balloon.c`, `src/nodus_vgpu_pro/balloon.py` — Prism / `kvcached`-style):** Reserves contiguous virtual address space (`cuMemAddressReserve`) and elastically maps/unmaps physical 2 MiB VRAM granules (`cuMemCreate`/`cuMemMap`/`cuMemUnmap`) across co-located models in milliseconds without restarting processes.
- **Lock-Free Foreground-Beacon Adaptive QoS & CUDA Graph SM Accounting (`shim/nvgpu.c` v3):** Foreground interactive LLMs stamp a 5 ns monotonic shared-memory beacon (`fg_active_ns`), while background trainers yield to the latency-guard ceiling when chat is active (<25 ms) and burst to **100% full GPU** during lulls. Weighted `cuGraphLaunch` accounting closes HAMi-core's CUDA Graph SM bypass.
- **Crossbar-Port-Aware GPC SM Placement (`src/nodus_vgpu_pro/gpc_placer.py` — `GPCPlace`, Nov 2026 SOTA):** Dynamically chooses **GPC-Packed** (disjoint GPCs eliminating L2 crossbar queueing) vs. **GPC-Spread** across Ampere, Ada/RTX 6000, Hopper H100/H200, and Blackwell B200/B300.

### Phase 3 — Full GPU Operating System (Next Frontier)
- **Live CUDA VMM Integration into vLLM / SGLang KV-Cache Allocator:** Hook vLLM's PagedAttention block allocator directly into `libnvgpu_balloon.so` for zero-copy multi-model KV ballooning on live H100 & RTX PRO 6000 GPUs.
- **Sub-Kernel Atomization & TPC Stealing (`LithOS` / `Tally`-style):** PTX/SASS grid-splitting of oversized background training GEMMs so a 40 ms background kernel can never head-of-line block an interactive 5 ms decode step.
- **Full Rust Control Daemon (`nodus-fabricd`):** Migrate the remaining Python daemon/enclave loop into a single ~3 MB static Rust binary for sub-millisecond scheduling and native machine-code IP hardening.
- **Multi-Vendor Accelerator HAL:** Extend the same CDI/K8s/Rust control plane beyond NVIDIA CUDA (Ampere → Blackwell B300) to AMD ROCm (`libhip`), AWS Trainium, and Google TPU.
