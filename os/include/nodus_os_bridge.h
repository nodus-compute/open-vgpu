/* SPDX-License-Identifier: Apache-2.0 */
/*
 * nodus_os_bridge.h — Drop-in user-space bridge between open-vgpu and
 * kernel-owned Nodus eBPF maps (with automatic POSIX SHM fallback).
 *
 * Zero runtime dependency on libbpf.so: uses Linux bpf() syscall directly
 * for BPF_OBJ_GET and map operations, and falls back to POSIX SHM when
 * running on older kernels or inside unprivileged containers.
 */
#ifndef NODUS_OS_BRIDGE_H
#define NODUS_OS_BRIDGE_H

#include "nodus_os_uapi.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum nodus_os_status {
    NODUS_OS_OK            = 0,
    NODUS_OS_ERR_INVALID   = -1,
    NODUS_OS_ERR_NOMEM     = -2,
    NODUS_OS_ERR_IO        = -3,
    NODUS_OS_ERR_NOENT     = -4,
    NODUS_OS_ERR_PERM      = -5,
    NODUS_OS_ERR_UNSUP     = -6,
    NODUS_OS_ERR_BUSY      = -7
} nodus_os_status_t;

typedef enum nodus_os_pulse_backend {
    NODUS_OS_BACKEND_NONE       = 0,
    NODUS_OS_BACKEND_BPF_MMAP   = 1, /* Kernel BPF_F_MMAPABLE map (PROT_READ) */
    NODUS_OS_BACKEND_POSIX_SHM  = 2, /* User-space POSIX shm_open fallback */
    NODUS_OS_BACKEND_FILE_MMAP  = 3  /* File-backed read-only mmap (test/fixture) */
} nodus_os_pulse_backend_t;

typedef struct nodus_os_pulse_snapshot {
    uint64_t seq;
    uint32_t prefill_active;
    uint32_t decode_active;
    uint32_t ttft_ewma_us;
    uint32_t tpot_ewma_us;
    uint32_t ttft_slo_us;
    uint32_t tpot_slo_us;
    uint64_t last_update_ns;
    uint32_t phase;            /* enum nodus_os_pulse_phase */
    uint32_t source_flags;     /* NODUS_PULSE_SRC_* */
    uint32_t inflight_fences;  /* Hardware dma_fence queue depth */
    uint32_t fence_ewma_us;    /* Hardware dma_fence completion EWMA */
    uint64_t fences_completed; /* Cumulative hardware fences signaled */
    uint32_t gpu_id;
    uint32_t valid;            /* 1 if magic & version matched */
} nodus_os_pulse_snapshot_t;

typedef struct nodus_os_pulse_handle nodus_os_pulse_handle_t;

/* Open a NodusPulse reader (or writer for POSIX SHM fallback).
 *
 * Resolution order when `path` is provided:
 *   1. If `path` starts with "/sys/fs/bpf/": tries bpf(BPF_OBJ_GET) + PROT_READ mmap.
 *      If that fails (e.g. ENOENT/EPERM/ENOSYS) and `fallback_shm` is non-NULL,
 *      transparently falls back to POSIX SHM `fallback_shm`.
 *   2. If `path` starts with "file://": opens the backing file read-only and mmaps it
 *      with PROT_READ (used for deterministic userspace tests & benchmarks).
 *   3. Otherwise: opens POSIX SHM `path` (creating it if `create_shm_if_fallback` != 0).
 */
nodus_os_status_t nodus_os_pulse_open(const char *path,
                                      const char *fallback_shm,
                                      uint32_t gpu_id,
                                      int create_shm_if_fallback,
                                      nodus_os_pulse_handle_t **out_handle);

void nodus_os_pulse_close(nodus_os_pulse_handle_t *handle, int unlink_shm);

nodus_os_pulse_backend_t nodus_os_pulse_backend(const nodus_os_pulse_handle_t *handle);

/* Returns 1 if backed by a read-only kernel BPF map, 0 otherwise. */
int nodus_os_pulse_is_kernel_backed(const nodus_os_pulse_handle_t *handle);

/* Returns the raw mapped address (const) for diagnostics/testing. */
const nodus_pulse_line_t *nodus_os_pulse_raw_line(const nodus_os_pulse_handle_t *handle);

/* Lock-free <10 ns seqlock snapshot read (x86-64 TSO + ARM64 acquire/release safe). */
nodus_os_status_t nodus_os_pulse_read(const nodus_os_pulse_handle_t *handle,
                                      nodus_os_pulse_snapshot_t *out_snap);

/* Publish an update to a writable POSIX SHM fallback handle (returns PERM on PROT_READ BPF map). */
nodus_os_status_t nodus_os_pulse_publish_shm(nodus_os_pulse_handle_t *handle,
                                             uint32_t prefill_active,
                                             uint32_t decode_active,
                                             uint32_t observed_ttft_us,
                                             uint32_t observed_tpot_us,
                                             uint32_t ttft_slo_us,
                                             uint32_t tpot_slo_us);

/* Compute whether a BEST_EFFORT submitter should yield based on a pulse snapshot. */
int nodus_os_should_throttle_best_effort(const nodus_os_pulse_snapshot_t *snap,
                                         uint32_t throttle_on_prefill,
                                         uint32_t throttle_on_tpot_breach);

/* Kernel BPF map quota helpers for K8s DRA / nodus-osd (direct bpf() syscall, no libbpf). */
nodus_os_status_t nodus_os_quota_set(const char *quota_map_pin_path,
                                     uint64_t cgroup_id,
                                     const nodus_cgroup_quota_t *quota);

nodus_os_status_t nodus_os_quota_get(const char *quota_map_pin_path,
                                     uint64_t cgroup_id,
                                     nodus_cgroup_quota_t *out_quota);

nodus_os_status_t nodus_os_quota_delete(const char *quota_map_pin_path,
                                        uint64_t cgroup_id);

/* Probe host kernel capabilities (kernel version, BTF, BPF LSM, sched_ext, bpffs). */
typedef struct nodus_os_host_caps {
    uint32_t kernel_major;
    uint32_t kernel_minor;
    uint32_t kernel_patch;
    uint32_t has_btf;
    uint32_t has_bpffs;
    uint32_t has_bpf_lsm;
    uint32_t has_sched_ext;
    uint32_t has_cap_bpf;
} nodus_os_host_caps_t;

nodus_os_status_t nodus_os_probe_host(nodus_os_host_caps_t *out_caps);

#ifdef __cplusplus
}
#endif

#endif /* NODUS_OS_BRIDGE_H */
