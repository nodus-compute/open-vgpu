/* SPDX-License-Identifier: Apache-2.0
 *
 * libnodus_interpose.so — Zero-Code Drop-In LD_PRELOAD Adoption Layer for open-vgpu
 *
 * Transparently intercepts CUDA Driver API (libcuda.so.1), CUDA Runtime API
 * (libcudart.so), NVML (libnvidia-ml.so.1), cuGetProcAddress/_v2, and dlsym so
 * unmodified PyTorch, vLLM, and SGLang workloads automatically gain:
 *   - Virtualized VRAM caps & cuMemGetInfo / cudaMemGetInfo / NVML reporting
 *   - Local NodusLoom same-VA VMM spill/restore memory overcommit
 *   - NodusPulse (<10 ns lock-free SHM SLO bus) + 2-class NodusYield colocation
 *   - Optional dynamic nodus_ext_v1 plugin loading (zero compile-time coupling)
 *   - Safe passthrough/fallback when no physical GPU is present + CPU/mock HAL mode
 *
 * Environment controls:
 *   NODUS_INTERPOSE_ENABLE=1|0            Kill switch (default: 1)
 *   NODUS_INTERPOSE_MODE=auto|cuda|mock|passthrough (default: auto)
 *   NODUS_INTERPOSE_FALLBACK=none|cpu     Fallback if libcuda.so.1 absent in auto mode
 *   NODUS_HAL_BACKEND=auto|cpu|cuda|...   NodusBind HAL backend selection
 *   NODUS_MEM_LIMIT_MB=<MB>               Active physical VRAM budget (alias: VGPU_MEM_LIMIT_MB)
 *   NODUS_LOOM_ENABLE=1|0                 Enable NodusLoom same-VA VMM overcommit
 *   NODUS_LOOM_OVERCOMMIT_MB=<MB>         Host pinned spill arena size in MiB
 *   NODUS_LOOM_CHUNK_MB=<MB>              DMA chunk size in MiB (default: 4)
 *   NODUS_WORKLOAD_CLASS=serving|best_effort (default: serving)
 *   NODUS_PULSE_SHM=/nodus_pulse_gpu0     POSIX SHM bus name (anonymous if unset)
 *   NODUS_PULSE_TTFT_SLO_US=<us>          TTFT SLO budget for NodusPulse (default: 50000)
 *   NODUS_PULSE_TPOT_SLO_US=<us>          TPOT SLO budget for NodusPulse (default: 15000)
 *   NODUS_YIELD_ENABLE=1|0                Enable NodusYield compute yielding (default: 1)
 *   NODUS_YIELD_INTERVAL=<N>              Launches per yield check (default: 1)
 *   NODUS_PRIMARY_HIGH_PRIO=1|0           Promote serving streams & graph launches
 *   NODUS_PRIMARY_GRAPH_HI=1|0            Promote default-stream graph launches
 *   NODUS_REPORT_SMS=<N>                  Virtualize reported SM count for secondary jobs
 *   NODUS_EXT_PLUGINS=/a.so:/b.so         Colon-separated nodus_ext_v1 plugins to load
 *   NODUS_CUDA_LIB / NODUS_CUDART_LIB / NODUS_NVML_LIB  Override dlopen targets
 *   NODUS_LOG=0|1|2                       Stderr diagnostic verbosity (default: 0)
 *
 * ZERO CUDA headers required. ZERO link-time dependency on CUDA or commercial plugins.
 */
#ifndef NODUS_INTERPOSE_H
#define NODUS_INTERPOSE_H

#include "nodus_open_vgpu.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum nodus_interpose_mode {
    NODUS_INTERPOSE_MODE_PASSTHROUGH = 0,
    NODUS_INTERPOSE_MODE_CUDA        = 1,
    NODUS_INTERPOSE_MODE_MOCK_CPU    = 2
} nodus_interpose_mode_t;

typedef struct nodus_interpose_stats {
    uint32_t initialized;
    uint32_t enabled;
    nodus_interpose_mode_t mode;
    nodus_yield_class_t workload_class;
    uint32_t loom_enabled;
    uint32_t yield_enabled;
    uint32_t ext_plugins_loaded;
    uint64_t ext_active_slots_mask;

    uint64_t mem_limit_bytes;
    uint64_t loom_overcommit_bytes;
    uint64_t active_mem_bytes;
    uint64_t spilled_mem_bytes;
    uint64_t peak_mem_bytes;

    uint64_t alloc_calls;
    uint64_t free_calls;
    uint64_t alloc_denied;
    uint64_t loom_spills;
    uint64_t loom_restores;
    uint64_t loom_attested_scrubs;
    uint64_t launch_calls;
    uint64_t graph_launch_calls;
    uint64_t stream_create_calls;
    uint64_t stream_sync_calls;
    uint64_t pulse_publishes;
    uint64_t yield_checks;
    uint64_t yield_prefill_waits;
    uint64_t dlsym_hits;
    uint64_t getproc_hits;
} nodus_interpose_stats_t;

/* Explicit inspection & control API (safe to call from C, Python ctypes, or tests). */
NODUS_API nodus_status_t nodus_interpose_get_stats(nodus_interpose_stats_t *out_stats);
NODUS_API nodus_status_t nodus_interpose_ensure_resident(uint64_t device_va);
NODUS_API nodus_status_t nodus_interpose_spill_coldest(uint64_t *out_reclaimed_bytes);
NODUS_API const void*    nodus_interpose_query_ext_slot(nodus_ext_slot_kind_t slot);
NODUS_API void           nodus_interpose_reset_for_test(void);

#ifdef __cplusplus
}
#endif
#endif /* NODUS_INTERPOSE_H */
