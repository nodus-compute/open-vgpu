/* SPDX-License-Identifier: Apache-2.0
 *
 * NodusBind — 26-Entry Chip-Agnostic Hardware Abstraction Layer (HAL) ABI v1
 *
 * ZERO vendor headers, ZERO chip-specific types.
 * Every accelerator backend (NVIDIA CUDA, AMD ROCm, Apple Metal, AWS Neuron,
 * Google TPU/PJRT, Intel Gaudi, or CPU reference) implements this exact C11
 * vtable contract. Core open-vgpu primitives (NodusLoom, NodusPulse,
 * NodusYield) and dynamically loaded nodus_ext_v1 extensions adapt strictly
 * via capability bits — never chip names or vendor SDK headers.
 */
#ifndef NODUS_BIND_H
#define NODUS_BIND_H
/* Guard alias so downstream headers checking NODUS_CONTINUUM_HAL_H never redeclare core enums. */
#ifndef NODUS_CONTINUUM_HAL_H
#define NODUS_CONTINUUM_HAL_H
#endif
#ifndef NODUS_API
#  if defined(__GNUC__) || defined(__clang__)
#    define NODUS_API __attribute__((visibility("default")))
#  else
#    define NODUS_API
#  endif
#endif

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define NODUS_BIND_ABI_VERSION 1U
#define NODUS_HAL_ABI_VERSION  NODUS_BIND_ABI_VERSION

typedef enum nodus_status {
    NODUS_OK                =  0,
    NODUS_ERR_INVALID       = -1,
    NODUS_ERR_NOMEM         = -2,
    NODUS_ERR_UNSUPPORTED   = -3,
    NODUS_ERR_BUSY          = -4,
    NODUS_ERR_TIMEOUT       = -5,
    NODUS_ERR_IO            = -6,
    NODUS_ERR_FAULT         = -7,
    NODUS_ERR_VERIFY        = -8,
    NODUS_ERR_NOT_FOUND     = -9,
    NODUS_ERR_STALE_GEN     = -10,
    NODUS_ERR_ABI_MISMATCH  = -11,
    NODUS_ERR_QUOTA         = -12
} nodus_status_t;

typedef enum nodus_backend_kind {
    NODUS_BACKEND_CPU       = 0,
    NODUS_BACKEND_CUDA      = 1,
    NODUS_BACKEND_ROCM      = 2,
    NODUS_BACKEND_METAL     = 3,
    NODUS_BACKEND_NEURON    = 4,
    NODUS_BACKEND_PJRT      = 5,
    NODUS_BACKEND_GAUDI     = 6,
    NODUS_BACKEND_CUSTOM    = 10
} nodus_backend_kind_t;

/* Capability bitmask: core engine adapts ONLY via these flags, never chip names. */
enum nodus_cap_bits {
    NODUS_CAP_SPATIAL_SLICE     = (1ULL << 0),  /* Native CU/SM/core-group partitioning */
    NODUS_CAP_STREAM_PRIORITY   = (1ULL << 1),  /* Hardware queue/stream priority */
    NODUS_CAP_VIRTUAL_MEMORY    = (1ULL << 2),  /* Decoupled VA reserve + physical map/unmap */
    NODUS_CAP_ASYNC_DMA         = (1ULL << 3),  /* Concurrent async H2D/D2H copy engines */
    NODUS_CAP_P2P_DIRECT        = (1ULL << 4),  /* Direct peer interconnect (NVLink/xGMI/ICI) */
    NODUS_CAP_HW_SCRUB          = (1ULL << 5),  /* Device-native zero-scrub + independent readback */
    NODUS_CAP_COLLECTIVE_ABORT  = (1ULL << 6),  /* Fast non-blocking communicator abort */
    NODUS_CAP_UNIFIED_MEMORY    = (1ULL << 7),  /* Host-device coherent unified memory */
    NODUS_CAP_STATIC_GRAPH      = (1ULL << 8),  /* Static-graph / NEFF / PJRT / recipe lease */
    NODUS_CAP_HW_EVENT_TIMING   = (1ULL << 9),  /* Device-clock event timing */
    NODUS_CAP_HOST_PINNED_ARENA = (1ULL << 10)  /* DMA-pinned reusable host arena */
};

typedef enum nodus_tier_role {
    NODUS_TIER_PRIMARY_HIGH = 0,  /* Latency-critical serving primary */
    NODUS_TIER_FULL         = 1,  /* 100% compute units (idle serving window) */
    NODUS_TIER_DECODE_HIGH  = 2,  /* High compute share during memory-BW-bound decode */
    NODUS_TIER_DECODE_MED   = 3,  /* Medium compute share under moderate TPOT pressure */
    NODUS_TIER_DECODE_LOW   = 4,  /* Minimal floor share under tight TPOT pressure */
    NODUS_TIER_DMA_COPY     = 5   /* Dedicated async DMA / P2P transfer queue */
} nodus_tier_role_t;

