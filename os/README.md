# Nodus OS-Level vGPU Primitives (Phase 1 / Tier A)

Stock Linux 6.12+ eBPF CO-RE primitives that move GPU telemetry, VRAM quota enforcement, and CPU/GPU co-scheduling into the Linux kernel with **zero kernel patches** and **zero vendor SDK headers**.

## Components

| Component | Path | Kernel Hooks / Maps | Purpose |
| :--- | :--- | :--- | :--- |
| **`nodus_pulse_kern`** | `os/bpf/nodus_pulse_kern.bpf.c` | `tp/dma_fence/dma_fence_init`, `tp/dma_fence/dma_fence_signaled`, `kprobe/nvidia_unlocked_ioctl`, `uprobe/cuLaunchKernel`, `uprobe/cuGraphLaunch` -> `BPF_MAP_TYPE_ARRAY` (`BPF_F_MMAPABLE`) | Hardware-fence-driven `NodusPulse` telemetry bus. Pinned read-only (`0444`) at `/sys/fs/bpf/nodus/pulse_map` using the exact 128-byte wire layout of `open-vgpu`'s `nodus_pulse_line_t`. |
| **`nodus_gpu_guard`** | `os/bpf/nodus_gpu_guard.bpf.c` | `lsm/file_ioctl`, `kretprobe/nvidia_unlocked_ioctl`, `tp/sched/sched_process_exit`, `kprobe/nvidia_close` -> `cgroup_vram_quota_map`, `pid_vram_map`, `nodus_events_rb` | Unbypassable per-cgroup v2 VRAM & GPU-mask guard (blocks static binaries & raw `/dev/nvidia*` / `/dev/dri/renderD*` ioctls with `-ENOMEM`/`-EACCES`). Reclaims quota atomically on `SIGKILL`/OOM-kill and emits `NODUS_EVT_PROCESS_EXIT_SCRUB` over ringbuf. |
| **`nodus_scx`** | `os/bpf/nodus_scx.bpf.c` | `SEC(".struct_ops.link")` `struct sched_ext_ops` (`select_cpu`, `enqueue`, `dispatch`, `init`, `exit`) | `sched_ext` GPU-aware CPU/GPU co-scheduler. Routes `SERVING` GPU submitters to PCIe/NUMA-local CPUs + `NODUS_SCX_DSQ_SERVING` with `SCX_KICK_PREEMPT`, and throttles `BEST_EFFORT` tasks when `NodusPulse` reports `PREFILL` or `tpot_ewma_us > tpot_slo_us`. |
| **`libnodus_os_bridge`** | `os/src/nodus_os_bridge.c` | Direct `bpf()` syscall (`BPF_OBJ_GET` + `PROT_READ` `mmap`), zero `libbpf.so` runtime dependency | Drop-in bridge for `open-vgpu` (`NodusPulse` / `NodusYield` / K8s DRA). Sub-10 ns lock-free seqlock reads over kernel BPF maps with transparent fallback to POSIX SHM on older kernels or unprivileged containers. |
| **`nodus-osd`** | `os/src/nodus_osd.c` | `libbpf` loader, map pinner (`0444` pulse / `0600` quota), ringbuf event consumer | Host control daemon (`probe`, `daemon`, `set-quota`, `read-pulse`). |

## Build & Test

```bash
# Requires clang, llvm, libbpf-dev, libelf-dev, zlib1g-dev, gcc, g++
make -C os HAVE_LIBBPF=1 test test-asan test-tsan
```

## Host Kernel Requirements (Live In-Kernel Attachment)

- **Tier A telemetry + guard (`nodus_pulse_kern` + `nodus_gpu_guard`):** Linux 6.12+ (or 6.1+ with `CONFIG_DEBUG_INFO_BTF=y`, `CONFIG_BPF_LSM=y`, `lsm=...,bpf` boot parameter, mounted `/sys/fs/bpf`, and `CAP_BPF` + `CAP_SYS_ADMIN`).
- **Tier A `sched_ext` co-scheduler (`nodus_scx`):** Linux 6.12+ with `CONFIG_SCHED_CLASS_EXT=y`.
- On older kernels or unprivileged containers without `CAP_BPF`, `libnodus_os_bridge` automatically falls back to user-space POSIX SHM with zero breaking API changes.
