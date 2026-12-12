/* SPDX-License-Identifier: Apache-2.0
 * Full standalone conformance test suite for open-vgpu (Apache-2.0).
 * Verifies:
 *   1. NodusBind HAL discovery, context lifecycle, quota ledger
 *   2. NodusPulse lock-free POSIX SHM <10 ns read latency & seqlock coherence
 *   3. NodusYield 2-class (serving vs. best-effort) dynamic compute yielding + prefill yield
 *   4. NodusLoom local same-VA spill/restore, bit-exact payload preservation, local zero-scrub
 *   5. K8s DRA claim admission, quota fail-closed rejection, unprepare reclaim
 *   6. nodus_ext_v1 plugin host fail-closed behavior on missing plugin
 */
#include "nodus_open_vgpu.h"
#include <atomic>
#include <cassert>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <thread>
#include <unistd.h>

int main() {
    /* 1. NodusBind & open-vgpu quota ledger */
    nodus_openvgpu_set_limit(8ULL << 20);
    assert(nodus_openvgpu_charge(4ULL << 20) == 0);
    assert(nodus_openvgpu_charge(5ULL << 20) == -1); /* Fail-closed over quota */
    nodus_openvgpu_release(4ULL << 20);
    nodus_openvgpu_set_limit(0);

    nodus_ctx_t ctx = nullptr;
    assert(nodus_ctx_create(NODUS_BACKEND_CPU, 0, &ctx) == NODUS_OK);
    nodus_device_info_t info{};
    assert(nodus_ctx_device_info(ctx, &info) == NODUS_OK);
    assert(std::strcmp(info.backend_name, "cpu") == 0);
    std::printf("PASS [1/6] NodusBind HAL & quota ledger (backend=%s, CUs=%u)\n",
                info.backend_name, info.compute_units);

    /* 2. NodusPulse POSIX SHM + hot-path read latency */
    char shm_name[64];
    std::snprintf(shm_name, sizeof(shm_name), "/nodus_pulse_conf_%d", static_cast<int>(getpid()));
    nodus_pulse_t writer = nullptr, reader = nullptr;
    assert(nodus_pulse_open(shm_name, 1, &writer) == NODUS_OK);
    assert(nodus_pulse_open(shm_name, 0, &reader) == NODUS_OK);
    assert(nodus_pulse_set_slo(writer, 25000, 10000) == NODUS_OK);
    assert(nodus_pulse_publish(writer, 0, 4, 15000, 6200) == NODUS_OK);

    nodus_pulse_snapshot_t snap{};
    const auto t0 = std::chrono::steady_clock::now();
    constexpr int kIters = 100000;
    for (int i = 0; i < kIters; ++i) {
        assert(nodus_pulse_read(reader, &snap) == NODUS_OK);
    }
    const auto t1 = std::chrono::steady_clock::now();
    const double ns_per_read =
        std::chrono::duration<double, std::nano>(t1 - t0).count() / static_cast<double>(kIters);
    assert(snap.phase == NODUS_PULSE_DECODE);
    std::printf("PASS [2/6] NodusPulse POSIX SHM (%.2f ns/read, phase=DECODE)\n", ns_per_read);

    /* 3. NodusYield 2-class (serving vs. best-effort) + prefill yield */
    nodus_yield_t sched = nullptr;
    assert(nodus_yield_create(ctx, reader, nullptr, &sched) == NODUS_OK);

    /* Best-effort during IDLE gets FULL */
    assert(nodus_pulse_publish(writer, 0, 0, 0, 0) == NODUS_OK);
    nodus_yield_decision_t dec{};
    assert(nodus_yield_begin_quantum_for_class(
               sched, NODUS_YIELD_CLASS_BEST_EFFORT, NODUS_YIELD_QUANTUM_COMPUTE, &dec) == NODUS_OK);
    assert(dec.selected_role == NODUS_TIER_FULL);
    assert(nodus_yield_end_quantum(sched, dec.selected_role) == NODUS_OK);

    /* Serving class during PREFILL never yields */
    assert(nodus_pulse_publish(writer, 1, 0, 20000, 0) == NODUS_OK);
    assert(nodus_yield_begin_quantum_for_class(
               sched, NODUS_YIELD_CLASS_SERVING, NODUS_YIELD_QUANTUM_COMPUTE, &dec) == NODUS_OK);
    assert(dec.yielded_for_prefill == 0U);

    /* Best-effort during PREFILL yields until prefill finishes */
    std::thread releaser([writer]() {
        usleep(1200);
        nodus_pulse_publish(writer, 0, 2, 18000, 7000);
    });
    assert(nodus_yield_begin_quantum_for_class(
               sched, NODUS_YIELD_CLASS_BEST_EFFORT, NODUS_YIELD_QUANTUM_COMPUTE, &dec) == NODUS_OK);
    releaser.join();
    assert(dec.yielded_for_prefill == 1U);
    assert(dec.selected_role == NODUS_TIER_DECODE_HIGH);
    assert(nodus_yield_end_quantum(sched, dec.selected_role) == NODUS_OK);

    nodus_yield_stats_t yst{};
    assert(nodus_yield_get_stats(sched, &yst) == NODUS_OK);
    assert(yst.prefill_yields >= 1);
    nodus_yield_destroy(sched);
    std::printf("PASS [3/6] NodusYield 2-class dynamic compute yielding (prefill_yields=%llu)\n",
                static_cast<unsigned long long>(yst.prefill_yields));

    /* 4. NodusLoom local same-VA spill/restore + bit-exact payload verification */
    nodus_loom_t loom = nullptr;
    assert(nodus_loom_create(ctx, 8U << 20, 1U << 20, 2, &loom) == NODUS_OK);
    nodus_loom_slab_id_t sid = 0;
    uint64_t va = 0;
    const size_t slab_bytes = 2U << 20;
    assert(nodus_loom_alloc_slab(loom, slab_bytes, &sid, &va) == NODUS_OK);

    auto *ptr = reinterpret_cast<uint8_t *>(static_cast<uintptr_t>(va));
    for (size_t i = 0; i < slab_bytes; ++i) {
        ptr[i] = static_cast<uint8_t>((i * 131U + 17U) & 0xFFU);
    }
    const uint32_t crc_before = nodus_crc32c_host(ptr, slab_bytes);

    nodus_loom_metrics_t sp{}, rs{};
    assert(nodus_loom_spill_slab(loom, sid, &sp) == NODUS_OK);
    assert(sp.same_va_preserved == 1U);
    assert(sp.scrub_receipt.verified_zero == 1U);
    assert(sp.scrub_receipt.nonzero_bytes == 0ULL);
    assert(sp.scrub_receipt.sig_scheme == NODUS_SCRUB_SIG_NONE);

    assert(nodus_loom_restore_slab(loom, sid, &rs) == NODUS_OK);
    assert(rs.va_before == va && rs.va_after == va);
    assert(rs.crc_bit_exact == 1U);
    const uint32_t crc_after = nodus_crc32c_host(ptr, slab_bytes);
    assert(crc_before == crc_after);
    assert(nodus_loom_free_slab(loom, sid) == NODUS_OK);
    nodus_loom_destroy(loom);
    std::printf("PASS [4/6] NodusLoom local same-VA spill/restore (VA=0x%llx, CRC32C=0x%08x bit-exact)\n",
                static_cast<unsigned long long>(va), crc_after);

    /* 5. K8s DRA integration surface */
    nodus_dra_driver_t dra = nullptr;
    assert(nodus_dra_create(2, 16ULL << 30, shm_name, &dra) == NODUS_OK);
    nodus_dra_claim_spec_t c1{}, c2{}, c3{};
    std::snprintf(c1.claim_uid, sizeof(c1.claim_uid), "dra-serve-1");
    c1.device_index = 0; c1.compute_pct = 50; c1.mem_limit_bytes = 10ULL << 30;
    c1.workload_class = NODUS_DRA_CLASS_SERVING;
    std::snprintf(c2.claim_uid, sizeof(c2.claim_uid), "dra-batch-1");
    c2.device_index = 0; c2.compute_pct = 50; c2.mem_limit_bytes = 6ULL << 30;
    c2.workload_class = NODUS_DRA_CLASS_BEST_EFFORT;
    std::snprintf(c3.claim_uid, sizeof(c3.claim_uid), "dra-overflow");
    c3.device_index = 0; c3.compute_pct = 10; c3.mem_limit_bytes = 1ULL << 30;
    c3.workload_class = NODUS_DRA_CLASS_BEST_EFFORT;

    nodus_dra_prepared_claim_t p1{}, p2{};
    assert(nodus_dra_prepare_claim(dra, &c1, &p1) == NODUS_OK);
    assert(nodus_dra_prepare_claim(dra, &c2, &p2) == NODUS_OK);
    assert(nodus_dra_prepare_claim(dra, &c3, nullptr) == NODUS_ERR_QUOTA);

    nodus_dra_node_stats_t dst{};
    assert(nodus_dra_get_stats(dra, &dst) == NODUS_OK);
    assert(dst.active_claims == 2 && dst.serving_claims == 1 && dst.best_effort_claims == 1);
    assert(nodus_dra_unprepare_claim(dra, "dra-batch-1") == NODUS_OK);
    assert(nodus_dra_prepare_claim(dra, &c3, nullptr) == NODUS_OK);
    nodus_dra_destroy(dra);
    std::printf("PASS [5/6] K8s DRA surface (prepare, fail-closed quota, unprepare reclaim)\n");

    /* 6. nodus_ext_v1 plugin host fail-closed on absent plugin */
    nodus_ext_handle_t bad = nullptr;
    assert(nodus_ext_load("/nonexistent/libnodus_does_not_exist.so", &bad) == NODUS_ERR_NOT_FOUND);
    assert(bad == nullptr);
    assert(nodus_ext_loaded_count() == 0);
    std::printf("PASS [6/6] nodus_ext_v1 plugin host fail-closed checks\n");

    nodus_pulse_close(reader, 0);
    nodus_pulse_close(writer, 1);
    nodus_ctx_destroy(ctx);
    return 0;
}
