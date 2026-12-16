/* SPDX-License-Identifier: Apache-2.0 */
/*
 * nodus_os_bridge.c — User-space read-only BPF map bridge + POSIX SHM fallback.
 *
 * Implements <10 ns lock-free seqlock reads over kernel-owned BPF_F_MMAPABLE
 * NodusPulse maps (PROT_READ) with transparent fallback to POSIX SHM on older
 * kernels or unprivileged containers, and zero runtime dependency on libbpf.so.
 */
#define _GNU_SOURCE
#include "nodus_os_bridge.h"
#include "../bpf/nodus_os_logic.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/bpf.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <time.h>
#include <unistd.h>

#ifndef __NR_bpf
#if defined(__x86_64__)
#define __NR_bpf 321
#elif defined(__aarch64__)
#define __NR_bpf 280
#endif
#endif

struct nodus_os_pulse_handle {
    nodus_os_pulse_backend_t backend;
    uint32_t gpu_id;
    int fd;
    int writable;
    size_t map_len;
    void *map_base;
    char shm_name[256];
};

static int sys_bpf(int cmd, union bpf_attr *attr, unsigned int size)
{
#ifdef __NR_bpf
    return (int)syscall(__NR_bpf, cmd, attr, size);
#else
    (void)cmd;
    (void)attr;
    (void)size;
    errno = ENOSYS;
    return -1;
#endif
}

static int bpf_obj_get_readonly(const char *path)
{
    union bpf_attr attr;
    memset(&attr, 0, sizeof(attr));
    attr.pathname = (uint64_t)(uintptr_t)path;
    attr.file_flags = BPF_F_RDONLY;
    int fd = sys_bpf(BPF_OBJ_GET, &attr, sizeof(attr));
    if (fd < 0 && errno == EINVAL) {
        /* Fallback for older kernels that reject file_flags on BPF_OBJ_GET */
        attr.file_flags = 0;
        fd = sys_bpf(BPF_OBJ_GET, &attr, sizeof(attr));
    }
    return fd;
}

static int bpf_obj_get_rw(const char *path)
{
    union bpf_attr attr;
    memset(&attr, 0, sizeof(attr));
    attr.pathname = (uint64_t)(uintptr_t)path;
    attr.file_flags = 0;
    return sys_bpf(BPF_OBJ_GET, &attr, sizeof(attr));
}

