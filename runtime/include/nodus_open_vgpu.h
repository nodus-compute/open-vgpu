/* SPDX-License-Identifier: Apache-2.0
 *
 * open-vgpu — Apache-2.0 Open-Source Chip-Agnostic Virtualization Core (ABI v2)
 *
 * Strictly zero compile-time or link-time references to commercial plugins.
 * Contains the four open-source Nodus Loom & Wave primitives + K8s DRA + plugin host:
 *   - NodusBind  : 26-entry chip-agnostic HAL ABI + built-in reference CPU HAL
 *   - NodusPulse : <10 ns lock-free shared-memory SLO bus
 *   - NodusYield : 2-class (serving vs. best-effort) zero-knob dynamic compute yielding
 *   - NodusLoom  : Local same-VA single-node VMM spill/restore (delegates to attested
 *                  scrub extension slot if loaded via nodus_ext_v1)
 *   - K8s DRA    : Node-local Dynamic Resource Allocation claim/quota surface
 *   - nodus_ext_v1: Dynamic plugin host/loader with manifest & signature verifier hook
 */
#ifndef NODUS_OPEN_VGPU_H
#define NODUS_OPEN_VGPU_H

#include "nodus_bind.h"
#include "nodus_ext_v1.h"
#include "nodus_dra.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NODUS_OPEN_VGPU_ABI_VERSION 2U
#define NODUS_PULSE_MAGIC           0x4E444350U /* "NDCP" */

/* ============================================================================
 * 0. Runtime Context (binds any registered NodusBind HAL + device index)
 * ============================================================================ */
NODUS_API nodus_status_t nodus_ctx_create(nodus_backend_kind_t backend, uint32_t device_index,
                                nodus_ctx_t *out_ctx);
NODUS_API nodus_status_t nodus_ctx_create_by_name(const char *backend_name, uint32_t device_index,
                                        nodus_ctx_t *out_ctx);
NODUS_API void           nodus_ctx_destroy(nodus_ctx_t ctx);
NODUS_API nodus_status_t nodus_ctx_device_info(nodus_ctx_t ctx, nodus_device_info_t *out_info);
NODUS_API nodus_status_t nodus_ctx_peer_link(nodus_ctx_t ctx, uint32_t dst_device_index,
                                   nodus_peer_link_info_t *out_link);

/* Host CRC32C utility (Castagnoli, SSE4.2 / ARMv8 hardware accelerated when available) */
NODUS_API uint32_t       nodus_crc32c_host(const void *data, size_t len);

/* ============================================================================
 * 1. NodusPulse — <10 ns Lock-Free Shared-Memory SLO Bus
 * ============================================================================ */
typedef enum nodus_pulse_phase {
    NODUS_PULSE_IDLE    = 0,
    NODUS_PULSE_DECODE  = 1,
    NODUS_PULSE_PREFILL = 2
} nodus_pulse_phase_t;

typedef struct nodus_pulse_snapshot {
    uint64_t seq;
    uint32_t prefill_active;
    uint32_t decode_active;
    uint32_t ttft_ewma_us;
    uint32_t tpot_ewma_us;
    uint32_t tpot_slo_us;
    uint32_t ttft_slo_us;
    uint64_t last_update_ns;
    nodus_pulse_phase_t phase;
} nodus_pulse_snapshot_t;

/* Wire-compatible 128-byte SHM layout for NodusPulse (matches ShmRecord in nodus_pulse.cc). */
typedef struct nodus_pulse_line {
    uint64_t seq;
    uint32_t magic;
    uint32_t version;
    uint32_t prefill_active;
    uint32_t decode_active;
    uint32_t ttft_ewma_us;
    uint32_t tpot_ewma_us;
    uint32_t ttft_slo_us;
    uint32_t tpot_slo_us;
    uint64_t last_update_ns;
    uint64_t lock_word;        /* 0 = unlocked; nonzero = (monotonic_ns | 1ULL) */
    uint64_t lock_reserved;
    uint32_t reserved[16];
} nodus_pulse_line_t;

NODUS_API nodus_status_t nodus_pulse_open(const char *shm_name, int create, nodus_pulse_t *out_bus);
NODUS_API void           nodus_pulse_close(nodus_pulse_t bus, int unlink_shm);
NODUS_API nodus_status_t nodus_pulse_set_slo(nodus_pulse_t bus, uint32_t ttft_slo_us, uint32_t tpot_slo_us);
NODUS_API nodus_status_t nodus_pulse_publish(nodus_pulse_t bus, uint32_t prefill_active,
                                   uint32_t decode_active, uint32_t observed_ttft_us,
                                   uint32_t observed_tpot_us);
NODUS_API nodus_status_t nodus_pulse_delta(nodus_pulse_t bus, int32_t prefill_delta,
                                 int32_t decode_delta, uint32_t observed_ttft_us,
                                 uint32_t observed_tpot_us);
NODUS_API nodus_status_t nodus_pulse_read(nodus_pulse_t bus, nodus_pulse_snapshot_t *out_snap);

/* ============================================================================
 * 2. NodusYield — 2-Class Zero-Knob Dynamic Compute Yielding / Wave Scheduler
 * ============================================================================ */
typedef enum nodus_yield_class {
    NODUS_YIELD_CLASS_SERVING     = 0, /* Protected interactive serving primary */
    NODUS_YIELD_CLASS_BEST_EFFORT = 1  /* Elastic background training/batch yielding to serving */
} nodus_yield_class_t;

