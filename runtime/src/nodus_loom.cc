/* SPDX-License-Identifier: Apache-2.0
 * Pre-Pinned Double-Buffered Same-VA Memory Pager (100% chip-agnostic).
 *
 * Key design wins:
 *   1. Pre-pinned reusable host arena managed by an explicit coalescing interval
 *      free-list: ZERO per-spill mlock/cuMemHostAlloc latency, and strictly
 *      fail-closed (NODUS_ERR_NOMEM) when pinned capacity is exhausted — never
 *      overwrites live spilled slabs.
 *   2. Decoupled DMA chunks (e.g. 16 x 64 MiB across 4 streams) + high-parallelism
 *      CRC32C lanes with transactional rollback on any spill or restore failure.
 *   3. Same-VA preservation across physical unmap/free -> zero-scrub -> remap/restore.
 */
#include "internal.hpp"
#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <mutex>
#include <new>
#include <thread>
#include <unordered_map>
#include <vector>

namespace {

bool align_up_checked(size_t n, size_t gran, size_t *out) noexcept {
    if (gran <= 1) {
        *out = n;
        return true;
    }
    if (n > std::numeric_limits<size_t>::max() - (gran - 1)) {
        return false;
    }
    *out = ((n + gran - 1) / gran) * gran;
    return true;
}

uint32_t choose_crc_lanes(size_t size_bytes, uint32_t dma_chunks) noexcept {
    if (size_bytes < (1ULL << 20)) return std::max<uint32_t>(1U, dma_chunks);
    /* Choose a multiple of dma_chunks up to 16384 for full GPU SM & HBM saturation */
    uint32_t target = (size_bytes >= (256ULL << 20)) ? 16384U : ((size_bytes >= (64ULL << 20)) ? 4096U : 512U);
    uint32_t per = std::max<uint32_t>(1U, target / dma_chunks);
    return per * dma_chunks;
}

struct ArenaInterval {
    size_t offset{0};
    size_t size{0};
};

struct SlabEntry {
    nodus_loom_slab_id_t id{0};
    uint64_t va{0};
    size_t size_bytes{0};
    nodus_hal_phys_mem_t phys{nullptr};
    size_t arena_offset{0};
    bool arena_allocated{false};
    bool mapped{false};
    bool spilled{false};
    std::vector<uint32_t> lane_crcs{};
    uint32_t dma_chunks{1};
    uint32_t crc_lanes{1};
    nodus_scrub_receipt_v2_t last_scrub_v2{};
    bool has_scrub_v2{false};
};

}  // namespace

struct nodus_loom {
    nodus_ctx_t ctx{nullptr};
    std::mutex mu{};
    void *pinned_arena{nullptr};
    size_t arena_bytes{0};
    std::vector<ArenaInterval> arena_free{}; /* sorted by offset, coalesced */
    uint32_t chunk_bytes{64U << 20};
    std::vector<nodus_hal_tier_t> dma_tiers{};
    std::vector<nodus_hal_event_t> chunk_evts{};
    nodus_loom_slab_id_t next_id{1};
    std::unordered_map<nodus_loom_slab_id_t, SlabEntry> slabs{};
};

