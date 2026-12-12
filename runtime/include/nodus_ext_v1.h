/* SPDX-License-Identifier: Apache-2.0
 *
 * nodus_ext_v1 — Stable C11 Extension ABI for open-vgpu Plugin Host
 *
 * Synced bit-for-bit with nodus-compute/open-vgpu PR #41 for all v1.0 structs
 * (nodus_ext_manifest_v1_t, 200B nodus_scrub_receipt_t, nodus_ext_host_api_v1_t
 * prefix, nodus_ext_query_slot_checked, NODUS_API), while appending backward-
 * compatible v1.1 neutral slot vtables & pre-dlopen verification hooks.
 */
#ifndef NODUS_EXT_V1_H
#define NODUS_EXT_V1_H

#include "nodus_bind.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NODUS_EXT_ABI_MAGIC            0x4E444558U /* "NDEX" */
#define NODUS_EXT_ABI_VERSION_MAJOR    1U
#define NODUS_EXT_ABI_VERSION_MINOR    1U
#define NODUS_EXT_ENTRYPOINT_SYMBOL    "nodus_ext_plugin_entry_v1"

/* Forward declarations of opaque open-vgpu handles passed across host ABI. */
typedef struct nodus_ctx*           nodus_ctx_t;
typedef struct nodus_pulse*         nodus_pulse_t;
typedef struct nodus_loom*          nodus_loom_t;
typedef uint64_t                    nodus_loom_slab_id_t;
typedef struct nodus_ext_handle*    nodus_ext_handle_t;

/* Shared NodusPulse phase & snapshot types (binary-identical to open-vgpu PR #41). */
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

/* Generic extension slot identifiers (vendor- and license-neutral). */
typedef enum nodus_ext_slot_kind {
    NODUS_EXT_SLOT_NONE           = 0,
    NODUS_EXT_SLOT_ATTESTED_SCRUB = 1,
    NODUS_EXT_SLOT_KV_STREAM      = 2,
    NODUS_EXT_SLOT_ELASTIC_COMM   = 3,
    NODUS_EXT_SLOT_FLEET_ORCH     = 4,
    NODUS_EXT_SLOT_ACCELERATOR    = 5,
    NODUS_EXT_SLOT_HAL_BACKEND    = 6,
    NODUS_EXT_SLOT_MAX            = 16
} nodus_ext_slot_kind_t;

/* Capability bitmask advertised by a plugin manifest. */
enum nodus_ext_cap_bits {
    NODUS_EXT_CAP_ATTESTED_SCRUB = (1ULL << 0),
    NODUS_EXT_CAP_KV_STREAM      = (1ULL << 1),
    NODUS_EXT_CAP_ELASTIC_COMM   = (1ULL << 2),
    NODUS_EXT_CAP_FLEET_ORCH     = (1ULL << 3),
    NODUS_EXT_CAP_ACCELERATOR    = (1ULL << 4),
    NODUS_EXT_CAP_HAL_BACKEND    = (1ULL << 5)
};

/* Signed plugin manifest inspected by the host after pre-dlopen signature verification. */
typedef struct nodus_ext_manifest_v1 {
    uint32_t magic;                  /* Must equal NODUS_EXT_ABI_MAGIC */
    uint16_t abi_major;              /* Must equal NODUS_EXT_ABI_VERSION_MAJOR */
    uint16_t abi_minor;              /* Minor ABI version (backward-compatible) */
    uint32_t struct_size;            /* Must equal sizeof(nodus_ext_manifest_v1_t) */
    uint32_t flags;                  /* Reserved (0) */
    char     plugin_id[64];          /* Unique reverse-DNS or package identifier */
    char     plugin_version[32];     /* SemVer string */
    char     license[32];            /* License tag (e.g., "Apache-2.0", "Commercial") */
    uint64_t capabilities_mask;      /* Bitmask of nodus_ext_cap_bits */
    uint8_t  digest_sha256[32];      /* Optional manifest digest (NEVER trusted as host binary SHA-256) */
    uint8_t  signature[64];          /* Reserved / detached .sig carries Ed25519 signature */
    uint32_t sig_len;                /* 0 for unsigned/detached .sig, 64 for embedded Ed25519 */
} nodus_ext_manifest_v1_t;

