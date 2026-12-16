/* SPDX-License-Identifier: GPL-2.0 OR Apache-2.0 */
/*
 * nodus_pulse_kern.bpf.c — Layer 4: Hardware-Fence Telemetry Bus (NodusPulse in Kernel)
 *
 * Tracks true GPU hardware fence lifecycle (dma_fence_init -> dma_fence_signaled),
 * driver kickoff ioctls, and optional CUDA launch uprobes, publishing into a
 * BPF_F_MMAPABLE 128-byte seqlock array pinned read-only at /sys/fs/bpf/nodus/pulse_map.
 */
#include "nodus_bpf_compat.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>
#include "nodus_os_logic.h"

char LICENSE[] SEC("license") = "Dual BSD/GPL";

/* Hardware fence tracking key (context + seqno uniquely identifies a dma_fence) */
struct nodus_fence_key {
    u32 context;
    u32 seqno;
};

struct nodus_fence_val {
    u64 start_ns;
    u64 cgroup_id;
    u32 gpu_id;
    u32 workload_class;
};

/* Primary mmap-able 128-byte NodusPulse array (1 entry per GPU, pinned PROT_READ) */
struct {
    __uint(type, BPF_MAP_TYPE_ARRAY);
    __uint(max_entries, NODUS_OS_MAX_GPUS);
    __uint(map_flags, BPF_F_MMAPABLE);
    __type(key, u32);
    __type(value, nodus_pulse_line_t);
} nodus_pulse_map SEC(".maps");

/* In-flight dma_fence tracker for true GPU-resident execution duration */
struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, NODUS_OS_MAX_FENCES);
    __type(key, struct nodus_fence_key);
    __type(value, struct nodus_fence_val);
} inflight_fences SEC(".maps");

/* Shared cgroup workload class & quota map (pinned by nodus-osd / K8s DRA) */
struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, NODUS_OS_MAX_CGROUPS);
    __type(key, u64);
    __type(value, nodus_cgroup_quota_t);
} cgroup_vram_quota_map SEC(".maps");

/* Per-PID last observed GPU index (populated on ioctl kickoff) */
struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, NODUS_OS_MAX_PIDS);
    __type(key, u32);
    __type(value, u32);
} pid_gpu_map SEC(".maps");

/* Ringbuf for slow-fence alerts */
struct {
    __uint(type, BPF_MAP_TYPE_RINGBUF);
    __uint(max_entries, NODUS_OS_RINGBUF_BYTES);
} nodus_events_rb SEC(".maps");

static __always_inline u32 resolve_gpu_id(u32 tgid)
{
    u32 *gpu = bpf_map_lookup_elem(&pid_gpu_map, &tgid);
    if (gpu && *gpu < NODUS_OS_MAX_GPUS)
        return *gpu;
    return 0U;
}

static __always_inline u32 resolve_workload_class(u64 cgroup_id)
{
    nodus_cgroup_quota_t *q = bpf_map_lookup_elem(&cgroup_vram_quota_map, &cgroup_id);
    if (q)
        return q->workload_class;
    return NODUS_OS_CLASS_BEST_EFFORT;
}

/* Seqlock write begin/end matching runtime/src/nodus_pulse.cc memory ordering */
static __always_inline void pulse_seqlock_begin(nodus_pulse_line_t *line)
{
    __sync_fetch_and_add(&line->seq, 1ULL);
    asm volatile("" ::: "memory"); /* BPF atomic fetch_add provides full HW fence */
    line->magic = NODUS_PULSE_MAGIC;
    line->version = NODUS_PULSE_ABI_VERSION;
    line->lock_word = 0ULL; /* kernel-owned: no userspace spinlock needed */
}

static __always_inline void pulse_seqlock_end(nodus_pulse_line_t *line, u64 now_ns)
{
    line->last_update_ns = now_ns;
    asm volatile("" ::: "memory"); /* BPF atomic fetch_add provides full HW fence */
    __sync_fetch_and_add(&line->seq, 1ULL);
}