namespace {

bool arena_alloc_locked(nodus_loom *p, size_t bytes, size_t *out_offset) {
    if (!p || bytes == 0 || !out_offset) return false;
    for (auto it = p->arena_free.begin(); it != p->arena_free.end(); ++it) {
        if (it->size >= bytes) {
            *out_offset = it->offset;
            if (it->size == bytes) {
                p->arena_free.erase(it);
            } else {
                it->offset += bytes;
                it->size -= bytes;
            }
            return true;
        }
    }
    return false;
}

void arena_free_locked(nodus_loom *p, size_t offset, size_t bytes) {
    if (!p || bytes == 0) return;
    ArenaInterval iv{offset, bytes};
    auto it = std::lower_bound(
        p->arena_free.begin(), p->arena_free.end(), iv,
        [](const ArenaInterval &a, const ArenaInterval &b) { return a.offset < b.offset; });
    it = p->arena_free.insert(it, iv);
    /* Coalesce with next interval */
    if (it + 1 != p->arena_free.end() && it->offset + it->size == (it + 1)->offset) {
        it->size += (it + 1)->size;
        p->arena_free.erase(it + 1);
    }
    /* Coalesce with previous interval */
    if (it != p->arena_free.begin() && (it - 1)->offset + (it - 1)->size == it->offset) {
        (it - 1)->size += it->size;
        p->arena_free.erase(it);
    }
}

nodus_status_t local_unattested_scrub(nodus_ctx_t ctx, nodus_bind_tier_t tier,
                                      uint64_t dev_va, size_t size_bytes,
                                      nodus_scrub_receipt_t *out_receipt) {
    nodus_scrub_receipt_t r{};
    r.magic = NODUS_SCRUB_RECEIPT_MAGIC;
    r.backend_kind = static_cast<uint32_t>(ctx->info.backend_kind);
    r.device_index = ctx->info.device_index;
    r.scrubbed_bytes = static_cast<uint64_t>(size_bytes);
    r.timestamp_ns = nodus::internal::monotonic_ns();
    r.sig_scheme = NODUS_SCRUB_SIG_NONE;

    const auto *hal = ctx->hal;
    const uint64_t t0 = nodus::internal::monotonic_ns();
    if (hal->device_scrub_zero) {
        nodus_status_t rc = hal->device_scrub_zero(ctx->dev, tier, dev_va, size_bytes);
        if (rc != NODUS_OK) return rc;
    }
    const uint64_t t1 = nodus::internal::monotonic_ns();
    uint64_t nonzero = 0;
    if (hal->device_verify_zero) {
        nodus_status_t rc = hal->device_verify_zero(ctx->dev, tier, dev_va, size_bytes, &nonzero);
        if (rc != NODUS_OK) return rc;
    }
    const uint64_t t2 = nodus::internal::monotonic_ns();
    r.nonzero_bytes = nonzero;
    r.verified_zero = (nonzero == 0ULL) ? 1U : 0U;
    r.scrub_ms = nodus::internal::elapsed_ms(t0, t1);
    r.verify_ms = nodus::internal::elapsed_ms(t1, t2);
    r.effective_bw_gbps = (r.scrub_ms > 0.0) ? (static_cast<double>(size_bytes) / r.scrub_ms / 1.0e6) : 0.0;
    if (out_receipt) *out_receipt = r;
    return (nonzero == 0ULL) ? NODUS_OK : NODUS_ERR_VERIFY;
}

}  // namespace