/* ============================================================================
 * Slot 1: Cryptographic Scrub Receipt & Vtable (NODUS_EXT_SLOT_ATTESTED_SCRUB)
 * Frozen 200-byte v1 receipt matches open-vgpu PR #41 bit-for-bit!
 * Extended v2 receipt binds dev_va, slab_id, and 128-bit anti-replay nonce.
 * ============================================================================ */
#define NODUS_SCRUB_RECEIPT_MAGIC    0x4E444154U /* "NDAT" */
#define NODUS_SCRUB_RECEIPT_V2_MAGIC 0x4E444132U /* "NDA2" */

enum nodus_scrub_sig_scheme {
    NODUS_SCRUB_SIG_NONE              = 0, /* Local unverified HAL zero-scrub */
    NODUS_SCRUB_SIG_ED25519           = 1, /* RFC 8032 Ed25519 signature (OpenSSL 3) */
    NODUS_SCRUB_SIG_SHA256_KEYED      = 2  /* Deprecated insecure scheme: always rejected */
};

typedef struct nodus_scrub_receipt {
    uint32_t magic;
    uint32_t backend_kind;
    uint32_t device_index;
    uint32_t verified_zero;
    uint64_t scrubbed_bytes;
    uint64_t nonzero_bytes;
    uint64_t timestamp_ns;
    double   scrub_ms;
    double   verify_ms;
    double   effective_bw_gbps;
    uint8_t  digest_sha256[32];
    uint8_t  signature[64];
    uint8_t  public_key[32];
    uint32_t sig_scheme;
} nodus_scrub_receipt_t;

/* Extended v2 scrub receipt binding dev_va, slab_id, and 128-bit caller/CSPRNG nonce. */
typedef struct nodus_scrub_receipt_v2 {
    uint32_t struct_size;            /* Must equal sizeof(nodus_scrub_receipt_v2_t) */
    uint32_t magic;                  /* Must equal NODUS_SCRUB_RECEIPT_V2_MAGIC */
    nodus_scrub_receipt_t base;      /* Ed25519 signature over v2 canonical digest */
    uint64_t dev_va;                 /* Bound scrubbed device virtual address */
    uint64_t slab_id;                /* Bound NodusLoom slab ID (0 for raw VA scrub) */
    uint8_t  nonce[16];              /* Bound 128-bit caller/enclave anti-replay nonce */
} nodus_scrub_receipt_v2_t;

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

typedef struct nodus_ext_scrub_vtable_v1 {
    uint32_t struct_size;
    nodus_status_t (*scrub_and_attest)(nodus_ctx_t ctx, uint64_t dev_va, size_t size_bytes,
                                       nodus_scrub_receipt_t *out_receipt);
    nodus_status_t (*verify_receipt)(const nodus_scrub_receipt_t *receipt);
    /* Backward-compatible v1.1 appended slots (checked via struct_size) */
    nodus_status_t (*verify_receipt_with_key)(const nodus_scrub_receipt_t *receipt,
                                              const uint8_t expected_pubkey[32]);
    nodus_status_t (*scrub_and_attest_v2)(nodus_ctx_t ctx, uint64_t dev_va, size_t size_bytes,
                                          uint64_t slab_id, const uint8_t nonce[16],
                                          nodus_scrub_receipt_v2_t *out_receipt);
    nodus_status_t (*verify_receipt_v2)(const nodus_scrub_receipt_v2_t *receipt,
                                        const uint8_t expected_pubkey[32]);
    nodus_status_t (*get_signer_pubkey)(uint8_t out_pubkey[32]);
    nodus_status_t (*set_signing_key)(const uint8_t priv_seed[32]);
    nodus_status_t (*project_v1_from_v2)(const nodus_scrub_receipt_v2_t *receipt_v2,
                                         nodus_scrub_receipt_t *out_v1);
} nodus_ext_scrub_vtable_v1_t;