typedef enum nodus_dma_dir {
    NODUS_DMA_H2D = 0,
    NODUS_DMA_D2H = 1,
    NODUS_DMA_D2D = 2
} nodus_dma_dir_t;

typedef enum nodus_reduce_op {
    NODUS_REDUCE_SUM = 0,
    NODUS_REDUCE_AVG = 1
} nodus_reduce_op_t;

typedef enum nodus_dtype {
    NODUS_DTYPE_U8   = 0,
    NODUS_DTYPE_FP16 = 1,
    NODUS_DTYPE_BF16 = 2,
    NODUS_DTYPE_FP32 = 3
} nodus_dtype_t;

typedef struct nodus_hal_device*     nodus_bind_device_t;
typedef struct nodus_hal_tier*       nodus_bind_tier_t;
typedef struct nodus_hal_event*      nodus_bind_event_t;
typedef struct nodus_hal_phys_mem*   nodus_bind_phys_mem_t;
typedef struct nodus_hal_comm*       nodus_bind_comm_t;

/* Legacy handle typedef aliases */
typedef nodus_bind_device_t          nodus_hal_device_t;
typedef nodus_bind_tier_t            nodus_hal_tier_t;
typedef nodus_bind_event_t           nodus_hal_event_t;
typedef nodus_bind_phys_mem_t        nodus_hal_phys_mem_t;
typedef nodus_bind_comm_t            nodus_hal_comm_t;

typedef struct nodus_device_info {
    uint32_t device_index;
    nodus_backend_kind_t backend_kind;
    char backend_name[32];
    char device_name[128];
    char arch_id[64];
    uint64_t capabilities;
    uint32_t compute_units;
    uint32_t compute_granularity;
    uint64_t total_mem_bytes;
    uint64_t free_mem_bytes;
    uint64_t vmm_granularity_bytes;
    uint32_t dma_engines;
    uint32_t peer_count;
} nodus_device_info_t;

typedef struct nodus_peer_link_info {
    uint32_t src_device;
    uint32_t dst_device;
    uint32_t p2p_direct_capable;
    uint32_t estimated_bw_gbps;
    char interconnect[32];
} nodus_peer_link_info_t;

/* NodusBind: Chip-Agnostic Hardware Abstraction Layer vtable.
 * Core 26-entry open-vgpu HAL contract + optional peer/collective & tier_activate hooks.
 * Binary layout is frozen for ABI v1 compatibility across all 7 silicon backends. */