typedef enum nodus_yield_quantum_kind {
    NODUS_YIELD_QUANTUM_COMPUTE   = 0, /* High arithmetic intensity (GEMMs, Attention) */
    NODUS_YIELD_QUANTUM_MEMORY_BW = 1  /* Memory-BW-heavy (optimizer step, elementwise updates) */
} nodus_yield_quantum_kind_t;

typedef struct nodus_yield_config {
    uint32_t decode_high_pct;        /* e.g. 56% compute units during decode (low TPOT) */
    uint32_t decode_med_pct;         /* e.g. 50% compute units under moderate TPOT */
    uint32_t decode_low_pct;         /* e.g. 40% compute units under tight TPOT */
    uint32_t tpot_target_us;         /* Target decode TPOT SLO in us (0 = self-calibrating) */
    uint32_t max_inflight_quanta;    /* Async pipeline depth (default 2) */
    uint32_t yield_poll_us;          /* Backoff sleep while yielding to prefill (default 100us) */
    uint32_t decode_pace_max_us;     /* Max AIMD inter-quantum pacing in microseconds */
    uint32_t yield_on_prefill;       /* 1 = yield best-effort micro-quanta during prefill burst */
} nodus_yield_config_t;

typedef struct nodus_yield_decision {
    nodus_tier_role_t selected_role;
    void *native_stream;             /* Opaque backend stream handle */
    uint32_t granted_units;
    uint32_t yielded_for_prefill;
    uint32_t yield_wait_us;
    uint32_t pace_sleep_us;
    nodus_pulse_phase_t observed_phase;
} nodus_yield_decision_t;

typedef struct nodus_yield_stats {
    uint64_t total_quanta;
    uint64_t idle_quanta;
    uint64_t decode_high_quanta;
    uint64_t decode_med_quanta;
    uint64_t decode_low_quanta;
    uint64_t prefill_yields;
    uint64_t total_yield_wait_us;
    uint64_t total_pace_us;
    uint64_t max_quantum_fence_us;
} nodus_yield_stats_t;

typedef struct nodus_yield* nodus_yield_t;

NODUS_API nodus_status_t nodus_yield_create(nodus_ctx_t ctx, nodus_pulse_t bus,
                                  const nodus_yield_config_t *cfg, nodus_yield_t *out_sched);
NODUS_API void           nodus_yield_destroy(nodus_yield_t sched);
NODUS_API nodus_status_t nodus_yield_begin_quantum(nodus_yield_t sched, nodus_yield_decision_t *out_dec);
NODUS_API nodus_status_t nodus_yield_begin_quantum_ex(nodus_yield_t sched, nodus_yield_quantum_kind_t kind,
                                            nodus_yield_decision_t *out_dec);
NODUS_API nodus_status_t nodus_yield_begin_quantum_for_class(nodus_yield_t sched,
                                                   nodus_yield_class_t wclass,
                                                   nodus_yield_quantum_kind_t kind,
                                                   nodus_yield_decision_t *out_dec);
NODUS_API nodus_status_t nodus_yield_end_quantum(nodus_yield_t sched, nodus_tier_role_t role);
NODUS_API nodus_status_t nodus_yield_bind_thread(nodus_yield_t sched, nodus_tier_role_t role);
NODUS_API nodus_status_t nodus_yield_sync_all(nodus_yield_t sched);
NODUS_API nodus_status_t nodus_yield_get_stats(nodus_yield_t sched, nodus_yield_stats_t *out_stats);

/* ============================================================================
 * 3. NodusLoom — Local Same-VA Single-Node VMM Spill / Restore
 * ============================================================================ */
typedef struct nodus_loom_metrics {
    uint64_t va_before;
    uint64_t va_after;
    size_t   slab_bytes;
    double   spill_total_ms;
    double   spill_dma_ms;
    double   spill_crc_ms;
    double   spill_scrub_ms;
    double   spill_vmm_ms;
    double   spill_gbps;
    double   restore_total_ms;
    double   restore_vmm_ms;
    double   restore_dma_ms;
    double   restore_crc_ms;
    double   restore_gbps;
    uint32_t same_va_preserved;
    uint32_t crc_bit_exact;
    nodus_scrub_receipt_t scrub_receipt;
} nodus_loom_metrics_t;

NODUS_API nodus_status_t nodus_loom_create(nodus_ctx_t ctx, size_t pinned_arena_bytes,
                                 uint32_t chunk_bytes, uint32_t dma_streams,
                                 nodus_loom_t *out_loom);
NODUS_API void           nodus_loom_destroy(nodus_loom_t loom);
NODUS_API nodus_status_t nodus_loom_alloc_slab(nodus_loom_t loom, size_t size_bytes,
                                     nodus_loom_slab_id_t *out_id, uint64_t *out_va);
NODUS_API nodus_status_t nodus_loom_free_slab(nodus_loom_t loom, nodus_loom_slab_id_t id);
NODUS_API nodus_status_t nodus_loom_spill_slab(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                     nodus_loom_metrics_t *out_metrics);
NODUS_API nodus_status_t nodus_loom_restore_slab(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                       nodus_loom_metrics_t *out_metrics);

#ifdef __cplusplus
}
#endif
#endif /* NODUS_OPEN_VGPU_H */