/* Tracepoint: dma_fence_init — hardware GPU command fence created */
SEC("tp/dma_fence/dma_fence_init")
int handle_dma_fence_init(struct trace_event_raw_dma_fence *ctx)
{
    u64 now = bpf_ktime_get_ns();
    u64 cgroup_id = bpf_get_current_cgroup_id();
    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);
    u32 gpu_id = resolve_gpu_id(tgid);
    u32 wclass = resolve_workload_class(cgroup_id);

    struct nodus_fence_key key = {
        .context = ctx->context,
        .seqno = ctx->seqno,
    };
    struct nodus_fence_val val = {
        .start_ns = now,
        .cgroup_id = cgroup_id,
        .gpu_id = gpu_id,
        .workload_class = wclass,
    };
    bpf_map_update_elem(&inflight_fences, &key, &val, BPF_ANY);

    nodus_pulse_line_t *line = bpf_map_lookup_elem(&nodus_pulse_map, &gpu_id);
    if (!line)
        return 0;

    pulse_seqlock_begin(line);
    line->reserved[NODUS_PULSE_RSVD_SOURCE_FLAGS] |=
        (NODUS_PULSE_SRC_KERNEL_BPF | NODUS_PULSE_SRC_DMA_FENCE);
    line->reserved[NODUS_PULSE_RSVD_GPU_ID] = gpu_id;
    line->reserved[NODUS_PULSE_RSVD_INFLIGHT_FENCES] += 1U;
    if (wclass == NODUS_OS_CLASS_SERVING) {
        /* Serving fence in flight: bump decode_active if no prefill burst active */
        if (line->prefill_active == 0U)
            line->decode_active += 1U;
    }
    pulse_seqlock_end(line, now);
    return 0;
}

/* Tracepoint: dma_fence_signaled — hardware GPU IRQ signaled completion */
SEC("tp/dma_fence/dma_fence_signaled")
int handle_dma_fence_signaled(struct trace_event_raw_dma_fence *ctx)
{
    u64 now = bpf_ktime_get_ns();
    struct nodus_fence_key key = {
        .context = ctx->context,
        .seqno = ctx->seqno,
    };

    struct nodus_fence_val *val = bpf_map_lookup_elem(&inflight_fences, &key);
    if (!val)
        return 0;

    u32 gpu_id = val->gpu_id < NODUS_OS_MAX_GPUS ? val->gpu_id : 0U;
    u32 wclass = val->workload_class;
    u64 cgroup_id = val->cgroup_id;
    u64 dur_ns = now > val->start_ns ? (now - val->start_ns) : 0ULL;
    u32 dur_us = (u32)(dur_ns / 1000ULL);
    if (dur_us == 0U && dur_ns > 0ULL)
        dur_us = 1U;

    bpf_map_delete_elem(&inflight_fences, &key);

    nodus_pulse_line_t *line = bpf_map_lookup_elem(&nodus_pulse_map, &gpu_id);
    if (!line)
        return 0;

    pulse_seqlock_begin(line);
    if (line->reserved[NODUS_PULSE_RSVD_INFLIGHT_FENCES] > 0U)
        line->reserved[NODUS_PULSE_RSVD_INFLIGHT_FENCES] -= 1U;

    line->reserved[NODUS_PULSE_RSVD_FENCE_EWMA_US] =
        nodus_ewma_u32(line->reserved[NODUS_PULSE_RSVD_FENCE_EWMA_US], dur_us);

    u64 done = ((u64)line->reserved[NODUS_PULSE_RSVD_FENCE_DONE_HI] << 32) |
               (u64)line->reserved[NODUS_PULSE_RSVD_FENCE_DONE_LO];
    done += 1ULL;
    line->reserved[NODUS_PULSE_RSVD_FENCE_DONE_LO] = (u32)(done & 0xFFFFFFFFULL);
    line->reserved[NODUS_PULSE_RSVD_FENCE_DONE_HI] = (u32)(done >> 32);

    if (wclass == NODUS_OS_CLASS_SERVING) {
        if (line->prefill_active > 0U) {
            line->ttft_ewma_us = nodus_ewma_u32(line->ttft_ewma_us, dur_us);
            line->prefill_active -= 1U;
        } else {
            line->tpot_ewma_us = nodus_ewma_u32(line->tpot_ewma_us, dur_us);
            if (line->decode_active > 0U)
                line->decode_active -= 1U;
        }

        /* Emit slow-fence telemetry event if hardware fence exceeded TPOT SLO */
        if (line->tpot_slo_us > 0U && dur_us > line->tpot_slo_us) {
            nodus_os_event_t *ev = bpf_ringbuf_reserve(&nodus_events_rb, sizeof(*ev), 0);
            if (ev) {
                ev->timestamp_ns = now;
                ev->cgroup_id = cgroup_id;
                ev->bytes = 0ULL;
                ev->limit_bytes = (u64)line->tpot_slo_us;
                ev->kind = NODUS_EVT_FENCE_SLOW;
                ev->pid = (u32)(bpf_get_current_pid_tgid() >> 32);
                ev->gpu_mask = (1U << gpu_id);
                ev->status = dur_us;
                bpf_ringbuf_submit(ev, 0);
            }
        }
    }
    pulse_seqlock_end(line, now);
    return 0;
}

