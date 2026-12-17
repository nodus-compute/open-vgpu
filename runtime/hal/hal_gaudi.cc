/* SPDX-License-Identifier: Apache-2.0
 * Production Intel Gaudi SynapseAI (libSynapse.so) HAL Plugin for Nodus Continuum (ABI v1).
 *
 * ZERO vendor SDK headers required; uses pinned nodus_synapse_abi.h + dlopen of
 * NODUS_SYNAPSE_LIB or libSynapse.so:
 *   - synInitialize / synDestroy
 *   - synDeviceGetCount (optional) / synDeviceAcquire / synDeviceRelease / synDeviceGetMemoryInfo (optional)
 *   - synStreamCreate / synStreamDestroy / synStreamSynchronize
 *   - synDeviceMalloc / synDeviceFree / synHostMalloc / synHostFree
 *   - synMemCopyAsync (HOST_TO_DRAM / DRAM_TO_HOST / DRAM_TO_DRAM)
 *   - synMemsetD8Async (device HBM zero-scrub) + independent DRAM_TO_HOST readback verification
 *
 * Exports nodus_bind_hal_vtable_v1() for direct loading via nodus_ext_load().
 */
#include "../include/nodus_bind.h"
#include "abi/nodus_synapse_abi.h"
#include "hal_crc32c.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <map>
#include <mutex>
#include <new>
#include <vector>

namespace {

constexpr synStreamType kSynStreamCopyH2D = static_cast<synStreamType>(1);

struct SynSymbols {
    std::mutex mu;
    bool probed{false};
    void *lib{nullptr};
    int init_refs{0};
    bool did_init{false};

    synStatus (*initialize)(void){nullptr};
    synStatus (*destroy)(void){nullptr};
    synStatus (*device_get_count)(uint32_t*){nullptr};
    synStatus (*device_acquire)(synDeviceId*, const char*){nullptr};
    synStatus (*device_release)(synDeviceId){nullptr};
    synStatus (*device_get_mem_info)(synDeviceId, uint64_t*, uint64_t*){nullptr};
    synStatus (*stream_create)(synStreamHandle*, synDeviceId, synStreamType, uint32_t){nullptr};
    synStatus (*stream_destroy)(synStreamHandle){nullptr};
    synStatus (*stream_sync)(synStreamHandle){nullptr};
    synStatus (*device_malloc)(synDeviceId, uint64_t, uint64_t, uint32_t, uint64_t*){nullptr};
    synStatus (*device_free)(synDeviceId, uint64_t, uint32_t){nullptr};
    synStatus (*host_malloc)(synDeviceId, uint64_t, uint32_t, void**){nullptr};
    synStatus (*host_free)(synDeviceId, const void*, uint32_t){nullptr};
    synStatus (*mem_copy_async)(synStreamHandle, uint64_t, uint64_t, uint64_t, synDmaDir){nullptr};
    synStatus (*memset_d8_async)(uint64_t, unsigned char, size_t, synStreamHandle){nullptr};

    bool load() {
        std::lock_guard<std::mutex> lk(mu);
        if (probed) return lib != nullptr;
        probed = true;
        const char *env = std::getenv("NODUS_SYNAPSE_LIB");
        if (env && *env) {
            lib = dlopen(env, RTLD_NOW | RTLD_LOCAL);
        } else {
            lib = dlopen("libSynapse.so", RTLD_NOW | RTLD_LOCAL);
        }
        if (!lib) return false;

        auto sym = [&](auto &fn, const char *name) {
            fn = reinterpret_cast<std::remove_reference_t<decltype(fn)>>(dlsym(lib, name));
        };
        sym(initialize,          "synInitialize");
        sym(destroy,             "synDestroy");
        sym(device_get_count,    "synDeviceGetCount");
        sym(device_acquire,      "synDeviceAcquire");
        sym(device_release,      "synDeviceRelease");
        sym(device_get_mem_info, "synDeviceGetMemoryInfo");
        sym(stream_create,       "synStreamCreate");
        sym(stream_destroy,      "synStreamDestroy");
        sym(stream_sync,         "synStreamSynchronize");
        sym(device_malloc,       "synDeviceMalloc");
        sym(device_free,         "synDeviceFree");
        sym(host_malloc,         "synHostMalloc");
        sym(host_free,           "synHostFree");
        sym(mem_copy_async,      "synMemCopyAsync");
        sym(memset_d8_async,     "synMemsetD8Async");

        if (!initialize || !destroy || !device_acquire || !device_release ||
            !stream_create || !stream_destroy || !stream_sync) {
            dlclose(lib);
            lib = nullptr;
            return false;
        }
        return true;
    }