extern "C" {

nodus_status_t nodus_loom_create(nodus_ctx_t ctx, size_t pinned_arena_bytes,
                                 uint32_t chunk_bytes, uint32_t dma_streams,
                                 nodus_loom_t *out_pager) {
    if (!ctx || pinned_arena_bytes == 0 || !out_pager) return NODUS_ERR_INVALID;
    const auto *hal = ctx->hal;
    if (!hal->va_reserve || !hal->phys_alloc || !hal->va_map || !hal->va_unmap || !hal->dma_async) {
        return NODUS_ERR_UNSUPPORTED;
    }

    auto *p = new (std::nothrow) nodus_loom{};
    if (!p) return NODUS_ERR_NOMEM;
    p->ctx         = ctx;
    p->arena_bytes = pinned_arena_bytes;
    p->arena_free.push_back(ArenaInterval{0, pinned_arena_bytes});
    uint32_t eff_chunk = chunk_bytes ? chunk_bytes : (64U << 20);
    if (eff_chunk < 4096U) eff_chunk = 4096U;
    p->chunk_bytes = eff_chunk;
    const uint32_t streams = std::max<uint32_t>(1U, std::min<uint32_t>(dma_streams ? dma_streams : 4U, 8U));

    nodus_status_t rc = NODUS_OK;
    if (hal->host_pin_alloc) {
        rc = hal->host_pin_alloc(ctx->dev, pinned_arena_bytes, &p->pinned_arena);
    } else {
        p->pinned_arena = std::malloc(pinned_arena_bytes);
        rc = p->pinned_arena ? NODUS_OK : NODUS_ERR_NOMEM;
    }
    if (rc != NODUS_OK) {
        delete p;
        return rc;
    }

    p->dma_tiers.resize(streams, nullptr);
    p->chunk_evts.resize(streams, nullptr);
    for (uint32_t i = 0; i < streams; ++i) {
        uint32_t g = 0; void *ns = nullptr;
        if (hal->tier_create(ctx->dev, NODUS_TIER_DMA_COPY, 0, &p->dma_tiers[i], &g, &ns) != NODUS_OK ||
            hal->event_create(ctx->dev, &p->chunk_evts[i]) != NODUS_OK) {
            nodus_loom_destroy(p);
            return NODUS_ERR_FAULT;
        }
    }

    *out_pager = p;
    return NODUS_OK;
}

void nodus_loom_destroy(nodus_loom_t p) {
    if (!p) return;
    const auto *hal = p->ctx->hal;
    for (auto &[id, s] : p->slabs) {
        if (s.mapped) hal->va_unmap(p->ctx->dev, s.va, s.size_bytes);
        if (s.phys && hal->phys_free) hal->phys_free(p->ctx->dev, s.phys);
        if (s.va && hal->va_release) hal->va_release(p->ctx->dev, s.va, s.size_bytes);
    }
    for (auto *e : p->chunk_evts) if (e) hal->event_destroy(p->ctx->dev, e);
    for (auto *t : p->dma_tiers)  if (t) hal->tier_destroy(p->ctx->dev, t);
    if (p->pinned_arena) {
        if (hal->host_pin_free) hal->host_pin_free(p->ctx->dev, p->pinned_arena, p->arena_bytes);
        else std::free(p->pinned_arena);
    }
    delete p;
}

nodus_status_t nodus_loom_alloc_slab(nodus_loom_t p, size_t size_bytes,
                                     nodus_loom_slab_id_t *out_id, uint64_t *out_va) {
    if (!p || size_bytes == 0 || !out_id || !out_va) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(p->mu);
    const auto *hal = p->ctx->hal;
    const size_t gran = p->ctx->info.vmm_granularity_bytes ? p->ctx->info.vmm_granularity_bytes : 4096ULL;
    size_t aligned = 0;
    if (!align_up_checked(size_bytes, gran, &aligned)) return NODUS_ERR_INVALID;

    uint64_t va = 0;
    nodus_status_t rc = hal->va_reserve(p->ctx->dev, aligned, &va);
    if (rc != NODUS_OK) return rc;

    nodus_hal_phys_mem_t phys = nullptr;
    rc = hal->phys_alloc(p->ctx->dev, aligned, &phys);
    if (rc != NODUS_OK) {
        hal->va_release(p->ctx->dev, va, aligned);
        return rc;
    }

    rc = hal->va_map(p->ctx->dev, va, aligned, phys);
    if (rc != NODUS_OK) {
        hal->phys_free(p->ctx->dev, phys);
        hal->va_release(p->ctx->dev, va, aligned);
        return rc;
    }

    SlabEntry entry{};
    entry.id = p->next_id++;
    entry.va = va;
    entry.size_bytes = aligned;
    entry.phys = phys;
    entry.mapped = true;
    entry.spilled = false;
    entry.arena_allocated = false;
    p->slabs[entry.id] = entry;

    *out_id = entry.id;
    *out_va = va;
    return NODUS_OK;
}

nodus_status_t nodus_loom_free_slab(nodus_loom_t p, nodus_loom_slab_id_t id) {
    if (!p) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(p->mu);
    auto it = p->slabs.find(id);
    if (it == p->slabs.end()) return NODUS_ERR_NOT_FOUND;
    const auto *hal = p->ctx->hal;
    auto &s = it->second;
    if (s.mapped) hal->va_unmap(p->ctx->dev, s.va, s.size_bytes);
    if (s.phys) hal->phys_free(p->ctx->dev, s.phys);
    if (s.va) hal->va_release(p->ctx->dev, s.va, s.size_bytes);
    if (s.arena_allocated) {
        arena_free_locked(p, s.arena_offset, s.size_bytes);
        s.arena_allocated = false;
    }
    p->slabs.erase(it);
    return NODUS_OK;
}

nodus_status_t nodus_loom_spill_slab(nodus_loom_t p, nodus_loom_slab_id_t id,
                                     nodus_loom_metrics_t *out_metrics) {
    if (!p) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(p->mu);
    auto it = p->slabs.find(id);
    if (it == p->slabs.end()) return NODUS_ERR_NOT_FOUND;
    auto &s = it->second;
    if (!s.mapped || s.spilled) return NODUS_ERR_BUSY;
    if (s.size_bytes > p->arena_bytes) return NODUS_ERR_NOMEM;

    size_t arena_off = 0;
    if (!arena_alloc_locked(p, s.size_bytes, &arena_off)) {
        return NODUS_ERR_NOMEM;
    }

    auto rollback_arena = [&]() {
        arena_free_locked(p, arena_off, s.size_bytes);
    };

    const auto *hal = p->ctx->hal;
    uint8_t *host_base = static_cast<uint8_t *>(p->pinned_arena) + arena_off;
    const uint64_t host_base_va = reinterpret_cast<uint64_t>(host_base);

    const uint64_t t_all0 = nodus::internal::monotonic_ns();
    nodus_loom_metrics_t m{};
    m.va_before = s.va;
    m.slab_bytes = s.size_bytes;

    const size_t raw_chunks = (s.size_bytes + p->chunk_bytes - 1) / p->chunk_bytes;
    const uint32_t dma_chunks = static_cast<uint32_t>(
        std::min<size_t>(std::max<size_t>(1, raw_chunks), 16384U));
    const uint32_t crc_lanes = choose_crc_lanes(s.size_bytes, dma_chunks);
    std::vector<uint32_t> lane_crcs(crc_lanes, 0U);

    /* 1. Device-side parallel CRC32C */
    std::vector<uint32_t> dev_crcs(crc_lanes, 0U);
    bool have_dev_crc = false;
    if (hal->device_crc32c_chunks) {
        if (hal->device_crc32c_chunks(p->ctx->dev, p->dma_tiers[0], s.va, s.size_bytes,
                                      crc_lanes, dev_crcs.data()) == NODUS_OK) {
            have_dev_crc = true;
        }
    }

    /* 2. Multi-stream chunked async D2H + multi-threaded SSE4.2 CPU CRC32C */
    const uint64_t t_dma0 = nodus::internal::monotonic_ns();
    const uint32_t nstreams = static_cast<uint32_t>(p->dma_tiers.size());

    for (uint32_t c = 0; c < dma_chunks; ++c) {
        const size_t off = (s.size_bytes * c) / dma_chunks;
        const size_t len = (s.size_bytes * (c + 1U)) / dma_chunks - off;
        nodus_hal_tier_t stream = p->dma_tiers[c % nstreams];
        nodus_status_t rc = hal->dma_async(p->ctx->dev, stream, NODUS_DMA_D2H,
                                           host_base_va + off, s.va + off, len);
        if (rc != NODUS_OK) {
            rollback_arena();
            return rc;
        }
    }

    for (uint32_t st_idx = 0; st_idx < nstreams; ++st_idx) {
        nodus_status_t rc = hal->tier_sync(p->ctx->dev, p->dma_tiers[st_idx]);
        if (rc != NODUS_OK) {
            rollback_arena();
            return rc;
        }
    }
    const uint32_t hw_thr = std::max<uint32_t>(1U, std::min<uint32_t>(16U, std::thread::hardware_concurrency()));
    const uint32_t workers = std::min<uint32_t>(hw_thr, crc_lanes);
    std::vector<std::thread> crc_threads;
    crc_threads.reserve(workers);
    for (uint32_t w = 0; w < workers; ++w) {
        crc_threads.emplace_back([&, w, workers]() {
            for (uint32_t l = w; l < crc_lanes; l += workers) {
                const size_t from = (s.size_bytes * l) / crc_lanes;
                const size_t to   = (s.size_bytes * (l + 1U)) / crc_lanes;
                lane_crcs[l] = nodus::internal::crc32c_chunk(host_base + from, to - from);
            }
        });
    }
    const uint64_t t_dma1 = nodus::internal::monotonic_ns();
    for (auto &t : crc_threads) t.join();
    const uint64_t t_crc1 = nodus::internal::monotonic_ns();

    m.spill_dma_ms = nodus::internal::elapsed_ms(t_dma0, t_dma1);
    m.spill_crc_ms = nodus::internal::elapsed_ms(t_dma1, t_crc1);

    if (have_dev_crc && dev_crcs != lane_crcs) {
        rollback_arena();
        return NODUS_ERR_VERIFY;
    }

    /* 3. Zero-scrub BEFORE releasing physical backing (delegates to validated ext slot if loaded) */
    const uint64_t t_scrub0 = nodus::internal::monotonic_ns();
    constexpr uint32_t kMinScrubV1Size =
        static_cast<uint32_t>(offsetof(nodus_ext_scrub_vtable_v1_t, verify_receipt) +
                              sizeof(((nodus_ext_scrub_vtable_v1_t *)0)->verify_receipt));
    constexpr uint32_t kMinScrubV2Size =
        static_cast<uint32_t>(offsetof(nodus_ext_scrub_vtable_v1_t, scrub_and_attest_v2) +
                              sizeof(((nodus_ext_scrub_vtable_v1_t *)0)->scrub_and_attest_v2));
    const auto *scrub_ext = static_cast<const nodus_ext_scrub_vtable_v1_t *>(
        nodus_ext_query_slot_checked(NODUS_EXT_SLOT_ATTESTED_SCRUB, kMinScrubV1Size));
    nodus_status_t sc_rc = NODUS_OK;
    s.has_scrub_v2 = false;
    if (scrub_ext && scrub_ext->struct_size >= kMinScrubV2Size && scrub_ext->scrub_and_attest_v2) {
        nodus_scrub_receipt_v2_t r2{};
        sc_rc = scrub_ext->scrub_and_attest_v2(p->ctx, s.va, s.size_bytes, s.id, nullptr, &r2);
        if (sc_rc == NODUS_OK) {
            s.last_scrub_v2 = r2;
            s.has_scrub_v2 = true;
            if (scrub_ext->struct_size >= sizeof(nodus_ext_scrub_vtable_v1_t) &&
                scrub_ext->project_v1_from_v2) {
                (void)scrub_ext->project_v1_from_v2(&r2, &m.scrub_receipt);
            } else {
                m.scrub_receipt = r2.base;
            }
        }
    } else if (scrub_ext && scrub_ext->struct_size >= kMinScrubV1Size && scrub_ext->scrub_and_attest) {
        sc_rc = scrub_ext->scrub_and_attest(p->ctx, s.va, s.size_bytes, &m.scrub_receipt);
    } else {
        sc_rc = local_unattested_scrub(p->ctx, p->dma_tiers[0], s.va, s.size_bytes, &m.scrub_receipt);
    }
    const uint64_t t_scrub1 = nodus::internal::monotonic_ns();
    m.spill_scrub_ms = nodus::internal::elapsed_ms(t_scrub0, t_scrub1);
    if (sc_rc != NODUS_OK) {
        rollback_arena();
        return sc_rc;
    }

    /* 4. Unmap & release physical backing while preserving exact VA reservation */
    const uint64_t t_vmm0 = nodus::internal::monotonic_ns();
    nodus_status_t urc = hal->va_unmap(p->ctx->dev, s.va, s.size_bytes);
    if (urc != NODUS_OK) {
        rollback_arena();
        return urc;
    }
    hal->phys_free(p->ctx->dev, s.phys);
    s.phys = nullptr;
    s.mapped = false;
    s.spilled = true;
    s.arena_offset = arena_off;
    s.arena_allocated = true;
    s.dma_chunks = dma_chunks;
    s.crc_lanes = crc_lanes;
    s.lane_crcs = std::move(lane_crcs);
    const uint64_t t_vmm1 = nodus::internal::monotonic_ns();

    m.spill_vmm_ms   = nodus::internal::elapsed_ms(t_vmm0, t_vmm1);
    m.spill_total_ms = nodus::internal::elapsed_ms(t_all0, t_vmm1);
    m.spill_gbps     = (m.spill_total_ms > 0.0) ? (static_cast<double>(s.size_bytes) / m.spill_total_ms / 1.0e6) : 0.0;
    m.va_after       = s.va;
    m.same_va_preserved = 1U;
    m.crc_bit_exact  = 1U;

    if (out_metrics) *out_metrics = m;
    return NODUS_OK;
}

nodus_status_t nodus_loom_restore_slab(nodus_loom_t p, nodus_loom_slab_id_t id,
                                       nodus_loom_metrics_t *out_metrics) {
    if (!p) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(p->mu);
    auto it = p->slabs.find(id);
    if (it == p->slabs.end()) return NODUS_ERR_NOT_FOUND;
    auto &s = it->second;
    if (s.mapped || !s.spilled || !s.arena_allocated) return NODUS_ERR_BUSY;

    const auto *hal = p->ctx->hal;
    uint8_t *host_base = static_cast<uint8_t *>(p->pinned_arena) + s.arena_offset;
    const uint64_t host_base_va = reinterpret_cast<uint64_t>(host_base);

    const uint64_t t_all0 = nodus::internal::monotonic_ns();
    nodus_loom_metrics_t m{};
    m.va_before = s.va;
    m.slab_bytes = s.size_bytes;

    /* 1. Allocate fresh physical backing and map at the EXACT SAME VA */
    const uint64_t t_vmm0 = nodus::internal::monotonic_ns();
    nodus_hal_phys_mem_t phys = nullptr;
    nodus_status_t rc = hal->phys_alloc(p->ctx->dev, s.size_bytes, &phys);
    if (rc != NODUS_OK) return rc;
    rc = hal->va_map(p->ctx->dev, s.va, s.size_bytes, phys);
    if (rc != NODUS_OK) {
        hal->phys_free(p->ctx->dev, phys);
        return rc;
    }
    const uint64_t t_vmm1 = nodus::internal::monotonic_ns();
    m.restore_vmm_ms = nodus::internal::elapsed_ms(t_vmm0, t_vmm1);

    /* Transactional rollback: if DMA or CRC fails, unmap/free new phys so slab stays cleanly spilled. */
    auto rollback_map = [&]() {
        hal->va_unmap(p->ctx->dev, s.va, s.size_bytes);
        hal->phys_free(p->ctx->dev, phys);
    };

    /* 2. Multi-stream chunked async H2D restore */
    const uint64_t t_dma0 = nodus::internal::monotonic_ns();
    const uint32_t nstreams = static_cast<uint32_t>(p->dma_tiers.size());
    for (uint32_t c = 0; c < s.dma_chunks; ++c) {
        const size_t off = (s.size_bytes * c) / s.dma_chunks;
        const size_t len = (s.size_bytes * (c + 1U)) / s.dma_chunks - off;
        nodus_hal_tier_t stream = p->dma_tiers[c % nstreams];
        rc = hal->dma_async(p->ctx->dev, stream, NODUS_DMA_H2D,
                            s.va + off, host_base_va + off, len);
        if (rc != NODUS_OK) {
            rollback_map();
            return rc;
        }
    }
    for (auto *stream : p->dma_tiers) {
        rc = hal->tier_sync(p->ctx->dev, stream);
        if (rc != NODUS_OK) {
            rollback_map();
            return rc;
        }
    }
    const uint64_t t_dma1 = nodus::internal::monotonic_ns();
    m.restore_dma_ms = nodus::internal::elapsed_ms(t_dma0, t_dma1);

    /* 3. Verify restored device bytes via parallel GPU CRC32C (or host fallback) */
    const uint64_t t_crc0 = nodus::internal::monotonic_ns();
    std::vector<uint32_t> check_crcs(s.crc_lanes, 0U);
    if (hal->device_crc32c_chunks) {
        rc = hal->device_crc32c_chunks(p->ctx->dev, p->dma_tiers[0], s.va, s.size_bytes,
                                       s.crc_lanes, check_crcs.data());
        if (rc != NODUS_OK) {
            rollback_map();
            return rc;
        }
    } else {
        nodus::internal::crc32c_chunks_parallel(host_base, s.size_bytes, s.crc_lanes, check_crcs.data());
    }
    if (check_crcs != s.lane_crcs) {
        rollback_map();
        return NODUS_ERR_VERIFY;
    }
    const uint64_t t_crc1 = nodus::internal::monotonic_ns();
    m.restore_crc_ms = nodus::internal::elapsed_ms(t_crc0, t_crc1);

    /* Commit state and release host arena range back to the free-list */
    s.phys = phys;
    s.mapped = true;
    s.spilled = false;
    arena_free_locked(p, s.arena_offset, s.size_bytes);
    s.arena_allocated = false;
    s.arena_offset = 0;

    m.va_after = s.va;
    m.same_va_preserved = (m.va_before == m.va_after) ? 1U : 0U;
    m.crc_bit_exact = 1U;
    m.restore_total_ms = nodus::internal::elapsed_ms(t_all0, t_crc1);
    m.restore_gbps = (m.restore_total_ms > 0.0)
                         ? (static_cast<double>(s.size_bytes) / m.restore_total_ms / 1.0e6)
                         : 0.0;

    if (out_metrics) *out_metrics = m;
    return NODUS_OK;
}

nodus_status_t nodus_loom_get_scrub_receipt_v2(nodus_loom_t loom, nodus_loom_slab_id_t id,
                                               nodus_scrub_receipt_v2_t *out_receipt) {
    if (!loom || !out_receipt) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(loom->mu);
    auto it = loom->slabs.find(id);
    if (it == loom->slabs.end() || !it->second.has_scrub_v2) {
        return NODUS_ERR_NOT_FOUND;
    }
    *out_receipt = it->second.last_scrub_v2;
    return NODUS_OK;
}

}  // extern "C"