static uint64_t monotonic_ns_now(void)
{
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
        return 0ULL;
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static nodus_os_status_t errno_to_status(int err)
{
    switch (err) {
    case ENOENT: return NODUS_OS_ERR_NOENT;
    case EACCES:
    case EPERM:  return NODUS_OS_ERR_PERM;
    case ENOMEM: return NODUS_OS_ERR_NOMEM;
    case ENOSYS:
    case EOPNOTSUPP: return NODUS_OS_ERR_UNSUP;
    case EBUSY:  return NODUS_OS_ERR_BUSY;
    default:     return NODUS_OS_ERR_IO;
    }
}

static nodus_os_status_t open_bpf_mmap(const char *bpf_path,
                                       uint32_t gpu_id,
                                       nodus_os_pulse_handle_t *h)
{
    int fd = bpf_obj_get_readonly(bpf_path);
    if (fd < 0)
        return errno_to_status(errno);

    size_t page_sz = (size_t)sysconf(_SC_PAGESIZE);
    size_t min_len = (size_t)NODUS_OS_MAX_GPUS * sizeof(nodus_pulse_line_t);
    size_t map_len = ((min_len + page_sz - 1U) / page_sz) * page_sz;

    /* Kernel-owned BPF_F_MMAPABLE map MUST be mapped strictly PROT_READ */
    void *base = mmap(NULL, map_len, PROT_READ, MAP_SHARED, fd, 0);
    if (base == MAP_FAILED) {
        int err = errno;
        close(fd);
        return errno_to_status(err);
    }

    h->backend = NODUS_OS_BACKEND_BPF_MMAP;
    h->gpu_id = gpu_id;
    h->fd = fd;
    h->writable = 0;
    h->map_len = map_len;
    h->map_base = base;
    return NODUS_OS_OK;
}

static nodus_os_status_t open_file_mmap(const char *file_path,
                                        uint32_t gpu_id,
                                        nodus_os_pulse_handle_t *h)
{
    int fd = open(file_path, O_RDONLY | O_CLOEXEC);
    if (fd < 0)
        return errno_to_status(errno);

    struct stat st;
    if (fstat(fd, &st) != 0) {
        int err = errno;
        close(fd);
        return errno_to_status(err);
    }

    size_t needed = (size_t)(gpu_id + 1U) * sizeof(nodus_pulse_line_t);
    if ((size_t)st.st_size < needed) {
        close(fd);
        return NODUS_OS_ERR_INVALID;
    }

    void *base = mmap(NULL, (size_t)st.st_size, PROT_READ, MAP_SHARED, fd, 0);
    if (base == MAP_FAILED) {
        int err = errno;
        close(fd);
        return errno_to_status(err);
    }

    h->backend = NODUS_OS_BACKEND_FILE_MMAP;
    h->gpu_id = gpu_id;
    h->fd = fd;
    h->writable = 0;
    h->map_len = (size_t)st.st_size;
    h->map_base = base;
    return NODUS_OS_OK;
}

static nodus_os_status_t open_posix_shm(const char *shm_name,
                                        uint32_t gpu_id,
                                        int create,
                                        nodus_os_pulse_handle_t *h)
{
    if (!shm_name || shm_name[0] == '\0')
        return NODUS_OS_ERR_INVALID;

    char norm[256];
    if (shm_name[0] == '/')
        snprintf(norm, sizeof(norm), "%s", shm_name);
    else
        snprintf(norm, sizeof(norm), "/%s", shm_name);

    size_t map_len = (size_t)NODUS_OS_MAX_GPUS * sizeof(nodus_pulse_line_t);
    int flags = create ? (O_RDWR | O_CREAT) : O_RDWR;
    int fd = shm_open(norm, flags, 0600);
    int writable = 1;
    if (fd < 0 && !create) {
        fd = shm_open(norm, O_RDONLY, 0600);
        writable = 0;
    }
    if (fd < 0)
        return errno_to_status(errno);

    if (create) {
        if (ftruncate(fd, (off_t)map_len) != 0) {
            int err = errno;
            close(fd);
            return errno_to_status(err);
        }
    } else {
        struct stat st;
        if (fstat(fd, &st) == 0 && (size_t)st.st_size >= sizeof(nodus_pulse_line_t)) {
            if ((size_t)st.st_size < map_len)
                map_len = (size_t)st.st_size;
        }
    }

    int prot = writable ? (PROT_READ | PROT_WRITE) : PROT_READ;
    void *base = mmap(NULL, map_len, prot, MAP_SHARED, fd, 0);
    if (base == MAP_FAILED) {
        int err = errno;
        close(fd);
        return errno_to_status(err);
    }

    h->backend = NODUS_OS_BACKEND_POSIX_SHM;
    h->gpu_id = (map_len >= (size_t)(gpu_id + 1U) * sizeof(nodus_pulse_line_t)) ? gpu_id : 0U;
    h->fd = fd;
    h->writable = writable;
    h->map_len = map_len;
    h->map_base = base;
    snprintf(h->shm_name, sizeof(h->shm_name), "%s", norm);

    if (create && writable) {
        nodus_pulse_line_t *line =
            &((nodus_pulse_line_t *)h->map_base)[h->gpu_id];
        if (line->magic != NODUS_PULSE_MAGIC) {
            memset(line, 0, sizeof(*line));
            line->magic = NODUS_PULSE_MAGIC;
            line->version = NODUS_PULSE_ABI_VERSION;
            line->reserved[NODUS_PULSE_RSVD_GPU_ID] = h->gpu_id;
        }
    }
    return NODUS_OS_OK;
}

nodus_os_status_t nodus_os_pulse_open(const char *path,
                                      const char *fallback_shm,
                                      uint32_t gpu_id,
                                      int create_shm_if_fallback,
                                      nodus_os_pulse_handle_t **out_handle)
{
    if (!out_handle || gpu_id >= NODUS_OS_MAX_GPUS)
        return NODUS_OS_ERR_INVALID;

    *out_handle = NULL;
    nodus_os_pulse_handle_t *h = calloc(1, sizeof(*h));
    if (!h)
        return NODUS_OS_ERR_NOMEM;
    h->fd = -1;

    nodus_os_status_t st = NODUS_OS_ERR_INVALID;
    if (path && strncmp(path, "/sys/fs/bpf/", 12) == 0) {
        st = open_bpf_mmap(path, gpu_id, h);
        if (st != NODUS_OS_OK && fallback_shm && fallback_shm[0] != '\0')
            st = open_posix_shm(fallback_shm, gpu_id, create_shm_if_fallback, h);
    } else if (path && strncmp(path, "file://", 7) == 0) {
        st = open_file_mmap(path + 7, gpu_id, h);
    } else if (path && path[0] != '\0') {
        st = open_posix_shm(path, gpu_id, create_shm_if_fallback, h);
    } else if (fallback_shm && fallback_shm[0] != '\0') {
        st = open_posix_shm(fallback_shm, gpu_id, create_shm_if_fallback, h);
    }

    if (st != NODUS_OS_OK) {
        free(h);
        return st;
    }

    *out_handle = h;
    return NODUS_OS_OK;
}

void nodus_os_pulse_close(nodus_os_pulse_handle_t *handle, int unlink_shm)
{
    if (!handle)
        return;
    if (handle->map_base && handle->map_base != MAP_FAILED)
        munmap(handle->map_base, handle->map_len);
    if (handle->fd >= 0)
        close(handle->fd);
    if (unlink_shm && handle->backend == NODUS_OS_BACKEND_POSIX_SHM &&
        handle->shm_name[0] != '\0') {
        shm_unlink(handle->shm_name);
    }
    free(handle);
}

nodus_os_pulse_backend_t nodus_os_pulse_backend(const nodus_os_pulse_handle_t *handle)
{
    return handle ? handle->backend : NODUS_OS_BACKEND_NONE;
}

int nodus_os_pulse_is_kernel_backed(const nodus_os_pulse_handle_t *handle)
{
    return (handle && handle->backend == NODUS_OS_BACKEND_BPF_MMAP) ? 1 : 0;
}

const nodus_pulse_line_t *nodus_os_pulse_raw_line(const nodus_os_pulse_handle_t *handle)
{
    if (!handle || !handle->map_base)
        return NULL;
    return &((const nodus_pulse_line_t *)handle->map_base)[handle->gpu_id];
}

/* Lock-free seqlock reader matching runtime/src/nodus_pulse.cc memory ordering */
nodus_os_status_t nodus_os_pulse_read(const nodus_os_pulse_handle_t *handle,
                                      nodus_os_pulse_snapshot_t *out_snap)
{
    if (!handle || !handle->map_base || !out_snap)
        return NODUS_OS_ERR_INVALID;

    const nodus_pulse_line_t *line =
        &((const nodus_pulse_line_t *)handle->map_base)[handle->gpu_id];
    const _Atomic uint64_t *seq_ptr = (const _Atomic uint64_t *)&line->seq;

    for (unsigned int attempt = 0; attempt < 64U; ++attempt) {
        uint64_t s1 = atomic_load_explicit(seq_ptr, memory_order_acquire);
        if (s1 & 1ULL)
            continue;

        uint32_t magic = atomic_load_explicit((const _Atomic uint32_t *)&line->magic, memory_order_relaxed);
        uint32_t version = atomic_load_explicit((const _Atomic uint32_t *)&line->version, memory_order_relaxed);
        uint32_t prefill = atomic_load_explicit((const _Atomic uint32_t *)&line->prefill_active, memory_order_relaxed);
        uint32_t decode = atomic_load_explicit((const _Atomic uint32_t *)&line->decode_active, memory_order_relaxed);
        uint32_t ttft_ewma = atomic_load_explicit((const _Atomic uint32_t *)&line->ttft_ewma_us, memory_order_relaxed);
        uint32_t tpot_ewma = atomic_load_explicit((const _Atomic uint32_t *)&line->tpot_ewma_us, memory_order_relaxed);
        uint32_t ttft_slo = atomic_load_explicit((const _Atomic uint32_t *)&line->ttft_slo_us, memory_order_relaxed);
        uint32_t tpot_slo = atomic_load_explicit((const _Atomic uint32_t *)&line->tpot_slo_us, memory_order_relaxed);
        uint64_t last_ns = atomic_load_explicit((const _Atomic uint64_t *)&line->last_update_ns, memory_order_relaxed);

        uint32_t src_flags = atomic_load_explicit((const _Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_SOURCE_FLAGS], memory_order_relaxed);
        uint32_t inflight = atomic_load_explicit((const _Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_INFLIGHT_FENCES], memory_order_relaxed);
        uint32_t fence_ewma = atomic_load_explicit((const _Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_FENCE_EWMA_US], memory_order_relaxed);
        uint32_t done_lo = atomic_load_explicit((const _Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_FENCE_DONE_LO], memory_order_relaxed);
        uint32_t done_hi = atomic_load_explicit((const _Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_FENCE_DONE_HI], memory_order_relaxed);
        uint32_t gpu_id = atomic_load_explicit((const _Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_GPU_ID], memory_order_relaxed);

        atomic_thread_fence(memory_order_acquire);
        uint64_t s2 = atomic_load_explicit(seq_ptr, memory_order_relaxed);
        if (s1 == s2) {
            out_snap->seq = s1;
            out_snap->prefill_active = prefill;
            out_snap->decode_active = decode;
            out_snap->ttft_ewma_us = ttft_ewma;
            out_snap->tpot_ewma_us = tpot_ewma;
            out_snap->ttft_slo_us = ttft_slo;
            out_snap->tpot_slo_us = tpot_slo;
            out_snap->last_update_ns = last_ns;
            out_snap->phase = nodus_derive_phase(prefill, decode);
            out_snap->source_flags = src_flags;
            out_snap->inflight_fences = inflight;
            out_snap->fence_ewma_us = fence_ewma;
            out_snap->fences_completed = ((uint64_t)done_hi << 32) | (uint64_t)done_lo;
            out_snap->gpu_id = gpu_id;
            out_snap->valid = (magic == NODUS_PULSE_MAGIC && version == NODUS_PULSE_ABI_VERSION) ? 1U : 0U;
            return NODUS_OS_OK;
        }
    }
    return NODUS_OS_ERR_BUSY;
}

nodus_os_status_t nodus_os_pulse_publish_shm(nodus_os_pulse_handle_t *handle,
                                             uint32_t prefill_active,
                                             uint32_t decode_active,
                                             uint32_t observed_ttft_us,
                                             uint32_t observed_tpot_us,
                                             uint32_t ttft_slo_us,
                                             uint32_t tpot_slo_us)
{
    if (!handle || !handle->map_base)
        return NODUS_OS_ERR_INVALID;
    if (!handle->writable || handle->backend != NODUS_OS_BACKEND_POSIX_SHM)
        return NODUS_OS_ERR_PERM;

    nodus_pulse_line_t *line =
        &((nodus_pulse_line_t *)handle->map_base)[handle->gpu_id];
    _Atomic uint64_t *seq_ptr = (_Atomic uint64_t *)&line->seq;

    uint64_t s = atomic_load_explicit(seq_ptr, memory_order_relaxed);
    if (s & 1ULL)
        s += 1ULL;
    atomic_store_explicit(seq_ptr, s + 1ULL, memory_order_relaxed);
    atomic_thread_fence(memory_order_release);

    atomic_store_explicit((_Atomic uint32_t *)&line->magic, NODUS_PULSE_MAGIC, memory_order_relaxed);
    atomic_store_explicit((_Atomic uint32_t *)&line->version, NODUS_PULSE_ABI_VERSION, memory_order_relaxed);
    atomic_store_explicit((_Atomic uint32_t *)&line->prefill_active, prefill_active, memory_order_relaxed);
    atomic_store_explicit((_Atomic uint32_t *)&line->decode_active, decode_active, memory_order_relaxed);

    uint32_t prev_ttft = atomic_load_explicit((_Atomic uint32_t *)&line->ttft_ewma_us, memory_order_relaxed);
    uint32_t prev_tpot = atomic_load_explicit((_Atomic uint32_t *)&line->tpot_ewma_us, memory_order_relaxed);
    atomic_store_explicit((_Atomic uint32_t *)&line->ttft_ewma_us,
                          nodus_ewma_u32(prev_ttft, observed_ttft_us), memory_order_relaxed);
    atomic_store_explicit((_Atomic uint32_t *)&line->tpot_ewma_us,
                          nodus_ewma_u32(prev_tpot, observed_tpot_us), memory_order_relaxed);
    if (ttft_slo_us > 0U)
        atomic_store_explicit((_Atomic uint32_t *)&line->ttft_slo_us, ttft_slo_us, memory_order_relaxed);
    if (tpot_slo_us > 0U)
        atomic_store_explicit((_Atomic uint32_t *)&line->tpot_slo_us, tpot_slo_us, memory_order_relaxed);
    atomic_store_explicit((_Atomic uint64_t *)&line->last_update_ns, monotonic_ns_now(), memory_order_relaxed);
    atomic_store_explicit((_Atomic uint32_t *)&line->reserved[NODUS_PULSE_RSVD_GPU_ID], handle->gpu_id, memory_order_relaxed);

    atomic_store_explicit(seq_ptr, s + 2ULL, memory_order_release);
    return NODUS_OS_OK;
}

int nodus_os_should_throttle_best_effort(const nodus_os_pulse_snapshot_t *snap,
                                         uint32_t throttle_on_prefill,
                                         uint32_t throttle_on_tpot_breach)
{
    if (!snap || !snap->valid)
        return 0;
    if (throttle_on_prefill && snap->phase == NODUS_OS_PHASE_PREFILL)
        return 1;
    if (throttle_on_tpot_breach && snap->tpot_slo_us > 0U &&
        snap->tpot_ewma_us > snap->tpot_slo_us)
        return 1;
    return 0;
}

nodus_os_status_t nodus_os_quota_set(const char *quota_map_pin_path,
                                     uint64_t cgroup_id,
                                     const nodus_cgroup_quota_t *quota)
{
    if (!quota_map_pin_path || !quota)
        return NODUS_OS_ERR_INVALID;

    int fd = bpf_obj_get_rw(quota_map_pin_path);
    if (fd < 0)
        return errno_to_status(errno);

    union bpf_attr attr;
    memset(&attr, 0, sizeof(attr));
    attr.map_fd = (uint32_t)fd;
    attr.key = (uint64_t)(uintptr_t)&cgroup_id;
    attr.value = (uint64_t)(uintptr_t)quota;
    attr.flags = BPF_ANY;

    int rc = sys_bpf(BPF_MAP_UPDATE_ELEM, &attr, sizeof(attr));
    int err = errno;
    close(fd);
    return rc == 0 ? NODUS_OS_OK : errno_to_status(err);
}

nodus_os_status_t nodus_os_quota_get(const char *quota_map_pin_path,
                                     uint64_t cgroup_id,
                                     nodus_cgroup_quota_t *out_quota)
{
    if (!quota_map_pin_path || !out_quota)
        return NODUS_OS_ERR_INVALID;

    int fd = bpf_obj_get_readonly(quota_map_pin_path);
    if (fd < 0)
        return errno_to_status(errno);

    union bpf_attr attr;
    memset(&attr, 0, sizeof(attr));
    attr.map_fd = (uint32_t)fd;
    attr.key = (uint64_t)(uintptr_t)&cgroup_id;
    attr.value = (uint64_t)(uintptr_t)out_quota;

    int rc = sys_bpf(BPF_MAP_LOOKUP_ELEM, &attr, sizeof(attr));
    int err = errno;
    close(fd);
    return rc == 0 ? NODUS_OS_OK : errno_to_status(err);
}

nodus_os_status_t nodus_os_quota_delete(const char *quota_map_pin_path,
                                        uint64_t cgroup_id)
{
    if (!quota_map_pin_path)
        return NODUS_OS_ERR_INVALID;

    int fd = bpf_obj_get_rw(quota_map_pin_path);
    if (fd < 0)
        return errno_to_status(errno);

    union bpf_attr attr;
    memset(&attr, 0, sizeof(attr));
    attr.map_fd = (uint32_t)fd;
    attr.key = (uint64_t)(uintptr_t)&cgroup_id;

    int rc = sys_bpf(BPF_MAP_DELETE_ELEM, &attr, sizeof(attr));
    int err = errno;
    close(fd);
    return rc == 0 ? NODUS_OS_OK : errno_to_status(err);
}

nodus_os_status_t nodus_os_probe_host(nodus_os_host_caps_t *out_caps)
{
    if (!out_caps)
        return NODUS_OS_ERR_INVALID;

    memset(out_caps, 0, sizeof(*out_caps));

    struct utsname uts;
    if (uname(&uts) == 0) {
        unsigned int maj = 0, min = 0, pat = 0;
        if (sscanf(uts.release, "%u.%u.%u", &maj, &min, &pat) >= 2) {
            out_caps->kernel_major = maj;
            out_caps->kernel_minor = min;
            out_caps->kernel_patch = pat;
        }
    }

    if (access("/sys/kernel/btf/vmlinux", R_OK) == 0)
        out_caps->has_btf = 1U;
    if (access("/sys/fs/bpf", F_OK) == 0)
        out_caps->has_bpffs = 1U;
    if (access("/sys/kernel/sched_ext", F_OK) == 0)
        out_caps->has_sched_ext = 1U;

    FILE *f = fopen("/sys/kernel/security/lsm", "r");
    if (f) {
        char buf[512];
        if (fgets(buf, sizeof(buf), f) && strstr(buf, "bpf") != NULL)
            out_caps->has_bpf_lsm = 1U;
        fclose(f);
    }

    FILE *st = fopen("/proc/self/status", "r");
    if (st) {
        char line[256];
        while (fgets(line, sizeof(line), st)) {
            if (strncmp(line, "CapEff:", 7) == 0) {
                unsigned long long cap_eff = 0ULL;
                if (sscanf(line + 7, "%llx", &cap_eff) == 1) {
                    /* CAP_SYS_ADMIN = 21, CAP_BPF = 39 */
                    if ((cap_eff & (1ULL << 21)) || (cap_eff & (1ULL << 39)))
                        out_caps->has_cap_bpf = 1U;
                }
                break;
            }
        }
        fclose(st);
    }

    return NODUS_OS_OK;
}
