/* SPDX-License-Identifier: Apache-2.0 */
/*
 * test_quota_and_scx_logic.c — Deterministic conformance tests for the shared
 * kernel eBPF decision & accounting logic (os/bpf/nodus_os_logic.h).
 */
#include "../bpf/nodus_os_logic.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_quota_admission_and_overflow(void)
{
    nodus_cgroup_quota_t q;
    memset(&q, 0, sizeof(q));
    q.limit_bytes = 1024ULL * 1024ULL * 1024ULL; /* 1 GiB */
    q.workload_class = NODUS_OS_CLASS_BEST_EFFORT;
    q.gpu_mask = (1U << 0) | (1U << 2); /* GPUs 0 and 2 only */
    q.flags = NODUS_QUOTA_FLAG_ENFORCE | NODUS_QUOTA_FLAG_SCRUB_ON_EXIT;

    /* Allowed on GPU 0 */
    assert(nodus_quota_check_admit(&q, 512ULL * 1024ULL * 1024ULL, 0) == 0);
    /* Denied on GPU 1 (-EACCES = -13) */
    assert(nodus_quota_check_admit(&q, 1024ULL, 1) == -13);
    /* Exact limit allowed */
    assert(nodus_quota_check_admit(&q, q.limit_bytes, 2) == 0);
    /* 1 byte over limit -> -ENOMEM (-12) */
    assert(nodus_quota_check_admit(&q, q.limit_bytes + 1ULL, 0) == -12);
    /* Integer overflow guard -> -ENOMEM (-12) */
    q.used_bytes = 100ULL;
    assert(nodus_quota_check_admit(&q, UINT64_MAX, 0) == -12);

    /* Audit-only mode returns +1 instead of negative errno */
    q.flags = NODUS_QUOTA_FLAG_AUDIT_ONLY;
    assert(nodus_quota_check_admit(&q, q.limit_bytes, 0) == 1);
    assert(nodus_quota_check_admit(&q, 1024ULL, 1) == 1);

    printf("PASS: test_quota_admission_and_overflow\n");
}

static void test_quota_commit_rollback_and_sigkill_reclaim(void)
{
    nodus_cgroup_quota_t q;
    nodus_pid_vram_t p1, p2;
    memset(&q, 0, sizeof(q));
    memset(&p1, 0, sizeof(p1));
    memset(&p2, 0, sizeof(p2));

    q.limit_bytes = 1000ULL;
    q.flags = NODUS_QUOTA_FLAG_ENFORCE | NODUS_QUOTA_FLAG_SCRUB_ON_EXIT;

    /* PID 1 allocates 400 bytes -> succeeds */
    assert(nodus_quota_check_admit(&q, 400ULL, 0) == 0);
    nodus_quota_reserve(&q, &p1, 400ULL, 0);
    assert(q.used_bytes == 400ULL && q.peak_bytes == 400ULL);
    nodus_quota_finalize(&q, &p1, 0);
    assert(p1.charged_bytes == 400ULL && p1.pending_bytes == 0ULL);

    /* PID 2 attempts 500 bytes -> driver ioctl fails (-EINVAL), must roll back! */
    assert(nodus_quota_check_admit(&q, 500ULL, 0) == 0);
    nodus_quota_reserve(&q, &p2, 500ULL, 0);
    assert(q.used_bytes == 900ULL && q.peak_bytes == 900ULL);
    nodus_quota_finalize(&q, &p2, -22);
    assert(q.used_bytes == 400ULL && p2.charged_bytes == 0ULL && p2.pending_bytes == 0ULL);

    /* PID 1 allocates another 300 bytes -> in-flight when SIGKILL arrives! */
    assert(nodus_quota_check_admit(&q, 300ULL, 0) == 0);
    nodus_quota_reserve(&q, &p1, 300ULL, 0);
    assert(q.used_bytes == 700ULL);

    /* SIGKILL triggers sched_process_exit -> reclaims both charged (400) + pending (300) */
    uint64_t reclaimed = nodus_quota_reclaim_pid(&q, &p1);
    assert(reclaimed == 700ULL);
    assert(q.used_bytes == 0ULL);
    assert(p1.charged_bytes == 0ULL && p1.pending_bytes == 0ULL);

    printf("PASS: test_quota_commit_rollback_and_sigkill_reclaim\n");
}