/* ============================================================================
 * Slot 2: Layer-Overlapped KV Streaming Vtable (NODUS_EXT_SLOT_KV_STREAM)
 * ============================================================================ */
#define NODUS_KV_FRAME_MAGIC 0x4E444B32U /* "NDK2" */

typedef enum nodus_kv_stream_mode {
    NODUS_KV_STREAM_OVERLAPPED_P2P = 0,
    NODUS_KV_STREAM_BULK_P2P       = 1,
    NODUS_KV_STREAM_STAGED_DMA     = 2,
    NODUS_KV_STREAM_NDKV2_WIRE     = 3
} nodus_kv_stream_mode_t;

typedef struct nodus_kv_stream_layer_timing {
    uint32_t layer_id;
    size_t   bytes;
    double   enqueue_us;
    double   copy_start_ms_from_anchor;
    double   copy_end_ms_from_anchor;
    double   arrival_relative_to_prefill_end_ms;
} nodus_kv_stream_layer_timing_t;

typedef struct nodus_kv_stream_metrics {
    uint32_t num_layers;
    uint32_t early_arrival_layers;
    size_t   total_bytes;
    double   union_transfer_ms;
    double   effective_bw_gbps;
    double   post_prefill_stall_ms;
} nodus_kv_stream_metrics_t;

typedef struct nodus_kv_frame_header {
    uint32_t magic;
    uint16_t version;
    uint16_t dtype;
    uint32_t request_id;
    uint32_t layer_id;
    uint64_t payload_bytes;
    uint32_t crc32c;
    uint32_t reserved;
} nodus_kv_frame_header_t;

typedef struct nodus_kv_stream* nodus_kv_stream_t;

typedef struct nodus_ext_kv_stream_vtable_v1 {
    uint32_t struct_size;
    uint32_t abi_version;
    const char *name;
    nodus_status_t (*create)(nodus_ctx_t src_ctx, nodus_ctx_t dst_ctx,
                             uint32_t num_layers, uint32_t dma_lanes,
                             nodus_kv_stream_mode_t mode, nodus_kv_stream_t *out_stream);
    void           (*destroy)(nodus_kv_stream_t stream);
    nodus_status_t (*begin_request)(nodus_kv_stream_t stream,
                                    void *producer_native_stream,
                                    void *consumer_native_stream);
    nodus_status_t (*submit_layer)(nodus_kv_stream_t stream, uint32_t layer_id,
                                   uint64_t src_va, uint64_t dst_va, size_t bytes);
    nodus_status_t (*mark_prefill_done)(nodus_kv_stream_t stream);
    nodus_status_t (*wait_layer)(nodus_kv_stream_t stream, uint32_t layer_id);
    nodus_status_t (*finish_request)(nodus_kv_stream_t stream,
                                     nodus_kv_stream_metrics_t *out_metrics,
                                     nodus_kv_stream_layer_timing_t *out_layers,
                                     uint32_t max_layers);
    nodus_status_t (*frame_encode)(uint32_t request_id, uint32_t layer_id,
                                   nodus_dtype_t dtype,
                                   const void *payload, size_t payload_bytes,
                                   void *out_frame, size_t frame_cap,
                                   size_t *out_frame_bytes);
    nodus_status_t (*frame_decode)(const void *frame, size_t frame_bytes,
                                   nodus_kv_frame_header_t *out_hdr,
                                   const void **out_payload);
} nodus_ext_kv_stream_vtable_v1_t;

/* ============================================================================
 * Slot 3: Fault-Healing Collective Vtable (NODUS_EXT_SLOT_ELASTIC_COMM)
 * ============================================================================ */
typedef enum nodus_comm_recover_mode {
    NODUS_COMM_RECOVER_SHRINK_IN_PLACE = 0,
    NODUS_COMM_RECOVER_HOT_STANDBY     = 1
} nodus_comm_recover_mode_t;

