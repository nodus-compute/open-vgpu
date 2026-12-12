/* SPDX-License-Identifier: Apache-2.0
 *
 * nodus_ext_v1 — Stable C11 Extension ABI for open-vgpu Plugin Host
 *
 * Enables zero-fork, runtime-dynamically-loaded (.so / .dylib) extensions to
 * plug into open-vgpu without any compile-time or link-time references from
 * open-vgpu to external or commercial plugins.
 *
 * Extension slots defined by ABI v1:
 *   - NODUS_EXT_SLOT_ATTESTED_SCRUB : Cryptographic scrub attestation hook
 *   - NODUS_EXT_SLOT_KV_STREAM      : Disaggregated KV / tensor streaming engine
 *   - NODUS_EXT_SLOT_ELASTIC_COMM   : Elastic collective fault-recovery engine
 *   - NODUS_EXT_SLOT_FLEET_ORCH     : Multi-node fleet orchestrator
 *   - NODUS_EXT_SLOT_ACCELERATOR    : Pillar-4 acceleration engine slot
 *   - NODUS_EXT_SLOT_HAL_BACKEND    : Additional cloud / RDMA / silicon HALs
 */
#ifndef NODUS_EXT_V1_H
#define NODUS_EXT_V1_H

#include "nodus_bind.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NODUS_EXT_ABI_MAGIC          0x4E444558U /* "NDEX" */
#define NODUS_EXT_ABI_VERSION_MAJOR  1U
#define NODUS_EXT_ABI_VERSION_MINOR  1U
#define NODUS_EXT_ENTRYPOINT_SYMBOL  "nodus_ext_plugin_entry_v1"

/* Forward declarations of opaque open-vgpu handles & structs passed across host ABI. */
typedef struct nodus_ctx*           nodus_ctx_t;
typedef struct nodus_pulse*         nodus_pulse_t;
typedef struct nodus_loom*          nodus_loom_t;
typedef uint64_t                    nodus_loom_slab_id_t;
typedef struct nodus_ext_handle*    nodus_ext_handle_t;
struct nodus_loom_metrics;
struct nodus_pulse_snapshot;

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

/* Signed plugin manifest inspected by the host before plugin init(). */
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
    uint8_t  digest_sha256[32];      /* Optional manifest/payload SHA-256 */
    uint8_t  signature[64];          /* Optional Ed25519 signature */
    uint32_t sig_len;                /* 0 if unsigned, 64 for Ed25519 */
} nodus_ext_manifest_v1_t;

/* Neutral scrub receipt layout shared between NodusLoom and attested scrub plugins. */
#define NODUS_SCRUB_RECEIPT_MAGIC 0x4E444154U /* "NDAT" */

enum nodus_scrub_sig_scheme {
    NODUS_SCRUB_SIG_NONE          = 0, /* Local unattested HAL zero-scrub */
    NODUS_SCRUB_SIG_ED25519       = 1, /* OpenSSL 3 Ed25519 signature */
    NODUS_SCRUB_SIG_SHA256_KEYED  = 2  /* Portable SHA-256 keyed attestation */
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

/* Slot 1: Attested scrub extension vtable (implemented by compliance/attestation plugins). */
typedef struct nodus_ext_scrub_vtable_v1 {
    uint32_t struct_size;
    nodus_status_t (*scrub_and_attest)(nodus_ctx_t ctx, uint64_t dev_va, size_t size_bytes,
                                       nodus_scrub_receipt_t *out_receipt);
    nodus_status_t (*verify_receipt)(const nodus_scrub_receipt_t *receipt);
} nodus_ext_scrub_vtable_v1_t;

/* Slot 2: Disaggregated KV / tensor streaming extension vtable (neutral ABI v1.1). */
typedef struct nodus_ext_kv_stream_vtable_v1 {
    uint32_t struct_size;
    nodus_status_t (*stream_open)(nodus_ctx_t ctx, uint32_t peer_device, void **out_stream);
    void           (*stream_close)(void *stream);
    nodus_status_t (*stream_push)(void *stream, uint64_t src_va, uint64_t dst_va,
                                  size_t size_bytes, void *native_stream);
    nodus_status_t (*stream_sync)(void *stream);
} nodus_ext_kv_stream_vtable_v1_t;

/* Slot 3: Elastic collective fault-recovery extension vtable (neutral ABI v1.1). */
typedef struct nodus_ext_elastic_comm_vtable_v1 {
    uint32_t struct_size;
    nodus_status_t (*domain_create)(nodus_ctx_t ctx, uint32_t rank, uint32_t world_size,
                                    void **out_domain);
    void           (*domain_destroy)(void *domain);
    nodus_status_t (*domain_abort)(void *domain);
    nodus_status_t (*domain_reconfigure)(void *domain, uint32_t new_rank,
                                         uint32_t new_world_size);
} nodus_ext_elastic_comm_vtable_v1_t;

/* Slot 4: Multi-node fleet orchestrator extension vtable (neutral ABI v1.1). */
typedef struct nodus_ext_fleet_orch_vtable_v1 {
    uint32_t struct_size;
    nodus_status_t (*heartbeat)(nodus_ctx_t ctx, nodus_pulse_t bus, uint64_t now_ns);
    nodus_status_t (*advise_placement)(nodus_ctx_t ctx, uint64_t req_bytes,
                                       uint32_t *out_device_index);
} nodus_ext_fleet_orch_vtable_v1_t;

/* Slot 5: Pillar-4 Acceleration Engine extension vtable (implemented by accelerator plugins). */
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

