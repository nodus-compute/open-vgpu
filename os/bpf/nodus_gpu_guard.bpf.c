/* SPDX-License-Identifier: GPL-2.0 OR Apache-2.0 */
/*
 * nodus_gpu_guard.bpf.c — Layer 2 & 5: Unbypassable cgroup v2 VRAM Quota & Exit Scrub Guard
 *
 * Enforces hard per-cgroup VRAM caps and GPU device masks directly at the kernel
 * lsm/file_ioctl boundary (cannot be bypassed by static binaries, custom ELF
 * resolvers, or raw /dev/nvidia* / /dev/dri/renderD* ioctls), and automatically
 * reclaims quota + triggers host CE scrub via BPF_MAP_TYPE_RINGBUF on SIGKILL/exit.
 */
#include "nodus_bpf_compat.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>
#include "nodus_os_logic.h"

char LICENSE[] SEC("license") = "Dual BSD/GPL";

/* Per-cgroup v2 VRAM quota & workload class table (populated by K8s DRA / nodus-osd) */
struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, NODUS_OS_MAX_CGROUPS);
    __type(key, u64);
    __type(value, nodus_cgroup_quota_t);
} cgroup_vram_quota_map SEC(".maps");

/* Per-TGID VRAM usage for zero-leak teardown on SIGKILL / OOM-kill / nvidia_close */
struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, NODUS_OS_MAX_PIDS);
    __type(key, u32);
    __type(value, nodus_pid_vram_t);
} pid_vram_map SEC(".maps");

/* Control-plane ringbuf for OOM denials and process-exit CE scrub triggers */
struct {
    __uint(type, BPF_MAP_TYPE_RINGBUF);
    __uint(max_entries, NODUS_OS_RINGBUF_BYTES);
} nodus_events_rb SEC(".maps");

/* Conservative minimal user-space alloc header (size field at common offset for RM alloc) */
struct nodus_nv_alloc_probe {
    u32 hroot;
    u32 hparent;
    u32 hnew;
    u32 hclass;
    u64 size_hint;
};

static __always_inline void emit_event(u32 kind, u64 cgroup_id, u32 pid,
                                       u64 bytes, u64 limit_bytes,
                                       u32 gpu_mask, u32 status)
{
    nodus_os_event_t *ev = bpf_ringbuf_reserve(&nodus_events_rb, sizeof(*ev), 0);
    if (!ev)
        return;

    ev->timestamp_ns = bpf_ktime_get_ns();
    ev->cgroup_id = cgroup_id;
    ev->bytes = bytes;
    ev->limit_bytes = limit_bytes;
    ev->kind = kind;
    ev->pid = pid;
    ev->gpu_mask = gpu_mask;
    ev->status = status;
    bpf_ringbuf_submit(ev, 0);
}

/* Estimate allocation bytes for open-source GPU ioctl commands */
static __always_inline u64 probe_ioctl_alloc_bytes(u32 dev_major, u32 cmd, unsigned long arg)
{
    u32 ioc_type = nodus_ioc_type(cmd);
    u32 ioc_nr = nodus_ioc_nr(cmd);

    if (dev_major == NODUS_NVIDIA_CHAR_MAJOR && ioc_type == NODUS_NV_IOCTL_MAGIC) {
        if (ioc_nr == NODUS_NV_ESC_RM_ALLOC_MEMORY ||
            ioc_nr == NODUS_NV_ESC_RM_ALLOC ||
            ioc_nr == NODUS_NV_ESC_RM_VID_HEAP_CTRL) {
            struct nodus_nv_alloc_probe probe = {};
            if (arg != 0UL &&
                bpf_probe_read_user(&probe, sizeof(probe), (const void *)arg) == 0) {
                /* Sanity-bound read value (ignore bogus pointer values > 1 TiB) */
                if (probe.size_hint > 0ULL && probe.size_hint <= (1ULL << 40))
                    return probe.size_hint;
            }
            /* Default minimum page charge (64 KiB) for tracked allocation ioctls */
            return 65536ULL;
        }
    } else if (dev_major == NODUS_DRM_CHAR_MAJOR && ioc_type == NODUS_DRM_IOCTL_MAGIC) {
        if (ioc_nr >= NODUS_DRM_IOCTL_GEM_CREATE) {
            u64 gem_size = 0ULL;
            if (arg != 0UL &&
                bpf_probe_read_user(&gem_size, sizeof(gem_size), (const void *)arg) == 0) {
                if (gem_size > 0ULL && gem_size <= (1ULL << 40))
                    return gem_size;
            }
            return 65536ULL;
        }
    }
    return 0ULL;
}