    bool has_hbm_io() const noexcept {
        return device_malloc && device_free && host_malloc && host_free &&
               mem_copy_async && memset_d8_async;
    }

    bool retain_runtime() {
        std::lock_guard<std::mutex> lk(mu);
        if (init_refs == 0) {
            if (initialize() != synSuccess) return false;
            did_init = true;
        }
        ++init_refs;
        return true;
    }

    void release_runtime() {
        std::lock_guard<std::mutex> lk(mu);
        if (init_refs > 0) --init_refs;
        if (init_refs == 0 && did_init) {
            (void)destroy();
            did_init = false;
        }
    }
} g_syn;

struct GaudiPhys {
    uint64_t dram_addr{0};
    size_t size_bytes{0};
};

struct VaSlot {
    uint64_t base_va{0};
    size_t size_bytes{0};
    GaudiPhys *mapped{nullptr};
};

struct GaudiDev {
    uint32_t idx{0};
    synDeviceId dev_id{0};
    synStreamHandle readback_stream{nullptr};
    std::mutex mu;
    uint64_t next_va{0x4741554400000000ULL};
    std::map<uint64_t, VaSlot> slots;
};

struct GaudiTier {
    synStreamHandle stream{nullptr};
    uint32_t units{1};
};

struct GaudiEvt {
    uint64_t timestamp_ns{0};
    int done{0};
};

bool resolve_va_locked(GaudiDev *d, uint64_t va, size_t len, uint64_t *out_dram) {
    auto it = d->slots.upper_bound(va);
    if (it == d->slots.begin()) return false;
    --it;
    const VaSlot &s = it->second;
    if (!s.mapped || va < s.base_va) return false;
    const size_t off = static_cast<size_t>(va - s.base_va);
    if (off > s.size_bytes || len > s.size_bytes - off) return false;
    *out_dram = s.mapped->dram_addr + off;
    return true;
}

nodus_status_t gaudi_count(uint32_t *out) {
    if (!out) return NODUS_ERR_INVALID;
    if (!g_syn.load()) return NODUS_ERR_NOT_FOUND;
    if (g_syn.device_get_count) {
        uint32_t n = 0;
        if (g_syn.device_get_count(&n) != synSuccess) return NODUS_ERR_FAULT;
        *out = n;
        return NODUS_OK;
    }
    *out = 1U;
    return NODUS_OK;
}

nodus_status_t gaudi_open(uint32_t idx, nodus_hal_device_t *out_dev, nodus_device_info_t *out_info) {
    if (!out_dev || !out_info) return NODUS_ERR_INVALID;
    if (!g_syn.load()) return NODUS_ERR_NOT_FOUND;
    if (!g_syn.retain_runtime()) return NODUS_ERR_FAULT;

    uint32_t n = 1;
    if (g_syn.device_get_count) {
        if (g_syn.device_get_count(&n) != synSuccess || idx >= n) {
            g_syn.release_runtime();
            return NODUS_ERR_NOT_FOUND;
        }
    }

    auto *d = new (std::nothrow) GaudiDev{};
    if (!d) {
        g_syn.release_runtime();
        return NODUS_ERR_NOMEM;
    }
    d->idx = idx;
    if (g_syn.device_acquire(&d->dev_id, nullptr) != synSuccess) {
        delete d;
        g_syn.release_runtime();
        return NODUS_ERR_FAULT;
    }
    if (g_syn.stream_create(&d->readback_stream, d->dev_id, STREAM_TYPE_COPY_DEVICE_TO_HOST, 0U) != synSuccess) {
        (void)g_syn.device_release(d->dev_id);
        delete d;
        g_syn.release_runtime();
        return NODUS_ERR_FAULT;
    }

    uint64_t free_b = 32ULL << 30, total_b = 32ULL << 30;
    if (g_syn.device_get_mem_info) {
        uint64_t f = 0, t = 0;
        if (g_syn.device_get_mem_info(d->dev_id, &f, &t) == synSuccess && t > 0) {
            free_b = f;
            total_b = t;
        }
    }

    nodus_device_info_t di{};
    di.device_index = idx;
    di.backend_kind = NODUS_BACKEND_GAUDI;
    std::snprintf(di.backend_name, sizeof(di.backend_name), "gaudi");
    std::snprintf(di.device_name, sizeof(di.device_name), "Intel-Gaudi-Synapse-%u", idx);
    std::snprintf(di.arch_id, sizeof(di.arch_id), "gaudi");
    uint64_t caps = NODUS_CAP_STATIC_GRAPH | NODUS_CAP_ASYNC_DMA;
    if (g_syn.has_hbm_io()) {
        caps |= NODUS_CAP_VIRTUAL_MEMORY | NODUS_CAP_HW_SCRUB | NODUS_CAP_HOST_PINNED_ARENA;
    }
    di.capabilities = caps;
    di.compute_units = 1U;
    di.compute_granularity = 1U;
    di.total_mem_bytes = total_b;
    di.free_mem_bytes = free_b;
    di.vmm_granularity_bytes = 2ULL << 20;
    di.dma_engines = 2U;
    di.peer_count = (n > 1) ? (n - 1U) : 0U;

    *out_dev = reinterpret_cast<nodus_hal_device_t>(d);
    *out_info = di;
    return NODUS_OK;
}

void gaudi_close(nodus_hal_device_t dev) {
    if (!dev) return;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    if (d->readback_stream) (void)g_syn.stream_destroy(d->readback_stream);
    (void)g_syn.device_release(d->dev_id);
    delete d;
    g_syn.release_runtime();
}

nodus_status_t gaudi_tier_create(nodus_hal_device_t dev, nodus_tier_role_t role, uint32_t req,
                                 nodus_hal_tier_t *out, uint32_t *g, void **ns) {
    if (!dev || !out) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    auto *t = new (std::nothrow) GaudiTier{nullptr, req ? req : 1U};
    if (!t) return NODUS_ERR_NOMEM;
    const synStreamType stype = (role == NODUS_TIER_DMA_COPY) ? kSynStreamCopyH2D : STREAM_TYPE_COMPUTE;
    if (g_syn.stream_create(&t->stream, d->dev_id, stype, 0U) != synSuccess) {
        if (stype != STREAM_TYPE_COMPUTE &&
            g_syn.stream_create(&t->stream, d->dev_id, STREAM_TYPE_COMPUTE, 0U) == synSuccess) {
            /* fallback to compute stream */
        } else {
            delete t;
            return NODUS_ERR_FAULT;
        }
    }
    *out = reinterpret_cast<nodus_hal_tier_t>(t);
    if (g) *g = t->units;
    if (ns) *ns = t->stream;
    return NODUS_OK;
}

void gaudi_tier_destroy(nodus_hal_device_t, nodus_hal_tier_t tier) {
    if (!tier) return;
    auto *t = reinterpret_cast<GaudiTier *>(tier);
    if (t->stream) (void)g_syn.stream_destroy(t->stream);
    delete t;
}

nodus_status_t gaudi_tier_sync(nodus_hal_device_t, nodus_hal_tier_t tier) {
    if (!tier) return NODUS_ERR_INVALID;
    return g_syn.stream_sync(reinterpret_cast<GaudiTier *>(tier)->stream) == synSuccess
               ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t gaudi_evt_create(nodus_hal_device_t, nodus_hal_event_t *o) {
    if (!o) return NODUS_ERR_INVALID;
    auto *e = new (std::nothrow) GaudiEvt{0ULL, 0};
    if (!e) return NODUS_ERR_NOMEM;
    *o = reinterpret_cast<nodus_hal_event_t>(e);
    return NODUS_OK;
}

void gaudi_evt_destroy(nodus_hal_device_t, nodus_hal_event_t e) {
    delete reinterpret_cast<GaudiEvt *>(e);
}

nodus_status_t gaudi_evt_record(nodus_hal_device_t, nodus_hal_tier_t tier, nodus_hal_event_t e) {
    if (!tier || !e) return NODUS_ERR_INVALID;
    if (g_syn.stream_sync(reinterpret_cast<GaudiTier *>(tier)->stream) != synSuccess) {
        return NODUS_ERR_FAULT;
    }
    auto *ev = reinterpret_cast<GaudiEvt *>(e);
    ev->timestamp_ns = nodus::hal_util::monotonic_ns();
    ev->done = 1;
    return NODUS_OK;
}

nodus_status_t gaudi_evt_query(nodus_hal_device_t, nodus_hal_event_t e, int *d) {
    if (!e || !d) return NODUS_ERR_INVALID;
    *d = reinterpret_cast<GaudiEvt *>(e)->done;
    return NODUS_OK;
}

nodus_status_t gaudi_evt_wait(nodus_hal_device_t, nodus_hal_event_t e) {
    return e ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t gaudi_tier_wait(nodus_hal_device_t, nodus_hal_tier_t t, nodus_hal_event_t e) {
    return (t && e) ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t gaudi_evt_elapsed(nodus_hal_device_t, nodus_hal_event_t a, nodus_hal_event_t b, int64_t *ns) {
    if (!a || !b || !ns) return NODUS_ERR_INVALID;
    const uint64_t ta = reinterpret_cast<GaudiEvt *>(a)->timestamp_ns;
    const uint64_t tb = reinterpret_cast<GaudiEvt *>(b)->timestamp_ns;
    *ns = (tb >= ta) ? static_cast<int64_t>(tb - ta) : 0LL;
    return NODUS_OK;
}

nodus_status_t gaudi_va_reserve(nodus_hal_device_t dev, size_t size_bytes, uint64_t *out_va) {
    if (!dev || size_bytes == 0 || !out_va) return NODUS_ERR_INVALID;
    if (!g_syn.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    const size_t align = 2ULL << 20;
    const size_t span = ((size_bytes + align - 1ULL) / align) * align;
    const uint64_t va = d->next_va;
    d->next_va += span + align;
    d->slots[va] = VaSlot{va, size_bytes, nullptr};
    *out_va = va;
    return NODUS_OK;
}

void gaudi_va_release(nodus_hal_device_t dev, uint64_t va, size_t) {
    if (!dev || !va) return;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    d->slots.erase(va);
}

nodus_status_t gaudi_phys_alloc(nodus_hal_device_t dev, size_t size_bytes, nodus_hal_phys_mem_t *out_mem) {
    if (!dev || size_bytes == 0 || !out_mem) return NODUS_ERR_INVALID;
    if (!g_syn.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    auto *pm = new (std::nothrow) GaudiPhys{};
    if (!pm) return NODUS_ERR_NOMEM;
    pm->size_bytes = size_bytes;
    if (g_syn.device_malloc(d->dev_id, static_cast<uint64_t>(size_bytes), 0ULL, 0U, &pm->dram_addr) != synSuccess ||
        pm->dram_addr == 0ULL) {
        delete pm;
        return NODUS_ERR_NOMEM;
    }
    *out_mem = reinterpret_cast<nodus_hal_phys_mem_t>(pm);
    return NODUS_OK;
}

void gaudi_phys_free(nodus_hal_device_t dev, nodus_hal_phys_mem_t mem) {
    if (!mem) return;
    auto *pm = reinterpret_cast<GaudiPhys *>(mem);
    if (dev && pm->dram_addr && g_syn.device_free) {
        (void)g_syn.device_free(reinterpret_cast<GaudiDev *>(dev)->dev_id, pm->dram_addr, 0U);
    }
    delete pm;
}

nodus_status_t gaudi_va_map(nodus_hal_device_t dev, uint64_t va, size_t size_bytes, nodus_hal_phys_mem_t mem) {
    if (!dev || !va || !mem) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    auto *pm = reinterpret_cast<GaudiPhys *>(mem);
    std::lock_guard<std::mutex> lk(d->mu);
    auto it = d->slots.find(va);
    if (it == d->slots.end() || size_bytes > it->second.size_bytes || size_bytes > pm->size_bytes) {
        return NODUS_ERR_INVALID;
    }
    it->second.mapped = pm;
    return NODUS_OK;
}

nodus_status_t gaudi_va_unmap(nodus_hal_device_t dev, uint64_t va, size_t) {
    if (!dev || !va) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    auto it = d->slots.find(va);
    if (it == d->slots.end()) return NODUS_ERR_NOT_FOUND;
    it->second.mapped = nullptr;
    return NODUS_OK;
}

nodus_status_t gaudi_host_pin(nodus_hal_device_t dev, size_t sz, void **out) {
    if (!dev || !out || sz == 0 || !g_syn.host_malloc) return NODUS_ERR_UNSUPPORTED;
    return g_syn.host_malloc(reinterpret_cast<GaudiDev *>(dev)->dev_id,
                             static_cast<uint64_t>(sz), 0U, out) == synSuccess
               ? NODUS_OK : NODUS_ERR_NOMEM;
}

void gaudi_host_unpin(nodus_hal_device_t dev, void *p, size_t) {
    if (dev && p && g_syn.host_free) {
        (void)g_syn.host_free(reinterpret_cast<GaudiDev *>(dev)->dev_id, p, 0U);
    }
}

nodus_status_t gaudi_dma(nodus_hal_device_t dev, nodus_hal_tier_t tier, nodus_dma_dir_t dir,
                         uint64_t dst, uint64_t src, size_t sz) {
    if (!dev || !tier || sz == 0) return NODUS_ERR_INVALID;
    if (!g_syn.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    synStreamHandle st = reinterpret_cast<GaudiTier *>(tier)->stream;

    uint64_t real_src = src, real_dst = dst;
    synDmaDir sdir = HOST_TO_DRAM;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (dir == NODUS_DMA_H2D) {
            if (!resolve_va_locked(d, dst, sz, &real_dst)) return NODUS_ERR_INVALID;
            sdir = HOST_TO_DRAM;
        } else if (dir == NODUS_DMA_D2H) {
            if (!resolve_va_locked(d, src, sz, &real_src)) return NODUS_ERR_INVALID;
            sdir = DRAM_TO_HOST;
            st = d->readback_stream;
        } else {
            if (!resolve_va_locked(d, src, sz, &real_src) ||
                !resolve_va_locked(d, dst, sz, &real_dst)) {
                return NODUS_ERR_INVALID;
            }
            sdir = DRAM_TO_DRAM;
        }
    }
    if (g_syn.mem_copy_async(st, real_src, static_cast<uint64_t>(sz), real_dst, sdir) != synSuccess) {
        return NODUS_ERR_IO;
    }
    /* Synchronize dedicated readback stream on D2H so caller's tier_sync sees completed bytes */
    if (dir == NODUS_DMA_D2H) {
        if (g_syn.stream_sync(st) != synSuccess) return NODUS_ERR_IO;
    }
    return NODUS_OK;
}

nodus_status_t gaudi_scrub_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                uint64_t dev_va, size_t size_bytes) {
    if (!dev || !tier || !dev_va || size_bytes == 0) return NODUS_ERR_INVALID;
    if (!g_syn.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    uint64_t dram = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, dev_va, size_bytes, &dram)) return NODUS_ERR_INVALID;
    }
    synStreamHandle st = reinterpret_cast<GaudiTier *>(tier)->stream;
    if (g_syn.memset_d8_async(dram, 0U, size_bytes, st) != synSuccess ||
        g_syn.stream_sync(st) != synSuccess) {
        return NODUS_ERR_FAULT;
    }
    return NODUS_OK;
}

nodus_status_t gaudi_verify_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                 uint64_t dev_va, size_t size_bytes, uint64_t *out_nonzero) {
    if (!dev || !tier || !out_nonzero) return NODUS_ERR_INVALID;
    if (size_bytes == 0) { *out_nonzero = 0ULL; return NODUS_OK; }
    if (!dev_va) return NODUS_ERR_INVALID;
    if (!g_syn.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    uint64_t dram = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, dev_va, size_bytes, &dram)) return NODUS_ERR_INVALID;
    }

