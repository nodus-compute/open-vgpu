# Open-vGPU & Nodus Fabric — Security & Isolation Architecture

This document defines the honest, defense-in-depth security model for **open-vgpu** (open-source single-org GPU slicing) and **Nodus Fabric / Nodus Compute** (multi-tenant production isolation).

## Core Principle: Encryption Is Not Isolation
End-to-end encryption protects data in transit and secrets at rest, **not** lateral movement inside a host network or across shared GPU hardware. Nodus combines local authenticated encryption for credentials and checkpoints with **four independent, host-kernel- and hardware-backed runtime boundaries**, owned locally by the host administrator.

## 1. Zero-Lateral Host Agent Firewall (Stops Control-Plane / Agent Pivot)
- **`open-vgpu` local mode:** Runs **100% locally / air-gapped** with zero required outbound network connections. Local HTTP consoles (`open-vgpu ui` and `open-vgpu serve`) bind strictly to loopback by default, reject non-loopback `Host` and cross-site `Sec-Fetch-Site` DNS-rebinding requests, enforce SHA-256 script Content Security Policy headers without `'unsafe-inline'`, and redact capability fragments from unauthenticated status endpoints.
- **`nodus-fabric.service`:** Enforces systemd cgroup eBPF `IPAddressDeny=any` + `IPAddressAllow=127.0.0.1/8 ::1` + `NoNewPrivileges=yes` + `ProtectSystem=strict` + `ProtectHome=yes` (communicates exclusively over local root-only Unix sockets verified via `SO_PEERCRED`).
- **`nodusd.service`:** Uses outbound-only mTLS (zero inbound firewall ports) inside a host-owned systemd cgroup eBPF firewall dropping RFC 1918 LANs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), CGNAT (`100.64.0.0/10`), cloud IMDS (`169.254.0.0/16`), and IPv6 ULA/link-local (`fc00::/7`, `fe80::/10`), allowing only loopback, the isolated container subnet (`10.89.0.0/16`), and explicit host `/32` DNS resolvers.
- **Host-owned policy (`/etc/nodus/host-security-policy.json`):** Owned by host `root:root`, ensuring the control plane cannot weaken host-local isolation rules.

## 2. Per-Workload Network & RDMA Isolation (Stops Workload -> LAN Pivot)
- Each workload runs in an isolated Linux network namespace (`netns`) with atomic `nftables` rules dropping all RFC 1918, CGNAT, IMDS (`169.254.169.254`), loopback, and host IPs. Allow-listed egress traverses a DNS-rebinding-proof CONNECT proxy.
- Forbidden host devices and sockets (`/dev/infiniband/*`, `/dev/rdma*`, `/dev/mem`, `/dev/kmem`, `/dev/kvm`, `/dev/fuse`, `/var/run/docker.sock`, `/run/containerd`, `/run/systemd`, `/etc/nodus`, `/root`, `/home`) are rejected fail-closed so RDMA/InfiniBand or host sockets cannot bypass IP firewalling.

## 3. Sandbox Kernel, Seccomp-BPF & Anti-`LD_PRELOAD`-Bypass
- **Software `LD_PRELOAD` slicing (`libopenvgpu.so` / `libnvgpu.so`) is for same-organization workloads only.** A statically linked binary or raw `/dev/nvidia*` `ioctl()` can bypass userspace `LD_PRELOAD`.
- Local `open-vgpu slice run` and the Kubernetes mutating admission webhook scrub dynamic loader and ordinal limit overrides (`LD_AUDIT`, `CUDA_INJECTION64_PATH`, `CUDA_INJECTION32_PATH`, `NV_COMPUTE_SANITIZER_*`, `CU_HOOK_*`, `CUDA_MPS_*`, `CUDA_DEVICE_MEMORY_LIMIT_0..15`, `VGPU_RESERVE`, and writable `/tmp` or `/dev/shm` `LD_LIBRARY_PATH` segments) before launching workloads.
- All **cross-organization external workloads** fail closed on bare `runc` and require **gVisor (`runsc` + `nvproxy`, mediating every `/dev/nvidia*` `ioctl` outside the tenant process)** or a **KVM microVM (`childvm`/VFIO)**, plus non-root UID (`65532:65532`), read-only rootfs, `no_new_privs`, stripped loader-hijack env vars, and a strict OCI seccomp-bpf syscall blocklist (`io_uring_*`, `bpf`, `ptrace`, `unshare`, `setns`, `keyctl`, `userfaultfd`).