typedef struct nodus_comm_recover_report {
    uint64_t restored_generation;
    uint64_t discarded_generation;
    uint32_t old_world_size;
    uint32_t new_world_size;
    double   detect_ms;
    double   abort_ms;
    double   rebind_ms;
    double   state_restore_ms;
    double   total_recovery_ms;
    uint32_t crc_verified;
    uint32_t async_abort_dispatched;
} nodus_comm_recover_report_t;

typedef struct nodus_comm_domain* nodus_comm_domain_t;

typedef struct nodus_ext_comm_vtable_v1 {
    uint32_t struct_size;
    uint32_t abi_version;
    const char *name;
    nodus_status_t (*create)(nodus_ctx_t ctx, uint32_t rank, uint32_t world_size,
                             size_t max_state_bytes, nodus_comm_domain_t *out_dom);
    void           (*destroy)(nodus_comm_domain_t dom);
    nodus_status_t (*bind_comm)(nodus_comm_domain_t dom, const uint8_t unique_id[128],
                                uint32_t rank, uint32_t world_size);
    nodus_status_t (*stage_standby_comm)(nodus_comm_domain_t dom,
                                         const uint8_t unique_id[128],
                                         uint32_t rank, uint32_t world_size);
    nodus_status_t (*commit_generation)(nodus_comm_domain_t dom, uint64_t generation,
                                        uint64_t dev_state_va, size_t state_bytes,
                                        double *out_snapshot_ms);
    nodus_status_t (*begin_uncommitted)(nodus_comm_domain_t dom, uint64_t generation);
    nodus_status_t (*allreduce)(nodus_comm_domain_t dom, uint64_t send_va,
                                uint64_t recv_va, size_t count, nodus_dtype_t dtype,
                                nodus_reduce_op_t op);
    nodus_status_t (*recover_on_fault)(nodus_comm_domain_t dom, nodus_comm_recover_mode_t mode,
                                       uint64_t dev_state_va, size_t state_bytes,
                                       double detect_elapsed_ms,
                                       nodus_comm_recover_report_t *out_report);
    nodus_status_t (*wait_background_aborts)(nodus_comm_domain_t dom,
                                             uint32_t *out_completed_aborts);
} nodus_ext_comm_vtable_v1_t;

/* ============================================================================
 * Slot 4: Multi-Node Fleet Scheduler Vtable (NODUS_EXT_SLOT_FLEET_ORCH)
 * ============================================================================ */
typedef enum nodus_fleet_priority {
    NODUS_FLEET_PRIO_BRONZE = 0,
    NODUS_FLEET_PRIO_SILVER = 1,
    NODUS_FLEET_PRIO_GOLD   = 2
} nodus_fleet_priority_t;

typedef enum nodus_fleet_job_state {
    NODUS_FLEET_JOB_PENDING   = 0,
    NODUS_FLEET_JOB_RUNNING   = 1,
    NODUS_FLEET_JOB_SPILLED   = 2,
    NODUS_FLEET_JOB_COMPLETED = 3
} nodus_fleet_job_state_t;

typedef struct nodus_fleet_tenant_spec {
    uint32_t tenant_id;
    char     name[48];
    nodus_fleet_priority_t priority;
    uint32_t weight;
    uint32_t min_cu_pct;
    uint32_t max_cu_pct;
    uint64_t mem_quota_bytes;
    uint64_t mem_burst_bytes;
} nodus_fleet_tenant_spec_t;

typedef struct nodus_fleet_gang_job_spec {
    uint32_t job_id;
    uint32_t tenant_id;
    uint32_t gang_size;
    uint32_t cu_pct_per_dev;
    uint64_t mem_bytes_per_dev;
    uint32_t preemptible;
    union {
        nodus_loom_t loom;
        nodus_loom_t pager;
    };
    nodus_loom_slab_id_t slab_id;
    const nodus_loom_t         *dev_looms;
    const nodus_loom_slab_id_t *dev_slab_ids;
} nodus_fleet_gang_job_spec_t;