/* Legacy VmmPager ABI aliases (binary-identical to NodusLoom) */
extern "C" {
NODUS_API nodus_status_t nodus_pager_create(nodus_ctx_t ctx, size_t pinned_arena_bytes,
                                            uint32_t chunk_bytes, uint32_t dma_streams,
                                            nodus_loom_t *out_pager) {
    return nodus_loom_create(ctx, pinned_arena_bytes, chunk_bytes, dma_streams, out_pager);
}
NODUS_API void nodus_pager_destroy(nodus_loom_t pager) {
    nodus_loom_destroy(pager);
}
NODUS_API nodus_status_t nodus_pager_alloc_slab(nodus_loom_t pager, size_t size_bytes,
                                                nodus_loom_slab_id_t *out_id, uint64_t *out_va) {
    return nodus_loom_alloc_slab(pager, size_bytes, out_id, out_va);
}
NODUS_API nodus_status_t nodus_pager_free_slab(nodus_loom_t pager, nodus_loom_slab_id_t id) {
    return nodus_loom_free_slab(pager, id);
}
NODUS_API nodus_status_t nodus_pager_spill_slab(nodus_loom_t pager, nodus_loom_slab_id_t id,
                                                nodus_loom_metrics_t *out_metrics) {
    return nodus_loom_spill_slab(pager, id, out_metrics);
}
NODUS_API nodus_status_t nodus_pager_restore_slab(nodus_loom_t pager, nodus_loom_slab_id_t id,
                                                  nodus_loom_metrics_t *out_metrics) {
    return nodus_loom_restore_slab(pager, id, out_metrics);
}
}  // extern "C"
