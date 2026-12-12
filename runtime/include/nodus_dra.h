/* SPDX-License-Identifier: Apache-2.0
 *
 * open-vgpu Kubernetes Dynamic Resource Allocation (DRA) C11 Integration Surface
 *
 * Provides the node-local resource claim, quota ledger, and NodePrepareResources /
 * NodeUnprepareResources lifecycle hooks used by the open-vgpu K8s DRA kubelet
 * plugin. 100% Apache-2.0, zero vendor headers, zero commercial dependencies.
 */
#ifndef NODUS_DRA_H
#define NODUS_DRA_H

#include "nodus_bind.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum nodus_dra_workload_class {
    NODUS_DRA_CLASS_SERVING     = 0,  /* Latency-critical serving claim */
    NODUS_DRA_CLASS_BEST_EFFORT = 1   /* Elastic best-effort claim */
} nodus_dra_workload_class_t;

typedef struct nodus_dra_claim_spec {
    char     claim_uid[64];
    char     pod_namespace[64];
    char     pod_name[64];
    uint32_t device_index;
    uint32_t compute_pct;             /* Requested compute floor (1..100) */
    uint64_t mem_limit_bytes;         /* Enforced HBM / device memory ceiling */
    nodus_dra_workload_class_t workload_class;
} nodus_dra_claim_spec_t;

typedef struct nodus_dra_prepared_claim {
    char     claim_uid[64];
    char     pulse_shm_name[64];      /* Bound NodusPulse POSIX SHM channel */
    char     cdi_device_id[128];      /* CDI identifier (e.g., open-vgpu.nodus.io/gpu=0-claim) */
    uint32_t device_index;
    uint32_t granted_compute_pct;
    uint64_t mem_limit_bytes;
    uint32_t active;
} nodus_dra_prepared_claim_t;

typedef struct nodus_dra_node_stats {
    uint32_t active_claims;
    uint32_t serving_claims;
    uint32_t best_effort_claims;
    uint64_t total_quota_bytes;
    uint64_t used_quota_bytes;
} nodus_dra_node_stats_t;

typedef struct nodus_dra_driver* nodus_dra_driver_t;

NODUS_API nodus_status_t nodus_dra_create(uint32_t num_devices, uint64_t mem_per_device_bytes,
                                const char *pulse_shm_name, nodus_dra_driver_t *out_drv);
NODUS_API nodus_status_t nodus_dra_create_per_device(uint32_t num_devices,
                                           const uint64_t *mem_per_device_bytes,
                                           const char *pulse_shm_name,
                                           nodus_dra_driver_t *out_drv);
NODUS_API void           nodus_dra_destroy(nodus_dra_driver_t drv);
NODUS_API nodus_status_t nodus_dra_prepare_claim(nodus_dra_driver_t drv,
                                       const nodus_dra_claim_spec_t *spec,
                                       nodus_dra_prepared_claim_t *out_prepared);
NODUS_API nodus_status_t nodus_dra_unprepare_claim(nodus_dra_driver_t drv, const char *claim_uid);
NODUS_API nodus_status_t nodus_dra_get_claim(nodus_dra_driver_t drv, const char *claim_uid,
                                   nodus_dra_prepared_claim_t *out_prepared);
NODUS_API nodus_status_t nodus_dra_get_stats(nodus_dra_driver_t drv, nodus_dra_node_stats_t *out_stats);

/* Process-wide open-vgpu memory quota ledger (fail-closed enforcement). */
NODUS_API int            nodus_openvgpu_charge(uint64_t bytes);
NODUS_API void           nodus_openvgpu_release(uint64_t bytes);
NODUS_API uint64_t       nodus_openvgpu_bytes(void);
NODUS_API void           nodus_openvgpu_set_limit(uint64_t limit_bytes);

#ifdef __cplusplus
}
#endif
#endif /* NODUS_DRA_H */
