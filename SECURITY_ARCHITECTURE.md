# Open-vGPU & Nodus Fabric — Security & Isolation Architecture

This document defines the honest, defense-in-depth security model for **open-vgpu** (open-source single-org GPU slicing) and **Nodus Fabric / Nodus Compute** (multi-tenant production isolation).

## Core Principle: Encryption Is Not Isolation
End-to-end encryption protects data in transit, **not** lateral movement inside a host network or across shared GPU hardware. Nodus enforces **four independent, host-kernel- and hardware-backed boundaries**, owned locally by the host administrator.

## 1. Zero-Lateral Host Agent Firewall (Stops Control-Plane / Agent Pivot)
- **`open-vgpu` local mode:** Runs **100% locally / air-gapped** with zero outbound network connections.
- **`nodus-fabric.service`:** Enforces systemd cgroup eBPF `IPAddressDeny=any` + `IPAddressAllow=127.0.0.1/8 ::1` + `NoNewPrivileges=yes` + `ProtectSystem=strict` + `ProtectHome=yes` (communicates exclusively over local root-only Unix sockets).
- **`nodusd.service`:** Uses outbound-only mTLS (zero inbound firewall ports) inside a host-owned systemd cgroup eBPF firewall dropping RFC 1918 LANs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), CGNAT (`100.64.0.0/10`), cloud IMDS (`169.254.0.0/16`), and IPv6 ULA/link-local (`fc00::/7`, `fe80::/10`), allowing only loopback, the isolated container subnet (`10.89.0.0/16`), and explicit host `/32` DNS resolvers.
- **Host-owned policy (`/etc/nodus/host-security-policy.json`):** Owned by host `root:root`; the control plane cannot weaken host-local isolation rules.

## 2. Per-Workload Network & RDMA Isolation (Stops Workload → LAN Pivot)
- Each workload runs in an isolated Linux network namespace (`netns`) with atomic `nftables` rules dropping all RFC 1918, CGNAT, IMDS (`169.254.169.254`), loopback, and host IPs; allow-list egress uses a DNS-rebinding-proof CONNECT proxy.
- Forbidden host devices & sockets (`/dev/infiniband/*`, `/dev/rdma*`, `/dev/mem`, `/dev/kmem`, `/dev/kvm`, `/dev/fuse`, `/var/run/docker.sock`, `/run/containerd`, `/run/systemd`, `/etc/nodus`, `/root`, `/home`) are rejected fail-closed so RDMA/InfiniBand or host sockets cannot bypass IP firewalling.

## 3. Sandbox Kernel, Seccomp-BPF & Anti-`LD_PRELOAD`-Bypass
- **Software `LD_PRELOAD` slicing (`libopenvgpu.so` / `libnvgpu.so`) is for same-organization workloads only.** A statically linked binary or raw `/dev/nvidia*` `ioctl()` can bypass userspace `LD_PRELOAD`.
- All **cross-organization external workloads** fail closed on bare `runc` and require **gVisor (`runsc` + `nvproxy`, mediating every `/dev/nvidia*` `ioctl` outside the tenant process)** or a **KVM microVM (`childvm`/VFIO)**, plus non-root UID (`65532:65532`), read-only rootfs, `no_new_privs`, stripped loader-hijack env vars (`LD_PRELOAD`, `LD_AUDIT`, `LD_LIBRARY_PATH`, `CUDA_INJECTION64_PATH`), and a strict OCI seccomp-bpf syscall blocklist (`io_uring_*`, `bpf`, `ptrace`, `unshare`, `setns`, `keyctl`, `userfaultfd`, etc.).

## 4. Honest 3-Tier GPU Isolation Contract

| Tier | Workload Boundary | Enforcement |
| :--- | :--- | :--- |
| **Same-Org Software (`open-vgpu` / `Nodus Fabric`)** | One org packing its own models, notebooks, and training (including non-MIG RTX / workstation / L40S GPUs) | Pure C CUDA/NVML VRAM fencing (`0.0%` overhead) + `netns`/`nftables` + non-root + seccomp |
| **Cross-Org Concurrent (Datacenter)** | Distinct orgs running concurrently on one datacenter GPU | **NVIDIA Hardware MIG** + **gVisor (`runsc`/`nvproxy`)** or **`childvm`** + verified `nvgpu_scrub` |
| **Cross-Org Non-MIG / Confidential** | Distinct orgs sharing a non-MIG GPU, or regulated workloads | **Whole-GPU temporal exclusivity** inside `childvm`/`runsc` + `0.6 s` owner reclaim + mandatory verified `nvgpu_scrub` VRAM wipe + **NVIDIA Hardware CC (`CC=ON`)** on H100/B200 |