    const size_t chunk = std::min<size_t>(size_bytes, 64ULL << 20);
    void *stage = nullptr;
    if (g_syn.host_malloc(d->dev_id, static_cast<uint64_t>(chunk), 0U, &stage) != synSuccess || !stage) {
        return NODUS_ERR_NOMEM;
    }

    uint64_t nonzero = 0ULL;
    nodus_status_t rc = NODUS_OK;
    for (size_t off = 0; off < size_bytes; off += chunk) {
        const size_t len = std::min(chunk, size_bytes - off);
        if (g_syn.mem_copy_async(d->readback_stream, dram + off, static_cast<uint64_t>(len),
                                 reinterpret_cast<uint64_t>(stage), DRAM_TO_HOST) != synSuccess ||
            g_syn.stream_sync(d->readback_stream) != synSuccess) {
            rc = NODUS_ERR_IO;
            break;
        }
        nonzero += nodus::hal_util::count_nonzero_bytes(static_cast<const uint8_t *>(stage), len);
    }
    /* Cleanse staging buffer before releasing pinned host memory */
    volatile uint8_t *vp = static_cast<volatile uint8_t *>(stage);
    for (size_t i = 0; i < chunk; ++i) vp[i] = 0U;
    (void)g_syn.host_free(d->dev_id, stage, 0U);