typedef struct nodus_hal_vtable {
    uint32_t abi_version;
    nodus_backend_kind_t kind;
    const char *name;

    /* Discovery & topology */
    nodus_status_t (*device_count)(uint32_t *out_count);
    nodus_status_t (*device_open)(uint32_t device_index, nodus_bind_device_t *out_dev,
                                  nodus_device_info_t *out_info);
    void           (*device_close)(nodus_bind_device_t dev);
    nodus_status_t (*query_peer_link)(nodus_bind_device_t src, uint32_t dst_device_index,
                                      nodus_peer_link_info_t *out_link);

    /* Compute tiers, events & device-clock timing */
    nodus_status_t (*tier_create)(nodus_bind_device_t dev, nodus_tier_role_t role,
                                  uint32_t requested_units, nodus_bind_tier_t *out_tier,
                                  uint32_t *out_granted_units, void **out_native_stream);
    void           (*tier_destroy)(nodus_bind_device_t dev, nodus_bind_tier_t tier);
    nodus_status_t (*tier_sync)(nodus_bind_device_t dev, nodus_bind_tier_t tier);
    nodus_status_t (*event_create)(nodus_bind_device_t dev, nodus_bind_event_t *out_evt);
    void           (*event_destroy)(nodus_bind_device_t dev, nodus_bind_event_t evt);
    nodus_status_t (*event_record)(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                   nodus_bind_event_t evt);
    nodus_status_t (*event_query)(nodus_bind_device_t dev, nodus_bind_event_t evt,
                                  int *out_complete);
    nodus_status_t (*event_wait_host)(nodus_bind_device_t dev, nodus_bind_event_t evt);
    nodus_status_t (*tier_wait_event)(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                      nodus_bind_event_t evt);
    nodus_status_t (*event_elapsed_ns)(nodus_bind_device_t dev, nodus_bind_event_t start_evt,
                                       nodus_bind_event_t end_evt, int64_t *out_ns);

    /* Decoupled virtual memory, pinned host arena & async DMA */
    nodus_status_t (*va_reserve)(nodus_bind_device_t dev, size_t size_bytes, uint64_t *out_va);
    void           (*va_release)(nodus_bind_device_t dev, uint64_t va, size_t size_bytes);
    nodus_status_t (*phys_alloc)(nodus_bind_device_t dev, size_t size_bytes,
                                 nodus_bind_phys_mem_t *out_mem);
    void           (*phys_free)(nodus_bind_device_t dev, nodus_bind_phys_mem_t mem);
    nodus_status_t (*va_map)(nodus_bind_device_t dev, uint64_t va, size_t size_bytes,
                             nodus_bind_phys_mem_t mem);
    nodus_status_t (*va_unmap)(nodus_bind_device_t dev, uint64_t va, size_t size_bytes);
    nodus_status_t (*host_pin_alloc)(nodus_bind_device_t dev, size_t size_bytes, void **out_host_ptr);
    void           (*host_pin_free)(nodus_bind_device_t dev, void *host_ptr, size_t size_bytes);
    nodus_status_t (*dma_async)(nodus_bind_device_t dev, nodus_bind_tier_t dma_tier,
                                nodus_dma_dir_t dir, uint64_t dst_addr, uint64_t src_addr,
                                size_t size_bytes);

    /* Device zero-scrub, independent verification & chunk CRC32C */
    nodus_status_t (*device_scrub_zero)(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                        uint64_t dev_va, size_t size_bytes);
    nodus_status_t (*device_verify_zero)(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                         uint64_t dev_va, size_t size_bytes,
                                         uint64_t *out_nonzero_count);
    nodus_status_t (*device_crc32c_chunks)(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                           uint64_t dev_va, size_t size_bytes,
                                           uint32_t num_chunks, uint32_t *out_crcs);

    /* Direct peer transfer & fast-abort elastic collectives (optional for local-only HALs) */
    nodus_status_t (*peer_copy_async)(nodus_bind_device_t src_dev, uint32_t dst_device_index,
                                      nodus_bind_tier_t dma_tier, uint64_t dst_va,
                                      uint64_t src_va, size_t size_bytes);
    nodus_status_t (*comm_init)(nodus_bind_device_t dev, uint32_t rank, uint32_t world_size,
                                const uint8_t unique_id[128], nodus_bind_comm_t *out_comm);
    nodus_status_t (*comm_get_unique_id)(uint8_t out_unique_id[128]);
    nodus_status_t (*comm_allreduce)(nodus_bind_device_t dev, nodus_bind_comm_t comm,
                                     nodus_bind_tier_t tier, uint64_t send_va, uint64_t recv_va,
                                     size_t count, nodus_dtype_t dtype, nodus_reduce_op_t op);
    nodus_status_t (*comm_abort)(nodus_bind_device_t dev, nodus_bind_comm_t comm);
    void           (*comm_destroy)(nodus_bind_device_t dev, nodus_bind_comm_t comm);

    /* Optional thread-local tier activation hook (NULL on backends without per-tier contexts). */
    nodus_status_t (*tier_activate)(nodus_bind_device_t dev, nodus_bind_tier_t tier);
} nodus_hal_vtable_t;

typedef nodus_hal_vtable_t nodus_bind_vtable_t;

/* NodusBind registration API (used by built-in reference HALs and nodus_ext_v1 HAL plugins). */
NODUS_API nodus_status_t            nodus_bind_register(const nodus_bind_vtable_t *vtable);
NODUS_API nodus_status_t            nodus_bind_unregister(const nodus_bind_vtable_t *vtable);
NODUS_API const nodus_bind_vtable_t* nodus_bind_find(nodus_backend_kind_t kind);
NODUS_API const nodus_bind_vtable_t* nodus_bind_find_by_name(const char *name);
NODUS_API uint32_t                  nodus_bind_list_backends(nodus_backend_kind_t *out_kinds, uint32_t max_count);

/* Built-in reference CPU HAL (always available on every OS/architecture). */
NODUS_API const nodus_bind_vtable_t* nodus_bind_cpu_vtable(void);

/* Legacy NodusBind aliases (ABI-identical). */
NODUS_API nodus_status_t            nodus_hal_register(const nodus_hal_vtable_t *vtable);
NODUS_API nodus_status_t            nodus_hal_unregister(const nodus_hal_vtable_t *vtable);
NODUS_API const nodus_hal_vtable_t* nodus_hal_find(nodus_backend_kind_t kind);
NODUS_API const nodus_hal_vtable_t* nodus_hal_find_by_name(const char *name);
NODUS_API uint32_t                  nodus_hal_list_backends(nodus_backend_kind_t *out_kinds, uint32_t max_count);
NODUS_API const nodus_hal_vtable_t* nodus_hal_cpu_vtable(void);

#ifdef __cplusplus
}
#endif
#endif /* NODUS_BIND_H */
