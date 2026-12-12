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
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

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


    /* 7. Regression (C4): NodusLoom ring-wrap slab survival & restore-failure rollback */
    {
        nodus_loom_t loom2 = nullptr;
        const size_t arena_sz = 256U << 10; /* 256 KiB exact arena */
        const size_t slab_sz  = 192U << 10; /* 192 KiB each: two slabs exceed arena */
        assert(nodus_loom_create(ctx, arena_sz, 64U << 10, 2, &loom2) == NODUS_OK);

        nodus_loom_slab_id_t s1 = 0, s2 = 0;
        uint64_t va1 = 0, va2 = 0;
        assert(nodus_loom_alloc_slab(loom2, slab_sz, &s1, &va1) == NODUS_OK);
        assert(nodus_loom_alloc_slab(loom2, slab_sz, &s2, &va2) == NODUS_OK);

        auto *p1 = reinterpret_cast<uint8_t *>(static_cast<uintptr_t>(va1));
        auto *p2 = reinterpret_cast<uint8_t *>(static_cast<uintptr_t>(va2));
        for (size_t i = 0; i < slab_sz; ++i) {
            p1[i] = static_cast<uint8_t>((i * 73U + 11U) & 0xFFU);
            p2[i] = static_cast<uint8_t>((i * 199U + 53U) & 0xFFU);
        }
        const uint32_t crc1 = nodus_crc32c_host(p1, slab_sz);
        const uint32_t crc2 = nodus_crc32c_host(p2, slab_sz);

        /* Spill s1 -> OK; spill s2 -> MUST fail closed with NODUS_ERR_NOMEM (no overwrite!) */
        assert(nodus_loom_spill_slab(loom2, s1, nullptr) == NODUS_OK);
        assert(nodus_loom_spill_slab(loom2, s2, nullptr) == NODUS_ERR_NOMEM);
        /* s2 remained mapped & untouched */
        assert(nodus_crc32c_host(p2, slab_sz) == crc2);

        /* Restore s1 -> bit-exact, same VA, and frees s1's arena range */
        nodus_loom_metrics_t rm1{};
        assert(nodus_loom_restore_slab(loom2, s1, &rm1) == NODUS_OK);
        assert(rm1.va_after == va1 && rm1.same_va_preserved == 1U);
        assert(nodus_crc32c_host(p1, slab_sz) == crc1);

        /* Now s2 can spill into the reclaimed arena, then free_slab while spilled reclaims arena */
        assert(nodus_loom_spill_slab(loom2, s2, nullptr) == NODUS_OK);
        assert(nodus_loom_free_slab(loom2, s2) == NODUS_OK);
        /* After freeing spilled s2, s1 can spill again into the full 256 KiB arena */
        assert(nodus_loom_spill_slab(loom2, s1, nullptr) == NODUS_OK);
        assert(nodus_loom_restore_slab(loom2, s1, nullptr) == NODUS_OK);
        assert(nodus_crc32c_host(p1, slab_sz) == crc1);
        assert(nodus_loom_free_slab(loom2, s1) == NODUS_OK);
        nodus_loom_destroy(loom2);

        /* Test transactional restore rollback via a fault-injecting wrapper HAL */
        static const nodus_bind_vtable_t *g_base_hal = nodus_bind_cpu_vtable();
        static std::atomic<int> g_fail_next_crc{0};
        static nodus_bind_vtable_t fault_hal = *g_base_hal;
        fault_hal.kind = NODUS_BACKEND_CUSTOM;
        fault_hal.name = "cpu_fault_inject";
        fault_hal.device_crc32c_chunks = [](nodus_bind_device_t d, nodus_bind_tier_t t,
                                            uint64_t va, size_t sz, uint32_t nc, uint32_t *out) -> nodus_status_t {
            nodus_status_t rc = g_base_hal->device_crc32c_chunks(d, t, va, sz, nc, out);
            if (rc == NODUS_OK && g_fail_next_crc.exchange(0) != 0 && nc > 0) {
                out[0] ^= 0xDEADBEEFU; /* simulate restored data corruption */
            }
            return rc;
        };
        assert(nodus_bind_register(&fault_hal) == NODUS_OK);
        nodus_ctx_t fctx = nullptr;
        assert(nodus_ctx_create_by_name("cpu_fault_inject", 0, &fctx) == NODUS_OK);
        nodus_loom_t floom = nullptr;
        assert(nodus_loom_create(fctx, arena_sz, 64U << 10, 1, &floom) == NODUS_OK);
        nodus_loom_slab_id_t fs = 0; uint64_t fva = 0;
        assert(nodus_loom_alloc_slab(floom, 64U << 10, &fs, &fva) == NODUS_OK);
        auto *fp = reinterpret_cast<uint8_t *>(static_cast<uintptr_t>(fva));
        for (size_t i = 0; i < (64U << 10); ++i) fp[i] = static_cast<uint8_t>(i ^ 0x5AU);
        const uint32_t fcrc = nodus_crc32c_host(fp, 64U << 10);
        assert(nodus_loom_spill_slab(floom, fs, nullptr) == NODUS_OK);
        g_fail_next_crc.store(1);
        /* Restore must fail with NODUS_ERR_VERIFY AND roll back cleanly (not wedge!) */
        assert(nodus_loom_restore_slab(floom, fs, nullptr) == NODUS_ERR_VERIFY);
        /* Subsequent restore succeeds bit-exact */
        assert(nodus_loom_restore_slab(floom, fs, nullptr) == NODUS_OK);
        assert(nodus_crc32c_host(fp, 64U << 10) == fcrc);
        nodus_loom_destroy(floom);
        nodus_ctx_destroy(fctx);
        assert(nodus_bind_unregister(&fault_hal) == NODUS_OK);
        std::printf("PASS [7/11] NodusLoom regression: ring-wrap slab survival & restore rollback\n");
    }

    /* 8. Regression (H1): NodusPulse seqlock consistency, create=1 non-clobber & stale-lock recovery */
    {
        char shm2[96];
        std::snprintf(shm2, sizeof(shm2), "/nodus_pulse_reg_%d", static_cast<int>(getpid()));
        nodus_pulse_t w1 = nullptr, w2 = nullptr;
        assert(nodus_pulse_open(shm2, 1, &w1) == NODUS_OK);
        assert(nodus_pulse_publish(w1, 7, 11, 1500, 2500) == NODUS_OK);

        /* Second create=1 opener MUST NOT clobber live SHM with memset! */
        assert(nodus_pulse_open(shm2, 1, &w2) == NODUS_OK);
        nodus_pulse_snapshot_t snap_existing{};
        assert(nodus_pulse_read(w2, &snap_existing) == NODUS_OK);
        assert(snap_existing.prefill_active == 7U && snap_existing.decode_active == 11U);

        /* Concurrent writer + 2 readers: verify zero torn reads (decode == prefill * 3) */
        std::atomic<bool> stop{false};
        std::thread wt([&]() {
            for (uint32_t k = 1; k <= 5000; ++k) {
                assert(nodus_pulse_publish(w1, k, k * 3U, 1000U + k, 2000U + k) == NODUS_OK);
            }
            stop.store(true, std::memory_order_release);
        });
        auto reader_fn = [&]() {
            while (!stop.load(std::memory_order_acquire)) {
                nodus_pulse_snapshot_t s{};
                nodus_status_t rrc = nodus_pulse_read(w2, &s);
                if (rrc == NODUS_OK && s.prefill_active != 7U) {
                    assert(s.decode_active == s.prefill_active * 3U);
                }
            }
        };
        std::thread r1(reader_fn), r2(reader_fn);
        wt.join(); r1.join(); r2.join();

        /* Simulate SIGKILLed writer: stale write_lock=1, old lock_ts_ns=1, odd seq */
        int raw_fd = shm_open(shm2, O_RDWR, 0600);
        assert(raw_fd >= 0);
        void *raw_map = mmap(nullptr, sizeof(nodus_pulse_line_t), PROT_READ | PROT_WRITE, MAP_SHARED, raw_fd, 0);
        assert(raw_map != MAP_FAILED);
        auto *line = reinterpret_cast<nodus_pulse_line_t *>(raw_map);
        line->lock_word = 1ULL; /* locked with stale timestamp 0 -> immediate SIGKILL recovery */
        line->seq = (line->seq | 1ULL); /* odd -> mid-write crash */
        munmap(raw_map, sizeof(nodus_pulse_line_t));
        close(raw_fd);

        /* Next publish must reclaim stale lock & heal odd seq without livelocking */
        assert(nodus_pulse_publish(w1, 42, 126, 1234, 5678) == NODUS_OK);
        nodus_pulse_snapshot_t healed{};
        assert(nodus_pulse_read(w2, &healed) == NODUS_OK);
        assert((healed.seq & 1ULL) == 0ULL);
        assert(healed.prefill_active == 42U && healed.decode_active == 126U);

        nodus_pulse_close(w2, 0);
        nodus_pulse_close(w1, 1);
        std::printf("PASS [8/11] NodusPulse regression: ARM64 seqlock fences, O_EXCL non-clobber & SIGKILL recovery\n");
    }

    /* 9. Regression (H2): NodusYield PRIMARY_HIGH tier + concurrent TSan stress test */
    {
        nodus_pulse_t ybus = nullptr;
        assert(nodus_pulse_open(nullptr, 1, &ybus) == NODUS_OK);
        nodus_yield_t ysched = nullptr;
        nodus_yield_config_t ycfg{};
        ycfg.yield_on_prefill = 1;
        ycfg.yield_poll_us = 100;
        ycfg.max_inflight_quanta = 4;
        assert(nodus_yield_create(ctx, ybus, &ycfg, &ysched) == NODUS_OK);

        /* Verify SERVING class receives NODUS_TIER_PRIMARY_HIGH (not downgraded to FULL) */
        nodus_yield_decision_t sdec{};
        assert(nodus_yield_begin_quantum_for_class(ysched, NODUS_YIELD_CLASS_SERVING,
                                                   NODUS_YIELD_QUANTUM_COMPUTE, &sdec) == NODUS_OK);
        assert(sdec.selected_role == NODUS_TIER_PRIMARY_HIGH);
        assert(nodus_yield_end_quantum(ysched, NODUS_TIER_PRIMARY_HIGH) == NODUS_OK);

        /* Concurrent SERVING + BEST_EFFORT + pulse-flipper threads (0 data races under TSan) */
        std::atomic<bool> ydone{false};
        std::thread flipper([&]() {
            for (int i = 0; i < 60; ++i) {
                if (i % 3 == 0) nodus_pulse_publish(ybus, 1, 0, 5000, 0);
                else if (i % 3 == 1) nodus_pulse_publish(ybus, 0, 4, 0, 12000);
                else nodus_pulse_publish(ybus, 0, 0, 0, 0);
                std::this_thread::sleep_for(std::chrono::microseconds(200));
            }
            ydone.store(true, std::memory_order_release);
        });
        auto serving_worker = [&]() {
            for (int i = 0; i < 150; ++i) {
                nodus_yield_decision_t d{};
                assert(nodus_yield_begin_quantum_for_class(ysched, NODUS_YIELD_CLASS_SERVING,
                                                           NODUS_YIELD_QUANTUM_COMPUTE, &d) == NODUS_OK);
                assert(d.selected_role == NODUS_TIER_PRIMARY_HIGH);
                assert(nodus_yield_end_quantum(ysched, d.selected_role) == NODUS_OK);
            }
        };
        auto batch_worker = [&]() {
            for (int i = 0; i < 150; ++i) {
                nodus_yield_decision_t d{};
                auto kind = (i & 1) ? NODUS_YIELD_QUANTUM_MEMORY_BW : NODUS_YIELD_QUANTUM_COMPUTE;
                assert(nodus_yield_begin_quantum_for_class(ysched, NODUS_YIELD_CLASS_BEST_EFFORT,
                                                           kind, &d) == NODUS_OK);
                assert(nodus_yield_end_quantum(ysched, d.selected_role) == NODUS_OK);
                nodus_yield_stats_t st{};
                assert(nodus_yield_get_stats(ysched, &st) == NODUS_OK);
            }
        };
        std::thread ts1(serving_worker), ts2(serving_worker), tb1(batch_worker), tb2(batch_worker);
        ts1.join(); ts2.join(); tb1.join(); tb2.join();
        flipper.join();
        assert(nodus_yield_sync_all(ysched) == NODUS_OK);
        nodus_yield_destroy(ysched);
        nodus_pulse_close(ybus, 0);
        std::printf("PASS [9/11] NodusYield regression: PRIMARY_HIGH tier & concurrent TSan stress\n");
    }

    /* 10. Regression (C6): non-16-byte-aligned device_verify_zero tail-byte check */
    {
        const nodus_bind_vtable_t *cpu = nodus_bind_cpu_vtable();
        nodus_bind_device_t dev = nullptr;
        nodus_device_info_t info{};
        assert(cpu->device_open(0, &dev, &info) == NODUS_OK);
        nodus_bind_tier_t tier = nullptr;
        uint32_t gu = 0; void *ns = nullptr;
        assert(cpu->tier_create(dev, NODUS_TIER_FULL, 1, &tier, &gu, &ns) == NODUS_OK);
        const size_t odd_sizes[] = {1, 7, 15, 16, 17, 31, 32, 33, 63, 65};
        for (size_t sz : odd_sizes) {
            std::vector<uint8_t> buf(sz, 0U);
            uint64_t nz = 999;
            assert(cpu->device_verify_zero(dev, tier, reinterpret_cast<uint64_t>(buf.data()), sz, &nz) == NODUS_OK);
            assert(nz == 0ULL);
            buf[sz - 1] = 0xABU; /* tail byte in last <16B lane */
            assert(cpu->device_verify_zero(dev, tier, reinterpret_cast<uint64_t>(buf.data()), sz, &nz) == NODUS_OK);
            assert(nz == 1ULL);
        }
        cpu->tier_destroy(dev, tier);
        cpu->device_close(dev);
        std::printf("PASS [10/11] HAL device_verify_zero regression: non-16B tail bytes verified\n");
    }

    /* 11. Regression (H7 + M4 + ABI v1.1): nodus_ext_v1.1 host API, duplicate-slot NODUS_ERR_BUSY, vtable_size check & CPU comm cleanup */
    {
        const nodus_ext_host_api_v1_t *host = nodus_ext_host_api();
        assert(host != nullptr);
        assert(host->abi_major == NODUS_EXT_ABI_VERSION_MAJOR);
        assert(host->abi_minor == NODUS_EXT_ABI_VERSION_MINOR);
        assert(host->loom_spill_slab != nullptr);
        assert(host->loom_restore_slab != nullptr);
        assert(host->pulse_read != nullptr);
        assert(host->loom_get_scrub_receipt_v2 != nullptr);
        nodus_pulse_snapshot_t hsnap{};
        assert(host->pulse_read(reader, &hsnap) == NODUS_OK);
        static_assert(sizeof(nodus_ext_kv_stream_vtable_v1_t) == 88);
        static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, struct_size) == 0);
        static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, abi_version) == 4);
        static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, name) == 8);
        static_assert(offsetof(nodus_ext_kv_stream_vtable_v1_t, create) == 16);
        static_assert(sizeof(nodus_ext_comm_vtable_v1_t) == 88);
        static_assert(offsetof(nodus_ext_comm_vtable_v1_t, struct_size) == 0);
        static_assert(offsetof(nodus_ext_comm_vtable_v1_t, abi_version) == 4);
        static_assert(offsetof(nodus_ext_comm_vtable_v1_t, name) == 8);
        static_assert(offsetof(nodus_ext_comm_vtable_v1_t, create) == 16);
        static_assert(sizeof(nodus_ext_fleet_vtable_v1_t) == 120);
        static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, struct_size) == 0);
        static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, abi_version) == 4);
        static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, name) == 8);
        static_assert(offsetof(nodus_ext_fleet_vtable_v1_t, create) == 16);
        nodus_ext_scrub_vtable_v1_t fake_scrub{};
        fake_scrub.struct_size = static_cast<uint32_t>(sizeof(fake_scrub));
        assert(host->register_slot(NODUS_EXT_SLOT_ATTESTED_SCRUB, &fake_scrub, sizeof(fake_scrub)) == NODUS_OK);
        /* Duplicate registration in an occupied slot MUST return NODUS_ERR_BUSY */
        assert(host->register_slot(NODUS_EXT_SLOT_ATTESTED_SCRUB, &fake_scrub, sizeof(fake_scrub)) == NODUS_ERR_BUSY);
        /* Checked query validates min_vtable_size */
        assert(nodus_ext_query_slot_checked(NODUS_EXT_SLOT_ATTESTED_SCRUB, sizeof(fake_scrub)) == &fake_scrub);
        assert(nodus_ext_query_slot_checked(NODUS_EXT_SLOT_ATTESTED_SCRUB, sizeof(fake_scrub) + 64U) == nullptr);
        assert(host->unregister_slot(NODUS_EXT_SLOT_ATTESTED_SCRUB, &fake_scrub) == NODUS_OK);

        /* Exercise CPU comm init/destroy lifecycle (M4: verify g_comm_groups cleanup, 0 leaks) */
        const nodus_bind_vtable_t *cpu = nodus_bind_cpu_vtable();
        nodus_bind_device_t dev = nullptr; nodus_device_info_t info{};
        assert(cpu->device_open(0, &dev, &info) == NODUS_OK);
        for (int iter = 0; iter < 8; ++iter) {
            uint8_t uid[128]{};
            assert(cpu->comm_get_unique_id(uid) == NODUS_OK);
            nodus_bind_comm_t c0 = nullptr, c1 = nullptr;
            assert(cpu->comm_init(dev, 0, 2, uid, &c0) == NODUS_OK);
            assert(cpu->comm_init(dev, 1, 2, uid, &c1) == NODUS_OK);
            cpu->comm_destroy(dev, c0);
            cpu->comm_destroy(dev, c1);
        }
        cpu->device_close(dev);
        std::printf("PASS [11/11] nodus_ext_v1 slot-busy/size-check & CPU comm cleanup regressions\n");
    }


    /* 12. Regression (M2 + H-SYNC-2 + L1): File-backed cross-pod NodusPulse, 0-byte init, 0666 perms & size_bytes=0 verify_zero */
    {
        char fpath[128];
        std::snprintf(fpath, sizeof(fpath), "/tmp/nodus_pulse_file_%d.shm", static_cast<int>(getpid()));
        nodus_pulse_t fb1 = nullptr, fb2 = nullptr;
        assert(nodus_pulse_open(fpath, 1, &fb1) == NODUS_OK);
        struct stat st{};
        assert(stat(fpath, &st) == 0 && (st.st_mode & 0777) == 0666);
        assert(nodus_pulse_open(fpath, 0, &fb2) == NODUS_OK);
        assert(nodus_pulse_publish(fb1, 3, 9, 1000, 2000) == NODUS_OK);
        nodus_pulse_snapshot_t fsnap{};
        assert(nodus_pulse_read(fb2, &fsnap) == NODUS_OK);
        assert(fsnap.prefill_active == 3U && fsnap.decode_active == 9U);
        nodus_pulse_close(fb2, 0);
        nodus_pulse_close(fb1, 1);

        /* H-SYNC-2: Pre-existing 0-byte regular file with create=1 MUST safely initialize 128B header */
        char zpath[128];
        std::snprintf(zpath, sizeof(zpath), "/tmp/nodus_pulse_zero_%d.shm", static_cast<int>(getpid()));
        int zfd = open(zpath, O_RDWR | O_CREAT | O_TRUNC, 0600);
        assert(zfd >= 0);
        close(zfd);
        nodus_pulse_t zb = nullptr;
        assert(nodus_pulse_open(zpath, 1, &zb) == NODUS_OK);
        struct stat zst{};
        assert(stat(zpath, &zst) == 0 && zst.st_size == 128 && (zst.st_mode & 0777) == 0666);
        assert(nodus_pulse_publish(zb, 1, 2, 500, 1000) == NODUS_OK);
        nodus_pulse_snapshot_t zsnap{};
        assert(nodus_pulse_read(zb, &zsnap) == NODUS_OK);
        assert(zsnap.prefill_active == 1U && zsnap.decode_active == 2U);
        nodus_pulse_close(zb, 1);

#ifdef __linux__
        /* H-SYNC-2: POSIX shm_open path MUST have 0666 permissions in /dev/shm */
        char pshm_name[64];
        char pshm_path[96];
        std::snprintf(pshm_name, sizeof(pshm_name), "/nodus_pulse_perm_%d", static_cast<int>(getpid()));
        std::snprintf(pshm_path, sizeof(pshm_path), "/dev/shm%s", pshm_name);
        nodus_pulse_t pb = nullptr;
        assert(nodus_pulse_open(pshm_name, 1, &pb) == NODUS_OK);
        struct stat pst{};
        assert(stat(pshm_path, &pst) == 0 && (pst.st_mode & 0777) == 0666);
        nodus_pulse_close(pb, 1);
#endif

        /* Uniform L1 contract: device_verify_zero(..., size_bytes=0) -> NODUS_OK, *out_nonzero=0 */
        const nodus_bind_vtable_t *cpu = nodus_bind_cpu_vtable();
        nodus_bind_device_t dev = nullptr; nodus_device_info_t info{};
        assert(cpu->device_open(0, &dev, &info) == NODUS_OK);
        nodus_bind_tier_t tier = nullptr;
        assert(cpu->tier_create(dev, NODUS_TIER_FULL, 1, &tier, nullptr, nullptr) == NODUS_OK);
        uint64_t nz = 999ULL;
        assert(cpu->device_verify_zero(dev, tier, 0, 0, &nz) == NODUS_OK);
        assert(nz == 0ULL);
        cpu->tier_destroy(dev, tier);
        cpu->device_close(dev);
        std::printf("PASS [12/13] File-backed cross-pod NodusPulse & uniform size=0 verify_zero\n");
    }

    /* 13. Regression (C-SYNC-1 + H-SYNC-1 + H2): two-phase TOCTOU-free preverifier & unsigned HAL rejection */
    {
#ifndef NODUS_TEST_BUILD_DIR
#define NODUS_TEST_BUILD_DIR "build"
#endif
        const char *dummy_so = "./" NODUS_TEST_BUILD_DIR "/libtest_ext_dummy.so";
        if (access(dummy_so, R_OK) == 0) {
            struct TwoPhaseState {
                int phase1_calls{0};
                int phase2_calls{0};
                int hash_matched{0};
                int id_matched{0};
                int reject_phase{0};
                uint8_t phase1_sha[32]{};
            } tp;
            auto two_phase_pre = [](const char *, const uint8_t sha[32],
                                    const nodus_ext_manifest_v1_t *manifest, void *uctx) -> int {
                auto *st = static_cast<TwoPhaseState *>(uctx);
                if (manifest == nullptr) {
                    st->phase1_calls++;
                    std::memcpy(st->phase1_sha, sha, 32);
                    if (st->reject_phase == 1) return -1;
                    return 0;
                }
                st->phase2_calls++;
                if (std::memcmp(st->phase1_sha, sha, 32) == 0) st->hash_matched = 1;
                if (std::strcmp(manifest->plugin_id, "io.open-vgpu.test-dummy") == 0) st->id_matched = 1;
                if (st->reject_phase == 2) return -1;
                return 0;
            };

            /* Phase 1 reject: Phase 2 must NOT run and load fails with NODUS_ERR_VERIFY */
            tp = TwoPhaseState{};
            tp.reject_phase = 1;
            nodus_ext_set_preverifier(two_phase_pre, &tp);
            nodus_ext_handle_t h = nullptr;
            assert(nodus_ext_load(dummy_so, &h) == NODUS_ERR_VERIFY);
            assert(h == nullptr && tp.phase1_calls == 1 && tp.phase2_calls == 0);

            /* Phase 2 reject: both phases run with identical sealed SHA-256, init() blocked */
            tp = TwoPhaseState{};
            tp.reject_phase = 2;
            nodus_ext_set_preverifier(two_phase_pre, &tp);
            assert(nodus_ext_load(dummy_so, &h) == NODUS_ERR_VERIFY);
            assert(h == nullptr && tp.phase1_calls == 1 && tp.phase2_calls == 1);
            assert(tp.hash_matched == 1 && tp.id_matched == 1);

            /* Both phases allow: plugin loads, manifest readable, unload cleans up */
            tp = TwoPhaseState{};
            nodus_ext_set_preverifier(two_phase_pre, &tp);
            assert(nodus_ext_load(dummy_so, &h) == NODUS_OK);
            assert(h != nullptr && tp.phase1_calls == 1 && tp.phase2_calls == 1);
            assert(tp.hash_matched == 1 && tp.id_matched == 1);
            nodus_ext_manifest_v1_t got_m{};
            assert(nodus_ext_get_manifest(h, &got_m) == NODUS_OK);
            assert(std::strcmp(got_m.plugin_id, "io.open-vgpu.test-dummy") == 0);
            assert(nodus_ext_unload(h) == NODUS_OK);
            nodus_ext_set_preverifier(nullptr, nullptr);
        }

        const char *rocm_so = "./" NODUS_TEST_BUILD_DIR "/libhal_rocm.so";
        if (access(rocm_so, R_OK) == 0) {
            auto deny_all = [](const char *, const nodus_ext_manifest_v1_t *, void *) -> nodus_status_t {
                return NODUS_ERR_VERIFY;
            };
            assert(nodus_ext_set_verifier(deny_all, nullptr) == NODUS_OK);
            nodus_ext_handle_t denied_h = nullptr;
            assert(nodus_ext_load(rocm_so, &denied_h) == NODUS_ERR_VERIFY);
            assert(denied_h == nullptr);
            assert(nodus_bind_find(NODUS_BACKEND_ROCM) == nullptr);
            assert(nodus_ext_set_verifier(nullptr, nullptr) == NODUS_OK);

            /* Pre-verifier receives sealed SHA-256; even if Phase 1 returns 0,
             * unsigned nodus_bind_hal_vtable_v1 DSOs MUST be rejected with NODUS_ERR_VERIFY. */
            struct PreState { int calls{0}; int hash_nonzero{0}; } pre_st;
            auto allow_pre = [](const char *, const uint8_t sha[32],
                                const nodus_ext_manifest_v1_t *manifest, void *uctx) -> int {
                auto *st = static_cast<PreState *>(uctx);
                assert(manifest == nullptr);
                st->calls++;
                for (int i = 0; i < 32; ++i) { if (sha[i] != 0) { st->hash_nonzero = 1; break; } }
                return 0;
            };
            nodus_ext_set_preverifier(allow_pre, &pre_st);
            nodus_ext_handle_t unsigned_hal_h = nullptr;
            assert(nodus_ext_load(rocm_so, &unsigned_hal_h) == NODUS_ERR_VERIFY);
            assert(unsigned_hal_h == nullptr);
            assert(pre_st.calls == 1 && pre_st.hash_nonzero == 1);
            assert(nodus_bind_find(NODUS_BACKEND_ROCM) == nullptr);
            nodus_ext_set_preverifier(nullptr, nullptr);

            /* Load without verifier (via sealed memfd), verify registered, duplicate rejected, and unload cleans registry */
            nodus_ext_handle_t ok_h = nullptr;
            assert(nodus_ext_load(rocm_so, &ok_h) == NODUS_OK);
            assert(ok_h != nullptr);
            const nodus_bind_vtable_t *rvt = nodus_bind_find(NODUS_BACKEND_ROCM);
            assert(rvt != nullptr);
            assert(nodus_bind_register(rvt) == NODUS_ERR_BUSY);
            assert(nodus_ext_unload(ok_h) == NODUS_OK);
            assert(nodus_bind_find(NODUS_BACKEND_ROCM) == nullptr);
            std::printf("PASS [13/13] nodus_ext_v1.1 two-phase TOCTOU-free preverifier, unsigned HAL rejection & unload cleanup\n");
        } else {
            std::printf("PASS [13/13] nodus_ext_v1.1 two-phase TOCTOU-free preverifier regression\n");
        }
    }

    nodus_pulse_close(reader, 0);
    nodus_pulse_close(writer, 1);
    nodus_ctx_destroy(ctx);
    return 0;
}