/* LSM hook: file_ioctl — unbypassable fail-closed VRAM & GPU-mask admission */
SEC("lsm/file_ioctl")
int BPF_PROG(nodus_lsm_file_ioctl, struct file *file, unsigned int cmd, unsigned long arg)
{
    if (!file)
        return 0;

    struct inode *inode = BPF_CORE_READ(file, f_inode);
    if (!inode)
        return 0;

    u32 rdev = BPF_CORE_READ(inode, i_rdev);
    u32 major = nodus_dev_major(rdev);
    if (major != NODUS_NVIDIA_CHAR_MAJOR && major != NODUS_DRM_CHAR_MAJOR)
        return 0;

    u64 cgroup_id = bpf_get_current_cgroup_id();
    nodus_cgroup_quota_t *quota = bpf_map_lookup_elem(&cgroup_vram_quota_map, &cgroup_id);
    if (!quota)
        return 0; /* Unmanaged cgroup: pass through */

    u32 minor = nodus_dev_minor(rdev);
    u32 gpu_idx = minor < NODUS_OS_MAX_GPUS ? minor : 0U;
    u64 req_bytes = probe_ioctl_alloc_bytes(major, cmd, arg);

    int verdict = nodus_quota_check_admit(quota, req_bytes, gpu_idx);
    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);

    if (verdict < 0) {
        __sync_fetch_and_add(&quota->denied_count, 1ULL);
        emit_event(NODUS_EVT_QUOTA_DENIED, cgroup_id, tgid,
                   req_bytes, quota->limit_bytes, (1U << gpu_idx), (u32)(-verdict));
        return verdict; /* -ENOMEM or -EACCES: fail closed in kernel */
    }

    if (verdict > 0) {
        /* Audit-only breach: log event without blocking */
        emit_event(NODUS_EVT_QUOTA_DENIED, cgroup_id, tgid,
                   req_bytes, quota->limit_bytes, (1U << gpu_idx), 0U);
    }

    if (req_bytes > 0ULL) {
        nodus_pid_vram_t *ps = bpf_map_lookup_elem(&pid_vram_map, &tgid);
        if (!ps) {
            nodus_pid_vram_t init = {
                .cgroup_id = cgroup_id,
                .charged_bytes = 0ULL,
                .pending_bytes = 0ULL,
                .gpu_mask = (1U << gpu_idx),
                .active_fds = 1U,
            };
            bpf_map_update_elem(&pid_vram_map, &tgid, &init, BPF_ANY);
            ps = bpf_map_lookup_elem(&pid_vram_map, &tgid);
        }
        if (ps)
            nodus_quota_reserve(quota, ps, req_bytes, gpu_idx);
    }
    return 0;
}

/* Kretprobe: nvidia_unlocked_ioctl — commit or roll back reserved VRAM bytes */
SEC("kretprobe/nvidia_unlocked_ioctl")
int handle_nv_ioctl_ret(struct pt_regs *ctx)
{
    long ret = PT_REGS_RC(ctx);
    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);

    nodus_pid_vram_t *ps = bpf_map_lookup_elem(&pid_vram_map, &tgid);
    if (!ps || ps->pending_bytes == 0ULL)
        return 0;

    u64 cgroup_id = ps->cgroup_id;
    nodus_cgroup_quota_t *quota = bpf_map_lookup_elem(&cgroup_vram_quota_map, &cgroup_id);
    nodus_quota_finalize(quota, ps, (int)ret);
    return 0;
}

static __always_inline void reclaim_and_emit_scrub(u32 tgid)
{
    nodus_pid_vram_t *ps = bpf_map_lookup_elem(&pid_vram_map, &tgid);
    if (!ps)
        return;

    u64 cgroup_id = ps->cgroup_id;
    u32 gpu_mask = ps->gpu_mask;
    nodus_cgroup_quota_t *quota = bpf_map_lookup_elem(&cgroup_vram_quota_map, &cgroup_id);
    u64 reclaimed = nodus_quota_reclaim_pid(quota, ps);
    u64 limit_bytes = quota ? quota->limit_bytes : 0ULL;
    u32 flags = quota ? quota->flags : NODUS_QUOTA_FLAG_SCRUB_ON_EXIT;

    bpf_map_delete_elem(&pid_vram_map, &tgid);

    if (reclaimed > 0ULL) {
        emit_event(NODUS_EVT_QUOTA_RECLAIMED, cgroup_id, tgid,
                   reclaimed, limit_bytes, gpu_mask, 0U);
    }
    if ((flags & NODUS_QUOTA_FLAG_SCRUB_ON_EXIT) || gpu_mask != 0U) {
        emit_event(NODUS_EVT_PROCESS_EXIT_SCRUB, cgroup_id, tgid,
                   reclaimed, limit_bytes, gpu_mask, 0U);
    }
}

/* Tracepoint: sched_process_exit — instant zero-leak reclaim on SIGKILL / OOM-kill */
SEC("tp/sched/sched_process_exit")
int handle_process_exit(struct trace_event_raw_sched_process_template *ctx)
{
    u64 pid_tgid = bpf_get_current_pid_tgid();
    u32 pid = (u32)pid_tgid;
    u32 tgid = (u32)(pid_tgid >> 32);

    /* Only reclaim when the thread-group leader exits */
    if (pid != tgid)
        return 0;

    reclaim_and_emit_scrub(tgid);
    return 0;
}

/* Kprobe: nvidia_close — immediate reclaim & scrub trigger when GPU fd closes */
SEC("kprobe/nvidia_close")
int handle_nvidia_close(struct pt_regs *ctx)
{
    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);
    reclaim_and_emit_scrub(tgid);
    return 0;
}