typedef struct nodus_fleet_reclaim_report {
    uint32_t preempted_jobs;
    uint32_t killed_jobs;
    uint64_t reclaimed_bytes;
    double   reclaim_ms;
    double   scrub_ms;
    uint32_t all_same_va_preserved;
    uint32_t all_scrub_attested;
} nodus_fleet_reclaim_report_t;

typedef struct nodus_fleet_snapshot {
    uint32_t num_devices;
    uint32_t active_tenants;
    uint32_t running_jobs;
    uint32_t spilled_jobs;
    uint32_t pending_gang_jobs;
    uint64_t total_mem_bytes;
    uint64_t allocated_mem_bytes;
    uint64_t spilled_mem_bytes;
    uint32_t granted_cu_pct_sum;
    double   jains_fairness_index;
    uint64_t total_reclaims;
    uint64_t total_kills;
} nodus_fleet_snapshot_t;

typedef struct nodus_fleet_ctrl* nodus_fleet_ctrl_t;

typedef struct nodus_ext_fleet_vtable_v1 {
    uint32_t struct_size;
    uint32_t abi_version;
    const char *name;
    nodus_status_t (*create)(nodus_ctx_t *ctxs, uint32_t num_devices,
                             nodus_pulse_t bus, nodus_fleet_ctrl_t *out_ctrl);
    void           (*destroy)(nodus_fleet_ctrl_t ctrl);
    nodus_status_t (*register_tenant)(nodus_fleet_ctrl_t ctrl,
                                      const nodus_fleet_tenant_spec_t *spec);
    nodus_status_t (*submit_gang_job)(nodus_fleet_ctrl_t ctrl,
                                      const nodus_fleet_gang_job_spec_t *spec,
                                      nodus_fleet_reclaim_report_t *out_reclaim);
    nodus_status_t (*complete_job)(nodus_fleet_ctrl_t ctrl, uint32_t job_id,
                                   uint32_t *out_restored_jobs);
    nodus_status_t (*trigger_memory_surge)(nodus_fleet_ctrl_t ctrl, uint32_t gold_tenant_id,
                                           uint64_t surge_bytes,
                                           nodus_fleet_reclaim_report_t *out_report);
    nodus_status_t (*release_memory_surge)(nodus_fleet_ctrl_t ctrl, uint32_t gold_tenant_id,
                                           uint32_t *out_restored_jobs);
    nodus_status_t (*rebalance)(nodus_fleet_ctrl_t ctrl, nodus_pulse_phase_t phase);
    nodus_status_t (*get_tenant_share)(nodus_fleet_ctrl_t ctrl, uint32_t tenant_id,
                                       uint32_t *out_cu_pct, uint64_t *out_mem_bytes);
    nodus_status_t (*get_job_state)(nodus_fleet_ctrl_t ctrl, uint32_t job_id,
                                    nodus_fleet_job_state_t *out_state);
    nodus_status_t (*get_snapshot)(nodus_fleet_ctrl_t ctrl, nodus_fleet_snapshot_t *out_snap);
    nodus_status_t (*trigger_memory_surge_on_device)(nodus_fleet_ctrl_t ctrl, uint32_t gold_tenant_id,
                                                     uint32_t dev_idx, uint64_t surge_bytes,
                                                     nodus_fleet_reclaim_report_t *out_report);
    nodus_status_t (*release_memory_surge_on_device)(nodus_fleet_ctrl_t ctrl, uint32_t gold_tenant_id,
                                                     uint32_t dev_idx, uint32_t *out_restored_jobs);
} nodus_ext_fleet_vtable_v1_t;

/* ============================================================================
 * Slot 5: Pillar-4 Acceleration Engine Vtable (NODUS_EXT_SLOT_ACCELERATOR)
 * ============================================================================ */
typedef enum nodus_accel_op_kind {
    NODUS_ACCEL_OP_GEMV_BF16      = 0,
    NODUS_ACCEL_OP_FUSED_MLP_SILU = 1,
    NODUS_ACCEL_OP_ATTENTION      = 2,
    NODUS_ACCEL_OP_CUSTOM         = 10
} nodus_accel_op_kind_t;

