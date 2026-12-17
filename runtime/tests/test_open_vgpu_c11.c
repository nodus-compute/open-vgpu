/* SPDX-License-Identifier: Apache-2.0
 * Pure C11 strict ABI conformance test for standalone open-vgpu.
 * Zero references to commercial plugins or vendor SDKs.
 */
#include "nodus_open_vgpu.h"
#include <assert.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

/* Compile-time ABI layout assertions for Slots 2, 3, 4 vtables (C-SYNC-2) */
_Static_assert(sizeof(nodus_ext_kv_stream_vtable_v1_t) == 88, "Slot 2 kv_stream vtable must be 88B");
_Static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, struct_size) == 0, "kv_stream struct_size offset");
_Static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, abi_version) == 4, "kv_stream abi_version offset");
_Static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, name) == 8, "kv_stream name offset");
_Static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, create) == 16, "kv_stream create offset");

_Static_assert(sizeof(nodus_ext_comm_vtable_v1_t) == 88, "Slot 3 comm vtable must be 88B");
_Static_assert(offsetof(nodus_ext_comm_vtable_v1_t, struct_size) == 0, "comm struct_size offset");
_Static_assert(offsetof(nodus_ext_comm_vtable_v1_t, abi_version) == 4, "comm abi_version offset");
_Static_assert(offsetof(nodus_ext_comm_vtable_v1_t, name) == 8, "comm name offset");
_Static_assert(offsetof(nodus_ext_comm_vtable_v1_t, create) == 16, "comm create offset");

_Static_assert(sizeof(nodus_ext_fleet_vtable_v1_t) == 120, "Slot 4 fleet vtable must be 120B");
_Static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, struct_size) == 0, "fleet struct_size offset");
_Static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, abi_version) == 4, "fleet abi_version offset");
_Static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, name) == 8, "fleet name offset");
_Static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, create) == 16, "fleet create offset");