    if (rc == NODUS_OK) *out_nonzero = nonzero;
    return rc;
}

nodus_status_t gaudi_crc32c_chunks(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                   uint64_t dev_va, size_t size_bytes,
                                   uint32_t num_chunks, uint32_t *out_crcs) {
    if (!dev || !tier || !dev_va || size_bytes == 0 || num_chunks == 0 || !out_crcs) {
        return NODUS_ERR_INVALID;
    }
    if (!g_syn.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<GaudiDev *>(dev);
    uint64_t dram = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, dev_va, size_bytes, &dram)) return NODUS_ERR_INVALID;
    }
    void *stage = nullptr;
    if (g_syn.host_malloc(d->dev_id, static_cast<uint64_t>(size_bytes), 0U, &stage) != synSuccess || !stage) {
        return NODUS_ERR_NOMEM;
    }
    nodus_status_t rc = NODUS_OK;
    if (g_syn.mem_copy_async(d->readback_stream, dram, static_cast<uint64_t>(size_bytes),
                             reinterpret_cast<uint64_t>(stage), DRAM_TO_HOST) != synSuccess ||
        g_syn.stream_sync(d->readback_stream) != synSuccess) {
        rc = NODUS_ERR_IO;
    } else {
        nodus::hal_util::crc32c_chunks_parallel(static_cast<const uint8_t *>(stage),
                                                size_bytes, num_chunks, out_crcs);
    }
    (void)g_syn.host_free(d->dev_id, stage, 0U);
    return rc;
}

