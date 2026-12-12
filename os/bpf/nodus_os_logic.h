/* SPDX-License-Identifier: Apache-2.0 OR GPL-2.0 */
/*
 * nodus_os_logic.h — Shared pure decision & accounting logic used identically by:
 *   1. Linux kernel eBPF programs (nodus_pulse_kern, nodus_gpu_guard, nodus_scx)
 *   2. User-space conformance & unit test harness (os/tests/test_quota_and_scx_logic.c)
 *
 * Keeping the core state machine header-only and side-effect-free guarantees
 * bit-exact parity between kernel BPF execution and deterministic userspace tests.
 */
#ifndef NODUS_OS_LOGIC_H
#define NODUS_OS_LOGIC_H

#include "../include/nodus_os_uapi.h"

#ifdef __BPF__
#define NODUS_INLINE static __always_inline
#else
#define NODUS_INLINE static inline
#endif

/* 0.75 * prev + 0.25 * sample EWMA (matches runtime/src/nodus_pulse.cc exactly) */
NODUS_INLINE uint32_t nodus_ewma_u32(uint32_t prev, uint32_t sample)
{
    if (sample == 0U)
        return prev;
    if (prev == 0U)
        return sample;
    return (uint32_t)(((uint64_t)prev * 3ULL + (uint64_t)sample + 2ULL) / 4ULL);
}

/* Derive pulse phase from active serving counters */
NODUS_INLINE uint32_t nodus_derive_phase(uint32_t prefill_active, uint32_t decode_active)
{
    if (prefill_active > 0U)
        return NODUS_OS_PHASE_PREFILL;
    if (decode_active > 0U)
        return NODUS_OS_PHASE_DECODE;
    return NODUS_OS_PHASE_IDLE;
}

/* Check whether an allocation of `req_bytes` on `gpu_idx` is permitted for `quota`.
 * Returns:
 *   0       : allowed (caller should reserve `req_bytes`)
 *  -13      : -EACCES (gpu_idx not in quota->gpu_mask when gpu_mask != 0)
 *  -12      : -ENOMEM (used_bytes + req_bytes > limit_bytes under ENFORCE flag)
 *   1       : audit-only breach (would exceed limit, but AUDIT_ONLY is set)
 */
NODUS_INLINE int nodus_quota_check_admit(const nodus_cgroup_quota_t *quota,
                                         uint64_t req_bytes,
                                         uint32_t gpu_idx)
{
    if (!quota)
        return 0;

    if (quota->gpu_mask != 0U && gpu_idx < NODUS_OS_MAX_GPUS) {
        if ((quota->gpu_mask & (1U << gpu_idx)) == 0U) {
            if (quota->flags & NODUS_QUOTA_FLAG_ENFORCE)
                return -13; /* -EACCES */
            if (quota->flags & NODUS_QUOTA_FLAG_AUDIT_ONLY)
                return 1;
        }
    }

    if (quota->limit_bytes == 0ULL)
        return 0;

    /* Overflow-safe check: req_bytes > limit_bytes || used_bytes > limit_bytes - req_bytes */
    if (req_bytes > quota->limit_bytes ||
        quota->used_bytes > (quota->limit_bytes - req_bytes)) {
        if (quota->flags & NODUS_QUOTA_FLAG_ENFORCE)
            return -12; /* -ENOMEM */
        if (quota->flags & NODUS_QUOTA_FLAG_AUDIT_ONLY)
            return 1;
    }
    return 0;
}

/* Reserve `req_bytes` optimistically on ioctl entry (updates used_bytes & peak_bytes) */
NODUS_INLINE void nodus_quota_reserve(nodus_cgroup_quota_t *quota,
                                      nodus_pid_vram_t *pid_state,
                                      uint64_t req_bytes,
                                      uint32_t gpu_idx)
{
    if (!quota || req_bytes == 0ULL)
        return;

    quota->used_bytes += req_bytes;
    if (quota->used_bytes > quota->peak_bytes)
        quota->peak_bytes = quota->used_bytes;

    if (pid_state) {
        pid_state->pending_bytes += req_bytes;
        if (gpu_idx < NODUS_OS_MAX_GPUS)
            pid_state->gpu_mask |= (1U << gpu_idx);
    }
}

