/* SPDX-License-Identifier: GPL-2.0 OR Apache-2.0 */
/*
 * nodus_scx.bpf.c — Layer 1: sched_ext GPU-Aware CPU/GPU Co-Scheduler (scx_nodus)
 *
 * Linux 6.12+ struct_ops scheduler that reads the kernel-owned NodusPulse map and
 * cgroup workload classes to:
 *   1. Bias SERVING GPU submission threads to PCIe/NUMA-local CPUs (select_cpu).
 *   2. Dispatch SERVING submitters directly via SCX_DSQ_LOCAL + SCX_KICK_PREEMPT
 *      so background data-loaders/tokenizers never stall serving GPU launches.
 *   3. Throttle BEST_EFFORT tasks (shorter slice + vtime deferral) when NodusPulse
 *      reports PREFILL or TPOT > TPOT SLO, eliminating 100 us user-space polling.
 */
#include "nodus_bpf_compat.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_tracing.h>
#include <bpf/bpf_core_read.h>
#include "nodus_os_logic.h"

char LICENSE[] SEC("license") = "Dual BSD/GPL";

/* Shared read-only NodusPulse telemetry map (same ABI as nodus_pulse_kern) */
struct {
    __uint(type, BPF_MAP_TYPE_ARRAY);
    __uint(max_entries, NODUS_OS_MAX_GPUS);
    __uint(map_flags, BPF_F_MMAPABLE);
    __type(key, u32);
    __type(value, nodus_pulse_line_t);
} nodus_pulse_map SEC(".maps");

/* Shared cgroup workload class map */
struct {
    __uint(type, BPF_MAP_TYPE_HASH);
    __uint(max_entries, NODUS_OS_MAX_CGROUPS);
    __type(key, u64);
    __type(value, nodus_cgroup_quota_t);
} cgroup_vram_quota_map SEC(".maps");

/* Per-task GPU submission state (BPF_MAP_TYPE_TASK_STORAGE) */
struct {
    __uint(type, BPF_MAP_TYPE_TASK_STORAGE);
    __uint(map_flags, BPF_F_NO_PREALLOC);
    __type(key, int);
    __type(value, nodus_gpu_task_state_t);
} gpu_task_map SEC(".maps");

/* GPU -> PCIe-local NUMA CPU mask map */
struct {
    __uint(type, BPF_MAP_TYPE_ARRAY);
    __uint(max_entries, NODUS_OS_MAX_GPUS);
    __type(key, u32);
    __type(value, nodus_gpu_numa_info_t);
} gpu_numa_map SEC(".maps");

/* Scheduler configuration (key 0) */
struct {
    __uint(type, BPF_MAP_TYPE_ARRAY);
    __uint(max_entries, 1);
    __type(key, u32);
    __type(value, nodus_scx_config_t);
} scx_config_map SEC(".maps");

/* Scheduler live telemetry counters (key 0) */
struct {
    __uint(type, BPF_MAP_TYPE_ARRAY);
    __uint(max_entries, 1);
    __type(key, u32);
    __type(value, nodus_scx_stats_t);
} scx_stats_map SEC(".maps");

static __always_inline nodus_scx_config_t *get_scx_cfg(void)
{
    u32 zero = 0U;
    return bpf_map_lookup_elem(&scx_config_map, &zero);
}

static __always_inline nodus_scx_stats_t *get_scx_stats(void)
{
    u32 zero = 0U;
    return bpf_map_lookup_elem(&scx_stats_map, &zero);
}

static __always_inline u32 task_workload_class(struct task_struct *p, u32 *out_gpu_id,
                                               u32 *out_is_submitter)
{
    nodus_gpu_task_state_t *ts = bpf_task_storage_get(&gpu_task_map, p, 0, 0);
    u64 now = bpf_ktime_get_ns();
    nodus_scx_config_t *cfg = get_scx_cfg();
    u64 window = (cfg && cfg->submitter_window_ns) ? cfg->submitter_window_ns : 50000000ULL; /* 50ms */

    if (ts) {
        *out_gpu_id = ts->gpu_id < NODUS_OS_MAX_GPUS ? ts->gpu_id : 0U;
        if ((ts->flags & NODUS_TASK_FLAG_GPU_SUBMITTER) ||
            (ts->last_kickoff_ns > 0ULL && now > ts->last_kickoff_ns &&
             (now - ts->last_kickoff_ns) <= window)) {
            *out_is_submitter = 1U;
        }
        return ts->workload_class;
    }

    *out_gpu_id = 0U;
    *out_is_submitter = 0U;

    u64 cgroup_id = bpf_get_current_cgroup_id();
    nodus_cgroup_quota_t *q = bpf_map_lookup_elem(&cgroup_vram_quota_map, &cgroup_id);
    if (q)
        return q->workload_class;
    return NODUS_OS_CLASS_BEST_EFFORT;
}