typedef struct nodus_accel_caps_v1 {
    uint32_t struct_size;
    char     engine_name[64];
    char     target_arch[64];
    uint64_t op_mask;                /* Bitmask of supported nodus_accel_op_kind_t */
    uint32_t max_batch_size;
    uint32_t supports_cuda_graph;
} nodus_accel_caps_v1_t;

typedef struct nodus_accel_gemv_desc_v1 {
    uint64_t weight_va;
    uint64_t input_va;
    uint64_t output_va;
    uint32_t m_rows;
    uint32_t k_cols;
    nodus_dtype_t dtype;
    void    *native_stream;
} nodus_accel_gemv_desc_v1_t;

typedef struct nodus_accel_fused_mlp_desc_v1 {
    uint64_t gate_weight_va;
    uint64_t up_weight_va;
    uint64_t input_va;
    uint64_t output_va;
    uint32_t hidden_dim;
    uint32_t inter_dim;
    nodus_dtype_t dtype;
    void    *native_stream;
} nodus_accel_fused_mlp_desc_v1_t;

typedef struct nodus_accel_stats_v1 {
    uint64_t gemv_dispatches;
    uint64_t fused_mlp_dispatches;
    uint64_t total_flops_est;
    double   last_kernel_us;
} nodus_accel_stats_v1_t;

typedef struct nodus_ext_accel_vtable_v1 {
    uint32_t struct_size;
    nodus_status_t (*query_caps)(nodus_ctx_t ctx, nodus_accel_caps_v1_t *out_caps);
    nodus_status_t (*dispatch_gemv)(nodus_ctx_t ctx, const nodus_accel_gemv_desc_v1_t *desc);
    nodus_status_t (*dispatch_fused_mlp)(nodus_ctx_t ctx, const nodus_accel_fused_mlp_desc_v1_t *desc);
    nodus_status_t (*get_stats)(nodus_accel_stats_v1_t *out_stats);
    const void*    (*query_extension)(const char *ext_name);
} nodus_ext_accel_vtable_v1_t;

/* Host API table passed by open-vgpu into every loaded nodus_ext_v1 plugin. */
typedef struct nodus_ext_host_api_v1 {
    uint16_t abi_major;
    uint16_t abi_minor;
    uint32_t struct_size;

    /* NodusBind HAL registry */
    nodus_status_t             (*register_hal)(const nodus_bind_vtable_t *vtable);
    const nodus_bind_vtable_t* (*find_hal)(nodus_backend_kind_t kind);
    const nodus_bind_vtable_t* (*find_hal_by_name)(const char *name);

    /* Extension slot registry */
    nodus_status_t (*register_slot)(nodus_ext_slot_kind_t slot, const void *vtable, uint32_t vtable_size);
    nodus_status_t (*unregister_slot)(nodus_ext_slot_kind_t slot, const void *vtable);
    const void*    (*query_slot)(nodus_ext_slot_kind_t slot);

    /* Context inspection (opaque ctx -> HAL vtable & device handle) */
    const nodus_bind_vtable_t* (*ctx_get_hal)(nodus_ctx_t ctx);
    nodus_bind_device_t        (*ctx_get_device)(nodus_ctx_t ctx);
    nodus_status_t             (*ctx_get_info)(nodus_ctx_t ctx, nodus_device_info_t *out_info);

    /* Shared host utilities (CRC32C, SHA-256, monotonic clock) */
    uint32_t (*crc32c_host)(const void *data, size_t len);
    void     (*sha256_host)(const void *data, size_t len, uint8_t out[32]);
    uint64_t (*monotonic_ns)(void);

    /* Backward-compatible v1.1 appended host hooks (checked via struct_size) */
    nodus_status_t (*loom_spill_slab)(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                      nodus_loom_metrics_t *out_metrics);
    nodus_status_t (*loom_restore_slab)(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                        nodus_loom_metrics_t *out_metrics);
    nodus_status_t (*pulse_read)(nodus_pulse_t bus, nodus_pulse_snapshot_t *out_snap);
    nodus_status_t (*loom_get_scrub_receipt_v2)(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                                nodus_scrub_receipt_v2_t *out_receipt);
} nodus_ext_host_api_v1_t;