/* Finalize pending reservation on ioctl exit (ret == 0 commits; ret != 0 rolls back) */
NODUS_INLINE void nodus_quota_finalize(nodus_cgroup_quota_t *quota,
                                       nodus_pid_vram_t *pid_state,
                                       int ioctl_ret)
{
    uint64_t pending;

    if (!pid_state || pid_state->pending_bytes == 0ULL)
        return;

    pending = pid_state->pending_bytes;
    pid_state->pending_bytes = 0ULL;

    if (ioctl_ret == 0) {
        pid_state->charged_bytes += pending;
    } else if (quota) {
        if (quota->used_bytes >= pending)
            quota->used_bytes -= pending;
        else
            quota->used_bytes = 0ULL;
    }
}

/* Reclaim all charged + pending VRAM for a dying PID (SIGKILL / OOM-kill / close).
 * Returns total reclaimed bytes. */
NODUS_INLINE uint64_t nodus_quota_reclaim_pid(nodus_cgroup_quota_t *quota,
                                              nodus_pid_vram_t *pid_state)
{
    uint64_t total;

    if (!pid_state)
        return 0ULL;

    total = pid_state->charged_bytes + pid_state->pending_bytes;
    pid_state->charged_bytes = 0ULL;
    pid_state->pending_bytes = 0ULL;

    if (quota && total > 0ULL) {
        if (quota->used_bytes >= total)
            quota->used_bytes -= total;
        else
            quota->used_bytes = 0ULL;
    }
    return total;
}

/* Determine whether sched_ext should throttle BEST_EFFORT GPU submitters based on
 * the current kernel NodusPulse line and scx_config. */
NODUS_INLINE int nodus_scx_should_throttle(const nodus_pulse_line_t *pulse,
                                           const nodus_scx_config_t *cfg)
{
    uint32_t phase;

    if (!pulse || !cfg)
        return 0;
    if (pulse->magic != NODUS_PULSE_MAGIC)
        return 0;

    phase = nodus_derive_phase(pulse->prefill_active, pulse->decode_active);
    if (cfg->throttle_on_prefill && phase == NODUS_OS_PHASE_PREFILL)
        return 1;

    if (cfg->throttle_on_tpot_breach &&
        pulse->tpot_slo_us > 0U &&
        pulse->tpot_ewma_us > pulse->tpot_slo_us)
        return 1;

    return 0;
}

/* Determine target DSQ and CPU slice for a task in scx_nodus. */
typedef struct nodus_scx_decision {
    uint64_t dsq_id;
    uint64_t slice_ns;
    uint64_t vtime_penalty_ns;
    uint32_t preempt_kick;
    uint32_t throttled;
} nodus_scx_decision_t;

NODUS_INLINE nodus_scx_decision_t nodus_scx_decide(uint32_t workload_class,
                                                   uint32_t is_gpu_submitter,
                                                   int pulse_throttled,
                                                   const nodus_scx_config_t *cfg)
{
    nodus_scx_decision_t d;
    uint64_t serv_slice = (cfg && cfg->serving_slice_ns) ? cfg->serving_slice_ns : 5000000ULL;
    uint64_t be_slice   = (cfg && cfg->best_effort_slice_ns) ? cfg->best_effort_slice_ns : 2000000ULL;
    uint64_t thr_slice  = (cfg && cfg->throttled_slice_ns) ? cfg->throttled_slice_ns : 250000ULL;
    uint64_t vtime_pen  = (cfg && cfg->throttled_vtime_pen_ns) ? cfg->throttled_vtime_pen_ns : 1000000ULL;

    d.dsq_id = NODUS_SCX_DSQ_BEST_EFFORT;
    d.slice_ns = be_slice;
    d.vtime_penalty_ns = 0ULL;
    d.preempt_kick = 0U;
    d.throttled = 0U;

    if (workload_class == NODUS_OS_CLASS_SERVING) {
        d.dsq_id = NODUS_SCX_DSQ_SERVING;
        d.slice_ns = serv_slice;
        if (is_gpu_submitter && (!cfg || cfg->enable_preempt_kick))
            d.preempt_kick = 1U;
        return d;
    }

    /* BEST_EFFORT class */
    if (pulse_throttled) {
        d.slice_ns = thr_slice;
        d.vtime_penalty_ns = vtime_pen;
        d.throttled = 1U;
    }
    return d;
}

/* Check whether `cpu` is within the GPU's PCIe-local NUMA CPU bitmask */
NODUS_INLINE int nodus_numa_cpu_is_local(const nodus_gpu_numa_info_t *info, int32_t cpu)
{
    if (!info || cpu < 0 || cpu >= 128)
        return 0;
    if (cpu < 64)
        return (int)((info->cpu_mask_lo >> (uint32_t)cpu) & 1ULL);
    return (int)((info->cpu_mask_hi >> (uint32_t)(cpu - 64)) & 1ULL);
}

#endif /* NODUS_OS_LOGIC_H */
