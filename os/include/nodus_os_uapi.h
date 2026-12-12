/* SPDX-License-Identifier: Apache-2.0 OR GPL-2.0 */
/*
 * nodus_os_uapi.h — Shared Linux Kernel eBPF <-> User-Space UAPI for Nodus vGPU OS Primitives.
 *
 * Strict C11 / C++20 compatible (-pedantic -Werror) with zero vendor SDK header dependencies.
 *
 * ABI parity:
 *   `nodus_pulse_line_t` is byte-for-byte identical (128 bytes, two 64B cache lines)
 *   to `nodus_pulse_line_t` in open-vgpu (`runtime/include/nodus_open_vgpu.h`),
 *   allowing unmodified open-vgpu readers to consume kernel-owned BPF_F_MMAPABLE
 *   telemetry maps with PROT_READ and <10 ns lock-free seqlock reads.
 */
#ifndef NODUS_OS_UAPI_H
#define NODUS_OS_UAPI_H

#ifndef __BPF__
#include <stdint.h>
#include <stddef.h>
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* ============================================================================
 * 1. Versioning, Limits & Default BPF Pin Paths
 * ============================================================================ */
#define NODUS_OS_UAPI_VERSION       1U
#define NODUS_PULSE_MAGIC           0x4E444350U /* "NDCP" */
#define NODUS_PULSE_ABI_VERSION     2U
#define NODUS_OS_MAX_GPUS           16U
#define NODUS_OS_MAX_CGROUPS        4096U
#define NODUS_OS_MAX_PIDS           16384U
#define NODUS_OS_MAX_FENCES         8192U
#define NODUS_OS_RINGBUF_BYTES      (4U * 1024U * 1024U) /* 4 MiB */

#define NODUS_BPF_PIN_DIR           "/sys/fs/bpf/nodus"
#define NODUS_BPF_PULSE_MAP_PATH    "/sys/fs/bpf/nodus/pulse_map"
#define NODUS_BPF_QUOTA_MAP_PATH    "/sys/fs/bpf/nodus/cgroup_vram_quota_map"
#define NODUS_BPF_EVENTS_RB_PATH    "/sys/fs/bpf/nodus/events_rb"
#define NODUS_BPF_SCX_CFG_PATH      "/sys/fs/bpf/nodus/scx_config_map"
#define NODUS_BPF_SCX_STATS_PATH    "/sys/fs/bpf/nodus/scx_stats_map"
#define NODUS_BPF_GPU_NUMA_PATH     "/sys/fs/bpf/nodus/gpu_numa_map"

/* ============================================================================
 * 2. Workload Classes & Pulse Phases
 * ============================================================================ */
enum nodus_os_workload_class {
    NODUS_OS_CLASS_SERVING     = 0U, /* Protected interactive serving primary */
    NODUS_OS_CLASS_BEST_EFFORT = 1U  /* Elastic background training/batch */
};

enum nodus_os_pulse_phase {
    NODUS_OS_PHASE_IDLE    = 0U,
    NODUS_OS_PHASE_DECODE  = 1U,
    NODUS_OS_PHASE_PREFILL = 2U
};

/* ============================================================================
 * 3. NodusPulse Wire-Compatible 128-Byte Cache-Line Record
 *    Exact field order, types, and offsets as open-vgpu `nodus_pulse_line_t`.
 * ============================================================================ */
typedef struct nodus_pulse_line {
    uint64_t seq;              /* Offset   0: seqlock counter (odd = write in progress) */
    uint32_t magic;            /* Offset   8: NODUS_PULSE_MAGIC ("NDCP") */
    uint32_t version;          /* Offset  12: NODUS_PULSE_ABI_VERSION (2) */
    uint32_t prefill_active;   /* Offset  16: active serving prefill submissions/fences */
    uint32_t decode_active;    /* Offset  20: active serving decode submissions/fences */
    uint32_t ttft_ewma_us;     /* Offset  24: EWMA time-to-first-token / prefill fence us */
    uint32_t tpot_ewma_us;     /* Offset  28: EWMA time-per-output-token / decode fence us */
    uint32_t ttft_slo_us;      /* Offset  32: target TTFT SLO in microseconds */
    uint32_t tpot_slo_us;      /* Offset  36: target TPOT SLO in microseconds */
    uint64_t last_update_ns;   /* Offset  40: CLOCK_MONOTONIC / bpf_ktime_get_ns() */
    uint64_t lock_word;        /* Offset  48: 0 for kernel-owned BPF map (userspace spinlock) */
    uint64_t lock_reserved;    /* Offset  56: reserved */
    uint32_t reserved[16];     /* Offset  64..127: backward-compatible kernel telemetry slots */
} nodus_pulse_line_t;

/* Backward-compatible kernel hardware-fence telemetry indices inside reserved[16].
 * Legacy open-vgpu readers ignore reserved[]; kernel-aware readers inspect these. */