const nodus_hal_vtable_t g_gaudi_vtable = {
    NODUS_HAL_ABI_VERSION, NODUS_BACKEND_GAUDI, "gaudi",
    gaudi_count, gaudi_open, gaudi_close, nullptr,
    gaudi_tier_create, gaudi_tier_destroy, gaudi_tier_sync,
    gaudi_evt_create, gaudi_evt_destroy, gaudi_evt_record, gaudi_evt_query,
    gaudi_evt_wait, gaudi_tier_wait, gaudi_evt_elapsed,
    gaudi_va_reserve, gaudi_va_release, gaudi_phys_alloc, gaudi_phys_free,
    gaudi_va_map, gaudi_va_unmap,
    gaudi_host_pin, gaudi_host_unpin, gaudi_dma,
    gaudi_scrub_zero, gaudi_verify_zero, gaudi_crc32c_chunks,
    nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
    nullptr
};

}  // namespace

extern "C" {
const nodus_hal_vtable_t* nodus_hal_gaudi_vtable(void) { return &g_gaudi_vtable; }
#ifndef NODUS_BUILTIN_HAL
NODUS_API const nodus_bind_vtable_t* nodus_bind_hal_vtable_v1(void) { return &g_gaudi_vtable; }
#else
__attribute__((constructor)) static void register_nodus_hal_gaudi_vtable_builtin(void) {
    (void)nodus_hal_register(&g_gaudi_vtable);
}
#endif
}