SEC("struct_ops/nodus_select_cpu")
s32 BPF_PROG(nodus_select_cpu, struct task_struct *p, s32 prev_cpu, u64 wake_flags)
{
    bool is_idle = false;
    u32 gpu_id = 0U;
    u32 is_sub = 0U;
    u32 wclass = task_workload_class(p, &gpu_id, &is_sub);
    nodus_scx_config_t *cfg = get_scx_cfg();
    nodus_scx_stats_t *stats = get_scx_stats();

    /* Bias SERVING GPU submitters to PCIe-local NUMA CPUs when configured */
    if (wclass == NODUS_OS_CLASS_SERVING && is_sub &&
        (!cfg || cfg->enable_numa_affinity)) {
        nodus_gpu_numa_info_t *numa = bpf_map_lookup_elem(&gpu_numa_map, &gpu_id);
        if (numa) {
            if (nodus_numa_cpu_is_local(numa, prev_cpu)) {
                if (stats)
                    __sync_fetch_and_add(&stats->numa_local_hits, 1ULL);
                return prev_cpu;
            }
            if (numa->preferred_cpu < 128U) {
                if (stats)
                    __sync_fetch_and_add(&stats->numa_local_hits, 1ULL);
                return (s32)numa->preferred_cpu;
            }
        }
    }

    s32 cpu = scx_bpf_select_cpu_dfl(p, prev_cpu, wake_flags, &is_idle);
    if (is_idle) {
        u64 slice = (wclass == NODUS_OS_CLASS_SERVING && cfg && cfg->serving_slice_ns)
                    ? cfg->serving_slice_ns : SCX_SLICE_DFL;
        scx_bpf_dispatch(p, SCX_DSQ_LOCAL, slice, 0);
    }
    return cpu;
}

SEC("struct_ops/nodus_enqueue")
void BPF_PROG(nodus_enqueue, struct task_struct *p, u64 enq_flags)
{
    u32 gpu_id = 0U;
    u32 is_sub = 0U;
    u32 wclass = task_workload_class(p, &gpu_id, &is_sub);
    nodus_scx_config_t *cfg = get_scx_cfg();
    nodus_scx_stats_t *stats = get_scx_stats();
    nodus_pulse_line_t *pulse = bpf_map_lookup_elem(&nodus_pulse_map, &gpu_id);

    int throttled = nodus_scx_should_throttle(pulse, cfg);
    nodus_scx_decision_t dec = nodus_scx_decide(wclass, is_sub, throttled, cfg);

    if (dec.dsq_id == NODUS_SCX_DSQ_SERVING) {
        if (stats)
            __sync_fetch_and_add(&stats->serving_dispatches, 1ULL);
        scx_bpf_dispatch(p, NODUS_SCX_DSQ_SERVING, dec.slice_ns, enq_flags);
        if (dec.preempt_kick) {
            if (stats)
                __sync_fetch_and_add(&stats->preempt_kicks, 1ULL);
            scx_bpf_kick_cpu((s32)bpf_get_smp_processor_id(), SCX_KICK_PREEMPT);
        }
        return;
    }

    if (stats)
        __sync_fetch_and_add(&stats->best_effort_dispatches, 1ULL);

    if (dec.throttled) {
        if (stats)
            __sync_fetch_and_add(&stats->best_effort_throttled, 1ULL);
        u64 vtime = BPF_CORE_READ(p, scx.dsq_vtime) + dec.vtime_penalty_ns;
        scx_bpf_dispatch_vtime(p, NODUS_SCX_DSQ_BEST_EFFORT, dec.slice_ns, vtime, enq_flags);
    } else {
        scx_bpf_dispatch(p, NODUS_SCX_DSQ_BEST_EFFORT, dec.slice_ns, enq_flags);
    }
}

SEC("struct_ops/nodus_dispatch")
void BPF_PROG(nodus_dispatch, s32 cpu, struct task_struct *prev)
{
    /* Strict priority: always drain SERVING DSQ before BEST_EFFORT DSQ */
    if (scx_bpf_consume(NODUS_SCX_DSQ_SERVING))
        return;

    scx_bpf_consume(NODUS_SCX_DSQ_BEST_EFFORT);
}

SEC("struct_ops/nodus_init")
s32 BPF_PROG(nodus_init)
{
    s32 ret = scx_bpf_create_dsq(NODUS_SCX_DSQ_SERVING, -1);
    if (ret < 0)
        return ret;
    return scx_bpf_create_dsq(NODUS_SCX_DSQ_BEST_EFFORT, -1);
}

SEC("struct_ops/nodus_exit")
void BPF_PROG(nodus_exit, struct scx_exit_info *ei)
{
    /* Clean exit hook; kernel automatically restores default CFS/EEVDF */
}

SEC(".struct_ops.link")
struct sched_ext_ops nodus_scx_ops = {
    .select_cpu = (void *)nodus_select_cpu,
    .enqueue    = (void *)nodus_enqueue,
    .dispatch   = (void *)nodus_dispatch,
    .init       = (void *)nodus_init,
    .exit       = (void *)nodus_exit,
    .name       = "nodus_scx",
};