#define NODUS_PULSE_RSVD_SOURCE_FLAGS     0U /* bit 0 = kernel BPF producer, bit 1 = dma_fence */
#define NODUS_PULSE_RSVD_INFLIGHT_FENCES  1U /* current in-flight hardware dma_fences */
#define NODUS_PULSE_RSVD_FENCE_EWMA_US    2U /* EWMA hardware fence duration (microseconds) */
#define NODUS_PULSE_RSVD_FENCE_DONE_LO    3U /* low 32 bits of total signaled fences */
#define NODUS_PULSE_RSVD_FENCE_DONE_HI    4U /* high 32 bits of total signaled fences */
#define NODUS_PULSE_RSVD_GPU_ID           5U /* GPU index (0..NODUS_OS_MAX_GPUS-1) */
#define NODUS_PULSE_RSVD_KICKOFF_COUNT    6U /* total driver ioctl submission kickoffs */
#define NODUS_PULSE_RSVD_UPROBE_HINTS     7U /* optional uprobe phase-tagger hits */

#define NODUS_PULSE_SRC_KERNEL_BPF        (1U << 0)
#define NODUS_PULSE_SRC_DMA_FENCE         (1U << 1)
#define NODUS_PULSE_SRC_IOCTL_KICKOFF     (1U << 2)
#define NODUS_PULSE_SRC_UPROBE_PHASE      (1U << 3)

/* ============================================================================
 * 4. Layer 2: cgroup v2 Unbypassable VRAM Quota & Accounting Records
 * ============================================================================ */
#define NODUS_QUOTA_FLAG_ENFORCE          (1U << 0) /* 1 = fail-closed -ENOMEM on breach */
#define NODUS_QUOTA_FLAG_AUDIT_ONLY       (1U << 1) /* 1 = emit ringbuf event but allow */
#define NODUS_QUOTA_FLAG_SCRUB_ON_EXIT    (1U << 2) /* 1 = emit scrub trigger on exit */

typedef struct nodus_cgroup_quota {
    uint64_t limit_bytes;      /* Hard VRAM ceiling for this cgroup (0 = unlimited if unenforced) */
    uint64_t used_bytes;       /* Currently charged VRAM bytes across all PIDs in cgroup */
    uint64_t peak_bytes;       /* High-water mark of charged VRAM bytes */
    uint64_t denied_count;     /* Number of ioctl allocations rejected with -ENOMEM */
    uint32_t workload_class;   /* enum nodus_os_workload_class */
    uint32_t gpu_mask;         /* Bitmask of permitted GPU indices (bit i = GPU i) */
    uint32_t flags;            /* NODUS_QUOTA_FLAG_* */
    uint32_t reserved;
} nodus_cgroup_quota_t;

typedef struct nodus_pid_vram {
    uint64_t cgroup_id;        /* Owning cgroup v2 inode ID */
    uint64_t charged_bytes;    /* Total VRAM bytes currently charged to this TGID */
    uint64_t pending_bytes;    /* Bytes reserved in lsm/file_ioctl awaiting fexit/kretprobe */
    uint32_t gpu_mask;         /* Bitmask of GPUs touched by this TGID */
    uint32_t active_fds;       /* Open GPU device fds observed */
} nodus_pid_vram_t;

/* ============================================================================
 * 5. Layer 1: sched_ext (scx_nodus) Co-Scheduler Config, Task State & Stats
 * ============================================================================ */
#define NODUS_SCX_DSQ_SERVING             0x1001ULL
#define NODUS_SCX_DSQ_BEST_EFFORT         0x1002ULL

#define NODUS_TASK_FLAG_GPU_SUBMITTER     (1U << 0)
#define NODUS_TASK_FLAG_IN_FENCE_WAIT     (1U << 1)

typedef struct nodus_gpu_task_state {
    uint64_t last_kickoff_ns;    /* Last GPU submission ioctl timestamp */
    uint64_t last_fence_wait_ns; /* Last dma_fence wait/signal timestamp */
    uint32_t gpu_id;             /* Target GPU index */
    uint32_t workload_class;     /* enum nodus_os_workload_class */
    uint32_t flags;              /* NODUS_TASK_FLAG_* */
    uint32_t active_submissions; /* In-flight submission counter for this task */
} nodus_gpu_task_state_t;

typedef struct nodus_scx_config {
    uint64_t serving_slice_ns;        /* Default CPU slice for SERVING tasks (e.g. 5ms) */
    uint64_t best_effort_slice_ns;    /* Normal CPU slice for BEST_EFFORT tasks (e.g. 2ms) */
    uint64_t throttled_slice_ns;      /* Throttled slice during PREFILL/SLO pressure (e.g. 250us) */
    uint64_t throttled_vtime_pen_ns;  /* Virtual-time deferral penalty under SLO pressure */
    uint64_t submitter_window_ns;     /* Recency window to classify a task as GPU submitter */
    uint32_t enable_preempt_kick;     /* 1 = scx_bpf_kick_cpu(SCX_KICK_PREEMPT) for SERVING */
    uint32_t enable_numa_affinity;    /* 1 = bias select_cpu toward gpu_numa_map CPU mask */
    uint32_t throttle_on_prefill;     /* 1 = gate BEST_EFFORT during NODUS_OS_PHASE_PREFILL */
    uint32_t throttle_on_tpot_breach; /* 1 = gate BEST_EFFORT when tpot_ewma_us > tpot_slo_us */
} nodus_scx_config_t;