int main(void) {
    /* 1. NodusBind registry + CPU reference HAL */
    nodus_backend_kind_t kinds[8];
    uint32_t n = nodus_bind_list_backends(kinds, 8);
    assert(n >= 1);
    assert(nodus_bind_find(NODUS_BACKEND_CPU) != NULL);
    assert(nodus_bind_find_by_name("cpu") != NULL);

    nodus_ctx_t ctx = NULL;
    assert(nodus_ctx_create_by_name("cpu", 0, &ctx) == NODUS_OK);
    nodus_device_info_t info;
    assert(nodus_ctx_device_info(ctx, &info) == NODUS_OK);
    assert(info.compute_units >= 1);

    /* 2. NodusPulse lock-free SHM SLO bus */
    nodus_pulse_t bus = NULL;
    assert(nodus_pulse_open(NULL, 1, &bus) == NODUS_OK);
    assert(nodus_pulse_set_slo(bus, 25000, 10000) == NODUS_OK);
    assert(nodus_pulse_publish(bus, 0, 2, 18000, 7500) == NODUS_OK);
    nodus_pulse_snapshot_t snap;
    assert(nodus_pulse_read(bus, &snap) == NODUS_OK);
    assert(snap.phase == NODUS_PULSE_DECODE);

    /* 3. NodusYield 2-class compute yielding (serving vs. best-effort) */
    nodus_yield_t sched = NULL;
    assert(nodus_yield_create(ctx, bus, NULL, &sched) == NODUS_OK);
    nodus_yield_decision_t sdec;
    assert(nodus_yield_begin_quantum_for_class(
               sched, NODUS_YIELD_CLASS_SERVING, NODUS_YIELD_QUANTUM_COMPUTE, &sdec) == NODUS_OK);
    assert(sdec.yielded_for_prefill == 0);
    nodus_yield_decision_t bdec;
    assert(nodus_yield_begin_quantum_for_class(
               sched, NODUS_YIELD_CLASS_BEST_EFFORT, NODUS_YIELD_QUANTUM_COMPUTE, &bdec) == NODUS_OK);
    assert(nodus_yield_end_quantum(sched, bdec.selected_role) == NODUS_OK);
    nodus_yield_destroy(sched);

    /* 4. Local NodusLoom same-VA VMM spill/restore (standalone unattested local scrub) */
    nodus_loom_t loom = NULL;
    assert(nodus_loom_create(ctx, 4U << 20, 512U << 10, 2, &loom) == NODUS_OK);
    nodus_loom_slab_id_t sid = 0;
    uint64_t va = 0;
    assert(nodus_loom_alloc_slab(loom, 1U << 20, &sid, &va) == NODUS_OK);
    nodus_loom_metrics_t sm, rm;
    assert(nodus_loom_spill_slab(loom, sid, &sm) == NODUS_OK);
    assert(sm.same_va_preserved == 1);
    assert(sm.scrub_receipt.verified_zero == 1);
    assert(sm.scrub_receipt.sig_scheme == NODUS_SCRUB_SIG_NONE);
    assert(nodus_loom_restore_slab(loom, sid, &rm) == NODUS_OK);
    assert(rm.va_before == va && rm.va_after == va);
    assert(rm.crc_bit_exact == 1);
    assert(nodus_loom_free_slab(loom, sid) == NODUS_OK);
    nodus_loom_destroy(loom);

    /* 5. K8s DRA surface */
    nodus_dra_driver_t dra = NULL;
    assert(nodus_dra_create(2, 16ULL << 30, "/nodus_pulse_c11", &dra) == NODUS_OK);
    nodus_dra_claim_spec_t cspec;
    memset(&cspec, 0, sizeof(cspec));
    snprintf(cspec.claim_uid, sizeof(cspec.claim_uid), "claim-serving-01");
    snprintf(cspec.pod_namespace, sizeof(cspec.pod_namespace), "default");
    snprintf(cspec.pod_name, sizeof(cspec.pod_name), "vllm-0");
    cspec.device_index = 0;
    cspec.compute_pct = 60;
    cspec.mem_limit_bytes = 8ULL << 30;
    cspec.workload_class = NODUS_DRA_CLASS_SERVING;
    nodus_dra_prepared_claim_t prep;
    assert(nodus_dra_prepare_claim(dra, &cspec, &prep) == NODUS_OK);
    assert(prep.active == 1);
    assert(nodus_dra_unprepare_claim(dra, "claim-serving-01") == NODUS_OK);
    nodus_dra_destroy(dra);

    /* 6. nodus_ext_v1.1 plugin host API & neutral vtable checks */
    assert(nodus_ext_host_api() != NULL);
    assert(nodus_ext_host_api()->abi_major == NODUS_EXT_ABI_VERSION_MAJOR);
    assert(nodus_ext_host_api()->abi_minor == NODUS_EXT_ABI_VERSION_MINOR);
    assert(nodus_ext_host_api()->loom_spill_slab != NULL);
    assert(nodus_ext_host_api()->loom_restore_slab != NULL);
    assert(nodus_ext_host_api()->pulse_read != NULL);
    assert(nodus_ext_host_api()->loom_get_scrub_receipt_v2 != NULL);
    assert(sizeof(nodus_ext_kv_stream_vtable_v1_t) == 88);
    assert(sizeof(nodus_ext_comm_vtable_v1_t) == 88);
    assert(sizeof(nodus_ext_fleet_vtable_v1_t) == 120);
    assert(nodus_ext_query_slot(NODUS_EXT_SLOT_ATTESTED_SCRUB) == NULL);
    assert(nodus_ext_loaded_count() == 0);

    nodus_pulse_close(bus, 0);
    nodus_ctx_destroy(ctx);
    printf("PASS test_open_vgpu_c11 (strict C11 standalone open-vgpu, backends=%u)\n", n);
    return 0;
}