/* Plugin descriptor returned by `nodus_ext_plugin_entry_v1()`. */
typedef struct nodus_ext_plugin_v1 {
    nodus_ext_manifest_v1_t manifest;
    nodus_status_t (*init)(const nodus_ext_host_api_v1_t *host, void **out_plugin_state);
    void           (*shutdown)(void *plugin_state);
} nodus_ext_plugin_v1_t;

typedef const nodus_ext_plugin_v1_t* (*nodus_ext_entry_v1_fn)(void);

/* Legacy two-phase manifest / signature verification hook installed by the embedder.
 * Prefer nodus_ext_set_preverifier() as the canonical TOCTOU-free two-phase API.
 *   Phase 1 (pre-dlopen, manifest == NULL): verify on-disk file & detached .sig
 *     BEFORE dlopen() (host additionally checks on-disk SHA-256 against the sealed
 *     memfd snapshot immediately before and after this call to fail closed on TOCTOU).
 *   Phase 2 (post-dlopen, manifest != NULL): cross-check live plugin manifest fields
 *     against the verified .sig envelope BEFORE plugin->init() or HAL registration.
 * NEVER trust binary hashes carried inside the untrusted manifest struct!
 */
typedef nodus_status_t (*nodus_ext_verifier_fn)(const char *plugin_path,
                                                const nodus_ext_manifest_v1_t *manifest,
                                                void *user_ctx);

/* Canonical TOCTOU-free two-phase preverifier hook (ABI v1.1).
 *
 * On Linux, nodus_ext_load() snapshots plugin_path into an immutable,
 * kernel-sealed memfd (F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL),
 * computes its SHA-256 digest (binary_sha256), and invokes this hook TWICE:
 *   Phase 1 (pre-dlopen, manifest == NULL):
 *     Verify binary_sha256 & detached signature BEFORE dlopen("/proc/self/fd/<mfd>")
 *     so untrusted ELF .init_array constructors never execute.
 *   Phase 2 (post-dlopen, manifest != NULL):
 *     Cross-check live plugin manifest fields against the SAME sealed binary_sha256
 *     BEFORE plugin->init() executes (zero TOCTOU).
 * Return 0 (NODUS_OK) to allow, non-zero to reject with NODUS_ERR_VERIFY.
 */
typedef int (*nodus_ext_preverify_fn)(const char *plugin_path,
                                      const uint8_t binary_sha256[32],
                                      const nodus_ext_manifest_v1_t *manifest,
                                      void *user_ctx);

/* Plugin entrypoint exported by every nodus_ext_v1 DSO. */
NODUS_API const nodus_ext_plugin_v1_t* nodus_ext_plugin_entry_v1(void);

/* Host-side plugin lifecycle API (exported by open-vgpu, synced with open-vgpu PR #41). */
NODUS_API nodus_status_t nodus_ext_set_verifier(nodus_ext_verifier_fn fn, void *user_ctx);
NODUS_API void           nodus_ext_set_preverifier(nodus_ext_preverify_fn fn, void *user_ctx);
NODUS_API nodus_status_t nodus_ext_load(const char *plugin_path, nodus_ext_handle_t *out_handle);
NODUS_API nodus_status_t nodus_ext_unload(nodus_ext_handle_t handle);
NODUS_API nodus_status_t nodus_ext_get_manifest(nodus_ext_handle_t handle,
                                                nodus_ext_manifest_v1_t *out_manifest);
NODUS_API const void*    nodus_ext_query_slot(nodus_ext_slot_kind_t slot);
NODUS_API const void*    nodus_ext_query_slot_checked(nodus_ext_slot_kind_t slot, uint32_t min_vtable_size);
NODUS_API uint32_t       nodus_ext_loaded_count(void);
NODUS_API const nodus_ext_host_api_v1_t* nodus_ext_host_api(void);

#ifdef __cplusplus
}
#endif
#endif /* NODUS_EXT_V1_H */