typedef struct nodus_scx_stats {
    uint64_t serving_dispatches;
    uint64_t best_effort_dispatches;
    uint64_t best_effort_throttled;
    uint64_t preempt_kicks;
    uint64_t numa_local_hits;
    uint64_t fence_wakeups;
} nodus_scx_stats_t;

typedef struct nodus_gpu_numa_info {
    uint32_t numa_node;        /* NUMA node of the GPU's PCIe root complex */
    uint32_t preferred_cpu;    /* Preferred local CPU hint */
    uint64_t cpu_mask_lo;      /* Bitmask of CPUs 0..63 on this GPU's NUMA node */
    uint64_t cpu_mask_hi;      /* Bitmask of CPUs 64..127 on this GPU's NUMA node */
} nodus_gpu_numa_info_t;

/* ============================================================================
 * 6. Layer 5 & Control Plane: BPF Ringbuf Events (nodus_events_rb)
 * ============================================================================ */
enum nodus_os_event_kind {
    NODUS_EVT_NONE               = 0U,
    NODUS_EVT_QUOTA_DENIED       = 1U, /* lsm/file_ioctl rejected allocation with -ENOMEM */
    NODUS_EVT_PROCESS_EXIT_SCRUB = 2U, /* sched_process_exit/nvidia_close triggers host CE scrub */
    NODUS_EVT_QUOTA_RECLAIMED    = 3U, /* Quota bytes reclaimed on process teardown */
    NODUS_EVT_FENCE_SLOW         = 4U  /* Hardware dma_fence exceeded SLO threshold */
};

typedef struct nodus_os_event {
    uint64_t timestamp_ns;     /* bpf_ktime_get_ns() */
    uint64_t cgroup_id;        /* cgroup v2 inode ID */
    uint64_t bytes;            /* Requested bytes (denied) or reclaimed bytes (exit) */
    uint64_t limit_bytes;      /* Active cgroup limit at event time */
    uint32_t kind;             /* enum nodus_os_event_kind */
    uint32_t pid;              /* TGID of offending or exiting process */
    uint32_t gpu_mask;         /* Affected GPU bitmask */
    uint32_t status;           /* Negative errno or hardware fence duration_us */
} nodus_os_event_t;

/* ============================================================================
 * 7. Open-Source GPU Device Ioctl Constants (Zero Vendor SDK Headers)
 *    Derived purely from upstream Linux DRM UAPI & open-source MIT/GPL
 *    nvidia-open kernel driver interface numbers.
 * ============================================================================ */
#define NODUS_NV_IOCTL_MAGIC           0x46U /* 'F' */
#define NODUS_NV_ESC_RM_ALLOC_MEMORY   0x27U
#define NODUS_NV_ESC_RM_ALLOC_OBJECT   0x28U
#define NODUS_NV_ESC_RM_FREE           0x29U
#define NODUS_NV_ESC_RM_CONTROL        0x2AU
#define NODUS_NV_ESC_RM_ALLOC          0x2BU
#define NODUS_NV_ESC_RM_VID_HEAP_CTRL  0x4AU

/* Linux DRM ioctl magic ('d' = 0x64) for generic AMD/Intel/Mesa GPU guards */
#define NODUS_DRM_IOCTL_MAGIC          0x64U
#define NODUS_DRM_IOCTL_GEM_CREATE     0x40U /* driver-private command space start */

/* Linux device major numbers (upstream kernel Documentation/admin-guide/devices.txt) */
#define NODUS_NVIDIA_CHAR_MAJOR        195U
#define NODUS_DRM_CHAR_MAJOR           226U

/* Compile-time ABI assertions (both C11 and C++20; skipped in BPF if needed) */
#if defined(__cplusplus)
static_assert(sizeof(nodus_pulse_line_t) == 128, "nodus_pulse_line_t must be 128 bytes");
static_assert(sizeof(nodus_cgroup_quota_t) == 48, "nodus_cgroup_quota_t must be 48 bytes");
static_assert(sizeof(nodus_os_event_t) == 48, "nodus_os_event_t must be 48 bytes");
#elif defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L
_Static_assert(sizeof(nodus_pulse_line_t) == 128, "nodus_pulse_line_t must be 128 bytes");
_Static_assert(sizeof(nodus_cgroup_quota_t) == 48, "nodus_cgroup_quota_t must be 48 bytes");
_Static_assert(sizeof(nodus_os_event_t) == 48, "nodus_os_event_t must be 48 bytes");
#endif

#ifdef __cplusplus
}
#endif

#endif /* NODUS_OS_UAPI_H */