## 4. At-Rest Secret Vault, Checkpoint Sealing & Hardened Transport (`v0.4.0`)
- **Zero-Dependency RFC 8439 ChaCha20-Poly1305 AEAD Vault (`open_vgpu.crypto`):** Stored fleet write tokens (`ovgpu_wt_...`), fleet capability view keys (`ovgpu_vk_...`), and Nodus Cloud API keys are encrypted at rest inside purpose-bound ChaCha20-Poly1305 AEAD envelopes using 256-bit keys derived via RFC 5869 HKDF-SHA256 (backed by `$CREDENTIALS_DIRECTORY/open_vgpu_master_key`, `OPEN_VGPU_MASTER_KEY_FILE`, or an auto-provisioned `0400` `<state_dir>/.master.key`) or `PBKDF2-HMAC-SHA256` (`>= 600,000` iterations) for passphrase-sealed envelopes (`open-vgpu crypto seal` / `open`).
- **Tamper-Evident Checkpoint & Artifact Sealing (`open-vgpu crypto seal-checkpoint` / `verify-checkpoint`):** Computes chunked `O_NOFOLLOW` SHA-256 file manifests over model checkpoints and AEAD-seals the manifest to detect silent bit flips, truncation, symlink injection, missing shards, or extra files before resume.
- **Symlink-Safe Atomic Writes (`O_CREAT | O_EXCL | O_NOFOLLOW`):** State directories enforce `0700` permissions, and private tokens, SQLite authority files (`-wal`, `-shm`), and temporary files enforce `0600` file descriptors before writing a single byte to eliminate `write -> chmod` TOCTOU windows.
- **Hardened Outbound HTTPS & Webhook TLS:** All Python outbound clients enforce `https://` for non-loopback targets, `TLSv1.2+` certificate verification, `ProxyHandler({})` ambient-proxy isolation, and zero-redirect bearer-token protection (`301/302/303/307/308` blocked fail-closed). The Kubernetes admission webhook enforces TLS 1.3 with dynamic certificate hot-reload on Secret rotation.
- **RFC 8032 Ed25519 Offline License Verification:** Enterprise offline license keys reject small-order torsion public keys (`[8]A == identity`), verify curve point equality in constant time via `hmac.compare_digest`, and validate strict non-boolean claim types.

## 5. Pre-Deployment GPU Ecosystem CVE Auditing (`open-vgpu security-audit`)
`open-vgpu security-audit` (and `--manifest <workload.yaml>`) performs deterministic zero-dependency checks against verified GPU infrastructure CVEs and architectural bypasses:
- **NVIDIA Container Toolkit Escapes:** Flags host `nvidia-ctk < 1.17.8` vulnerable to `CVE-2025-23266` (NVIDIAScape `LD_PRELOAD` OCI hook root escape), `CVE-2025-23359`, and `CVE-2024-0132`, and generates native CDI v0.6.0 specs.
- **Loader, `envFrom` & Shadow-Mount Bypasses:** Audits `containers`, `initContainers` (including native sidecars), and `ephemeralContainers` for `LD_AUDIT`, `CUDA_INJECTION*_PATH`, `CU_HOOK_*`, `envFrom` quota smuggling, `/etc/ld.so.preload` and `/opt/open-vgpu` shadow mounts, YAML anchor/alias obfuscation, and fractional + `nvidia.com/gpu` split-brain definitions.
- **Distributed ML & Inference Engine RCE Vectors:** Flags exposed unauthenticated Ray `:8265`/`:10001` endpoints (`CVE-2023-48022` ShadowRay) and `RAY_USE_TLS=0`, vulnerable `vLLM < 0.8.0` (`CVE-2025-29783`), `SGLang < 0.5.10` (`CVE-2026-3059`), `Triton < 25.08` (`CVE-2025-23311`, `CVE-2025-23316`, `CVE-2025-23319`), `Ollama < 0.1.34` (`CVE-2024-37032`) and `0.0.0.0:11434` exposure (`CVE-2024-28224`), `SkyPilot < 0.13.1` (`CVE-2026-75481`), shared hostPath ZeroMQ `pickle` IPC sockets, unpinned `--trust-remote-code` (`GHSA-2pc9-4j83-qjmr`), HAMi `/tmp/vgpu` shared lock mounts, and NVIDIA MPS `/tmp/nvidia-mps` fault-domain sharing.

## 6. Honest 3-Tier GPU Isolation Contract

| Tier | Workload Boundary | Enforcement |
| :--- | :--- | :--- |
| **Same-Org Software (`open-vgpu` / `Nodus Fabric`)** | One org packing its own models, notebooks, and training (including non-MIG RTX / workstation / L40S GPUs) | Pure C CUDA/NVML VRAM fencing (`+0.08%` p50 launch overhead) + `netns`/`nftables` + non-root + seccomp |
| **Cross-Org Concurrent (Datacenter)** | Distinct orgs running concurrently on one datacenter GPU | **NVIDIA Hardware MIG** + **gVisor (`runsc`/`nvproxy`)** or **`childvm`** + verified `nvgpu_scrub` |
| **Cross-Org Non-MIG / Confidential** | Distinct orgs sharing a non-MIG GPU, or regulated workloads | **Whole-GPU temporal exclusivity** inside `childvm`/`runsc` + `0.6 s` owner reclaim + mandatory verified `nvgpu_scrub` VRAM wipe + **NVIDIA Hardware CC (`CC=ON`)** on H100/B200 |