/* Kprobe: nvidia_unlocked_ioctl — track per-PID GPU affinity & submission kickoffs */
SEC("kprobe/nvidia_unlocked_ioctl")
int handle_nv_ioctl_kickoff(struct pt_regs *ctx)
{
    struct file *filp = (struct file *)PT_REGS_PARM1(ctx);
    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);
    u32 gpu_id = 0U;

    if (filp) {
        struct inode *inode = BPF_CORE_READ(filp, f_inode);
        if (inode) {
            u32 rdev = BPF_CORE_READ(inode, i_rdev);
            u32 minor = nodus_dev_minor(rdev);
            if (minor < NODUS_OS_MAX_GPUS)
                gpu_id = minor;
        }
    }

    bpf_map_update_elem(&pid_gpu_map, &tgid, &gpu_id, BPF_ANY);

    nodus_pulse_line_t *line = bpf_map_lookup_elem(&nodus_pulse_map, &gpu_id);
    if (!line)
        return 0;

    u64 now = bpf_ktime_get_ns();
    pulse_seqlock_begin(line);
    line->reserved[NODUS_PULSE_RSVD_SOURCE_FLAGS] |=
        (NODUS_PULSE_SRC_KERNEL_BPF | NODUS_PULSE_SRC_IOCTL_KICKOFF);
    line->reserved[NODUS_PULSE_RSVD_KICKOFF_COUNT] += 1U;
    pulse_seqlock_end(line, now);
    return 0;
}

/* Optional uprobe: cuLaunchKernel — tags SERVING prefill bursts when attached */
SEC("uprobe/cuLaunchKernel")
int handle_uprobe_launch_kernel(struct pt_regs *ctx)
{
    u64 cgroup_id = bpf_get_current_cgroup_id();
    if (resolve_workload_class(cgroup_id) != NODUS_OS_CLASS_SERVING)
        return 0;

    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);
    u32 gpu_id = resolve_gpu_id(tgid);
    nodus_pulse_line_t *line = bpf_map_lookup_elem(&nodus_pulse_map, &gpu_id);
    if (!line)
        return 0;

    u64 now = bpf_ktime_get_ns();
    pulse_seqlock_begin(line);
    line->reserved[NODUS_PULSE_RSVD_SOURCE_FLAGS] |=
        (NODUS_PULSE_SRC_KERNEL_BPF | NODUS_PULSE_SRC_UPROBE_PHASE);
    line->reserved[NODUS_PULSE_RSVD_UPROBE_HINTS] += 1U;
    line->prefill_active += 1U;
    pulse_seqlock_end(line, now);
    return 0;
}

/* Optional uprobe: cuGraphLaunch — tags SERVING decode graph replays */
SEC("uprobe/cuGraphLaunch")
int handle_uprobe_graph_launch(struct pt_regs *ctx)
{
    u64 cgroup_id = bpf_get_current_cgroup_id();
    if (resolve_workload_class(cgroup_id) != NODUS_OS_CLASS_SERVING)
        return 0;

    u32 tgid = (u32)(bpf_get_current_pid_tgid() >> 32);
    u32 gpu_id = resolve_gpu_id(tgid);
    nodus_pulse_line_t *line = bpf_map_lookup_elem(&nodus_pulse_map, &gpu_id);
    if (!line)
        return 0;

    u64 now = bpf_ktime_get_ns();
    pulse_seqlock_begin(line);
    line->reserved[NODUS_PULSE_RSVD_SOURCE_FLAGS] |=
        (NODUS_PULSE_SRC_KERNEL_BPF | NODUS_PULSE_SRC_UPROBE_PHASE);
    line->reserved[NODUS_PULSE_RSVD_UPROBE_HINTS] += 1U;
    line->decode_active += 1U;
    pulse_seqlock_end(line, now);
    return 0;
}