static void test_scx_scheduling_and_numa(void)
{
    nodus_scx_config_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.serving_slice_ns = 5000000ULL;
    cfg.best_effort_slice_ns = 2000000ULL;
    cfg.throttled_slice_ns = 250000ULL;
    cfg.throttled_vtime_pen_ns = 1500000ULL;
    cfg.enable_preempt_kick = 1U;
    cfg.enable_numa_affinity = 1U;
    cfg.throttle_on_prefill = 1U;
    cfg.throttle_on_tpot_breach = 1U;

    nodus_pulse_line_t pulse;
    memset(&pulse, 0, sizeof(pulse));
    pulse.magic = NODUS_PULSE_MAGIC;
    pulse.version = NODUS_PULSE_ABI_VERSION;
    pulse.tpot_slo_us = 20000U;

    /* Idle -> not throttled */
    assert(nodus_scx_should_throttle(&pulse, &cfg) == 0);
    nodus_scx_decision_t d = nodus_scx_decide(NODUS_OS_CLASS_BEST_EFFORT, 1, 0, &cfg);
    assert(d.dsq_id == NODUS_SCX_DSQ_BEST_EFFORT);
    assert(d.slice_ns == cfg.best_effort_slice_ns);
    assert(d.throttled == 0U && d.preempt_kick == 0U);

    /* PREFILL active -> throttled for BEST_EFFORT, preempt-kicked for SERVING submitter */
    pulse.prefill_active = 1U;
    assert(nodus_scx_should_throttle(&pulse, &cfg) == 1);
    d = nodus_scx_decide(NODUS_OS_CLASS_BEST_EFFORT, 1, 1, &cfg);
    assert(d.throttled == 1U);
    assert(d.slice_ns == cfg.throttled_slice_ns);
    assert(d.vtime_penalty_ns == cfg.throttled_vtime_pen_ns);

    d = nodus_scx_decide(NODUS_OS_CLASS_SERVING, 1, 1, &cfg);
    assert(d.dsq_id == NODUS_SCX_DSQ_SERVING);
    assert(d.slice_ns == cfg.serving_slice_ns);
    assert(d.preempt_kick == 1U && d.throttled == 0U);

    /* Decode with TPOT > SLO -> throttled */
    pulse.prefill_active = 0U;
    pulse.decode_active = 2U;
    pulse.tpot_ewma_us = 25000U;
    assert(nodus_scx_should_throttle(&pulse, &cfg) == 1);

    /* NUMA locality bitmask checks */
    nodus_gpu_numa_info_t numa;
    memset(&numa, 0, sizeof(numa));
    numa.numa_node = 1U;
    numa.preferred_cpu = 64U;
    numa.cpu_mask_lo = (1ULL << 3);
    numa.cpu_mask_hi = (1ULL << 0) | (1ULL << 5); /* CPUs 64 and 69 */
    assert(nodus_numa_cpu_is_local(&numa, 3) == 1);
    assert(nodus_numa_cpu_is_local(&numa, 4) == 0);
    assert(nodus_numa_cpu_is_local(&numa, 64) == 1);
    assert(nodus_numa_cpu_is_local(&numa, 69) == 1);
    assert(nodus_numa_cpu_is_local(&numa, 70) == 0);
    assert(nodus_numa_cpu_is_local(&numa, -1) == 0);
    assert(nodus_numa_cpu_is_local(&numa, 128) == 0);

    /* EWMA parity */
    assert(nodus_ewma_u32(0, 1000) == 1000);
    assert(nodus_ewma_u32(1000, 0) == 1000);
    assert(nodus_ewma_u32(1000, 2000) == 1250);

    printf("PASS: test_scx_scheduling_and_numa\n");
}

int main(void)
{
    test_quota_admission_and_overflow();
    test_quota_commit_rollback_and_sigkill_reclaim();
    test_scx_scheduling_and_numa();
    return 0;
}