    /* ABI v1.1 additions (appended for binary compatibility with v1.0 plugins;
     * lets RTLD_LOCAL plugins invoke NodusLoom & NodusPulse without RTLD_DEFAULT). */
    nodus_status_t (*loom_spill_slab)(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                      struct nodus_loom_metrics *out_metrics);
    nodus_status_t (*loom_restore_slab)(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                        struct nodus_loom_metrics *out_metrics);
    nodus_status_t (*pulse_read)(nodus_pulse_t bus, struct nodus_pulse_snapshot *out_snap);
} nodus_ext_host_api_v1_t;

/* Plugin descriptor returned by `nodus_ext_plugin_entry_v1()`. */
typedef struct nodus_ext_plugin_v1 {
    nodus_ext_manifest_v1_t manifest;
    nodus_status_t (*init)(const nodus_ext_host_api_v1_t *host, void **out_plugin_state);
    void           (*shutdown)(void *plugin_state);
} nodus_ext_plugin_v1_t;

typedef const nodus_ext_plugin_v1_t* (*nodus_ext_entry_v1_fn)(void);

/* Two-phase manifest / signature verification hook installed by the embedder or operator.
 *
 * nodus_ext_load() invokes this callback TWICE for every plugin:
 *   Phase 1 (pre-dlopen, manifest == NULL):
 *     Called BEFORE dlopen(plugin_path, ...) so the verifier can inspect the on-disk
 *     path, permissions, SHA-256 digest, or detached signature before any ELF
 *     .init_array constructors execute. Returning non-NODUS_OK aborts loading
 *     without calling dlopen().
 *   Phase 2 (post-dlopen, manifest != NULL):
 *     Called AFTER dlopen() and structural manifest validation (or synthetic HAL
 *     manifest construction for nodus_bind_hal_vtable_v1 DSOs), and BEFORE
 *     plugin->init() or nodus_bind_register(). Returning non-NODUS_OK unloads
 *     the DSO and aborts activation.
 */
typedef nodus_status_t (*nodus_ext_verifier_fn)(const char *plugin_path,
                                                const nodus_ext_manifest_v1_t *manifest,
                                                void *user_ctx);

/* Pre-dlopen sealed-snapshot verification hook (ABI v1.1).
 *
 * On Linux, nodus_ext_load() snapshots the plugin DSO into an immutable,
 * kernel-sealed memfd (F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL),
 * computes its SHA-256 digest, and invokes this callback BEFORE calling
 * dlopen("/proc/self/fd/<sealed_fd>", RTLD_NOW | RTLD_LOCAL). This eliminates
 * path TOCTOU races and prevents unverified ELF .init_array execution.
 * Returning non-NODUS_OK aborts loading without calling dlopen().
 */
typedef nodus_status_t (*nodus_ext_preverifier_fn)(const char *plugin_path,
                                                   int sealed_fd,
                                                   const uint8_t file_sha256[32],
                                                   size_t file_size,
                                                   void *user_ctx);

/* Host-side plugin lifecycle API (exported by open-vgpu). */
NODUS_API nodus_status_t nodus_ext_set_verifier(nodus_ext_verifier_fn fn, void *user_ctx);
NODUS_API nodus_status_t nodus_ext_set_preverifier(nodus_ext_preverifier_fn fn, void *user_ctx);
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
