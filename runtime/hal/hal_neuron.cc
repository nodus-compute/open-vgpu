/* SPDX-License-Identifier: Apache-2.0
 * Production AWS Trainium / Inferentia (libnrt.so) HAL Plugin for Nodus Continuum (ABI v1).
 *
 * ZERO vendor headers required; dynamically binds libnrt.so (or NODUS_NEURON_LIB):
 *   - nrt_init / nrt_close
 *   - nrt_get_total_nc_count / nrt_get_visible_nc_count
 *   - nrt_get_instance_info / nrt_get_vnc_memory_stats (optional telemetry)
 *   - nrt_tensor_allocate (NRT_TENSOR_PLACEMENT_DEVICE) / nrt_tensor_free
 *   - nrt_tensor_write / nrt_tensor_read / nrt_tensor_copy (on-device & cross-HBM P2P)
 *   - nrt_tensor_memset (optional hardware zero-scrub; falls back to chunked zero write)
 *   - nrt_pinned_malloc / nrt_pinned_free (optional Neuron zero-copy pinned host DMA)
 *
 * Maps stable logical virtual addresses onto physical NeuronCore HBM tensors so
 * the chip-agnostic core executes real HBM spill/restore, full HBM zero-scrub,
 * independent full-readback zero verification, cross-HBM P2P copies, and
 * Castagnoli CRC32C parity checks on physical trn1 / trn2 / inf2 instances.
 *
 * Exports nodus_bind_hal_vtable_v1() for direct loading via nodus_ext_load().
 */
#include "../include/nodus_bind.h"
#include "hal_crc32c.hpp"

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <map>
#include <mutex>
#include <new>
#include <sys/mman.h>
#include <unordered_map>
#include <vector>

namespace {

using nrt_status_t = int;
constexpr nrt_status_t kNrtSuccess = 0;
constexpr int kNrtFrameworkNoFw = 1;
constexpr int kNrtPlacementDevice = 0;
constexpr int kNrtPinnedMalloc = 0;

struct nrt_tensor_t;

/* ABI-exact prefix of nrt_instance_info_t and nrt_vnc_memory_stats_t (SDK 2.x). */
struct NrtInstanceInfo {
    uint32_t family;
    uint32_t size;
    char arch_name[16];
    char device_revision[8];
};

struct NrtVncMemStats {
    size_t bytes_used;
    size_t bytes_limit;
};

struct NrtSymbols {
    std::mutex mu;
    bool probed{false};
    void *lib{nullptr};
    int init_refs{0};
    bool did_init{false};

    nrt_status_t (*init)(int, const char*, const char*){nullptr};
    void         (*close_rt)(void){nullptr};
    nrt_status_t (*get_total_nc_count)(uint32_t*){nullptr};
    nrt_status_t (*get_visible_nc_count)(uint32_t*){nullptr};
    nrt_status_t (*get_instance_info)(NrtInstanceInfo*, size_t){nullptr};
    nrt_status_t (*get_vnc_memory_stats)(uint32_t, NrtVncMemStats*, size_t, size_t*){nullptr};
    nrt_status_t (*tensor_allocate)(int, int, size_t, const char*, nrt_tensor_t**){nullptr};
    void         (*tensor_free)(nrt_tensor_t**){nullptr};
    nrt_status_t (*tensor_write)(nrt_tensor_t*, const void*, size_t, size_t){nullptr};
    nrt_status_t (*tensor_read)(const nrt_tensor_t*, void*, size_t, size_t){nullptr};
    nrt_status_t (*tensor_copy)(const nrt_tensor_t*, size_t, nrt_tensor_t*, size_t, size_t){nullptr};
    nrt_status_t (*tensor_memset)(nrt_tensor_t*, uint64_t, int, size_t){nullptr};
    void*        (*pinned_malloc)(size_t, int){nullptr};
    void         (*pinned_free)(void*){nullptr};

    bool load() {
        std::lock_guard<std::mutex> lk(mu);
        if (probed) return lib != nullptr;
        probed = true;
        const char *env = std::getenv("NODUS_NEURON_LIB");
        if (env && *env) {
            lib = dlopen(env, RTLD_NOW | RTLD_LOCAL);
        } else {
            const char *candidates[] = {
                "libnrt.so",
                "libnrt.so.1",
                "/opt/aws/neuron/lib/libnrt.so",
                "/opt/aws/neuron/lib/libnrt.so.1",
            };
            for (const char *c : candidates) {
                lib = dlopen(c, RTLD_NOW | RTLD_LOCAL);
                if (lib) break;
            }
        }
        if (!lib) return false;
        auto sym = [&](auto &fn, const char *name) {
            fn = reinterpret_cast<std::remove_reference_t<decltype(fn)>>(dlsym(lib, name));
        };
        sym(init,                 "nrt_init");
        sym(close_rt,             "nrt_close");
        sym(get_total_nc_count,   "nrt_get_total_nc_count");
        sym(get_visible_nc_count, "nrt_get_visible_nc_count");
        sym(get_instance_info,    "nrt_get_instance_info");
        sym(get_vnc_memory_stats, "nrt_get_vnc_memory_stats");
        sym(tensor_allocate,      "nrt_tensor_allocate");
        sym(tensor_free,          "nrt_tensor_free");
        sym(tensor_write,         "nrt_tensor_write");
        sym(tensor_read,          "nrt_tensor_read");
        sym(tensor_copy,          "nrt_tensor_copy");
        sym(tensor_memset,        "nrt_tensor_memset");
        sym(pinned_malloc,        "nrt_pinned_malloc");
        sym(pinned_free,          "nrt_pinned_free");
        if (!get_total_nc_count && !get_visible_nc_count) {
            dlclose(lib);
            lib = nullptr;
            return false;
        }
        return true;
    }

    bool has_tensor_hbm() const noexcept {
        return tensor_allocate && tensor_free && tensor_write && tensor_read;
    }

    void retain_runtime() {
        std::lock_guard<std::mutex> lk(mu);
        if (!did_init && init) {
            if (init(kNrtFrameworkNoFw, "nodus", "1.0") == kNrtSuccess) {
                did_init = true;
            }
        }
        ++init_refs;
    }

    void release_runtime() {
        std::lock_guard<std::mutex> lk(mu);
        if (init_refs > 0) --init_refs;
        /* Keep NRT firmware initialized across device_open/close within the process
         * (cold nrt_init takes ~5.3s on physical trn1/inf2); tear down cleanly in ~NrtSymbols. */
    }

    ~NrtSymbols() {
        /* Do not invoke close_rt() during __cxa_finalize: the dlopen'd libnrt.so
         * may already have torn down its own static state. Kernel driver /dev/neuron*
         * reclaims all process HBM handles cleanly on process exit. */
    }
} g_nrt;

struct NeuronPhys {
    nrt_tensor_t *tensor{nullptr};
    size_t size_bytes{0};
    int vnc{0};
};

struct VaSlot {
    uint64_t base_va{0};
    size_t size_bytes{0};
    NeuronPhys *mapped{nullptr};
};

struct NeuronDev;
std::mutex g_open_devs_mu;
std::unordered_map<uint32_t, NeuronDev*> g_open_devs;

struct NeuronDev {
    uint32_t idx{0};
    uint32_t nc_count{1};
    std::mutex mu;
    uint64_t next_va{0x4E52540000000000ULL};
    std::map<uint64_t, VaSlot> slots;
    std::unordered_map<void*, bool> host_alloc_is_nrt_pinned;
};

struct NeuronTier {
    uint32_t nc_count{1};
    nodus_tier_role_t role{NODUS_TIER_FULL};
};

struct NeuronEvt {
    uint64_t timestamp_ns{0};
    int done{0};
};

bool resolve_va_locked(NeuronDev *d, uint64_t va, size_t len, NeuronPhys **out_phys, size_t *out_off) {
    auto it = d->slots.upper_bound(va);
    if (it == d->slots.begin()) return false;
    --it;
    const VaSlot &s = it->second;
    if (!s.mapped) return false;
    if (va < s.base_va) return false;
    const size_t off = static_cast<size_t>(va - s.base_va);
    if (off > s.size_bytes || len > s.size_bytes - off) return false;
    *out_phys = s.mapped;
    *out_off = off;
    return true;
}

nodus_status_t nrt_count(uint32_t *out) {
    if (!out) return NODUS_ERR_INVALID;
    if (!g_nrt.load()) return NODUS_ERR_NOT_FOUND;
    uint32_t n = 0;
    if (g_nrt.get_visible_nc_count && g_nrt.get_visible_nc_count(&n) == kNrtSuccess && n > 0) {
        *out = n;
        return NODUS_OK;
    }
    if (g_nrt.get_total_nc_count && g_nrt.get_total_nc_count(&n) == kNrtSuccess) {
        *out = n;
        return NODUS_OK;
    }
    return NODUS_ERR_FAULT;
}

const char* family_label(uint32_t fam) {
    switch (fam) {
        case 1: return "Inf1";
        case 2: case 3: return "Trainium1";
        case 4: case 7: return "Inferentia2";
        case 5: case 6: case 8: case 9: case 10: case 11: case 12: case 13: case 16: return "Trainium2";
        case 14: case 15: case 17: case 19: case 20: return "Trainium3";
        default: return "NeuronCore";
    }
}

nodus_status_t nrt_open(uint32_t idx, nodus_hal_device_t *out_dev, nodus_device_info_t *out_info) {
    if (!out_dev || !out_info) return NODUS_ERR_INVALID;
    if (!g_nrt.load()) return NODUS_ERR_NOT_FOUND;
    g_nrt.retain_runtime();

    uint32_t n = 0;
    const nodus_status_t rc = nrt_count(&n);
    if (rc != NODUS_OK || idx >= n) {
        g_nrt.release_runtime();
        return (rc != NODUS_OK) ? rc : NODUS_ERR_NOT_FOUND;
    }

    auto *d = new (std::nothrow) NeuronDev{};
    if (!d) {
        g_nrt.release_runtime();
        return NODUS_ERR_NOMEM;
    }
    d->idx = idx;
    d->nc_count = n;
    /* Distinct VA ranges per NeuronCore index so cross-core P2P handles are unambiguous. */
    d->next_va = 0x4E52540000000000ULL + (static_cast<uint64_t>(idx) << 40);

    nodus_device_info_t di{};
    di.device_index = idx;
    di.backend_kind = NODUS_BACKEND_NEURON;
    std::snprintf(di.backend_name, sizeof(di.backend_name), "neuron");

    const char *fam = "NeuronCore";
    const char *arch = "neuroncore-v2";
    NrtInstanceInfo ii{};
    if (g_nrt.get_instance_info && g_nrt.get_instance_info(&ii, sizeof(ii)) == kNrtSuccess) {
        fam = family_label(ii.family);
        if (ii.arch_name[0] != '\0') {
            ii.arch_name[sizeof(ii.arch_name) - 1] = '\0';
            arch = ii.arch_name;
        }
    }
    std::snprintf(di.device_name, sizeof(di.device_name), "AWS-%s-NC%u", fam, idx);
    std::snprintf(di.arch_id, sizeof(di.arch_id), "%s", arch);

    uint64_t caps = NODUS_CAP_STATIC_GRAPH | NODUS_CAP_ASYNC_DMA | NODUS_CAP_HOST_PINNED_ARENA;
    if (g_nrt.has_tensor_hbm()) {
        caps |= NODUS_CAP_VIRTUAL_MEMORY | NODUS_CAP_HW_SCRUB;
    }
    if (g_nrt.tensor_copy && n >= 2) {
        caps |= NODUS_CAP_P2P_DIRECT;
    }
    di.capabilities = caps;
    di.compute_units = 1U;
    di.compute_granularity = 1U;
    di.total_mem_bytes = 16ULL << 30; /* 16 GiB HBM per NeuronCore-v2 default */
    di.free_mem_bytes = 16ULL << 30;
    NrtVncMemStats mstats{};
    size_t stats_out = 0;
    if (g_nrt.get_vnc_memory_stats &&
        g_nrt.get_vnc_memory_stats(idx, &mstats, sizeof(mstats), &stats_out) == kNrtSuccess &&
        mstats.bytes_limit > 0) {
        di.total_mem_bytes = mstats.bytes_limit;
        di.free_mem_bytes = (mstats.bytes_limit > mstats.bytes_used)
                                ? (mstats.bytes_limit - mstats.bytes_used)
                                : 0ULL;
    }
    di.vmm_granularity_bytes = 2ULL << 20;
    di.dma_engines = 1U;
    di.peer_count = (n > 1) ? (n - 1U) : 0U;

    {
        std::lock_guard<std::mutex> dlk(g_open_devs_mu);
        g_open_devs[idx] = d;
    }
    *out_dev = reinterpret_cast<nodus_hal_device_t>(d);
    *out_info = di;
    return NODUS_OK;
}

void nrt_close_dev(nodus_hal_device_t dev) {
    if (!dev) return;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    {
        std::lock_guard<std::mutex> dlk(g_open_devs_mu);
        auto it = g_open_devs.find(d->idx);
        if (it != g_open_devs.end() && it->second == d) g_open_devs.erase(it);
    }
    delete d;
    g_nrt.release_runtime();
}

nodus_status_t nrt_tier_create(nodus_hal_device_t dev, nodus_tier_role_t role, uint32_t req,
                               nodus_hal_tier_t *out, uint32_t *granted, void **ns) {
    if (!dev || !out) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    const uint32_t units = (req > 0 && req <= d->nc_count) ? req : 1U;
    auto *t = new (std::nothrow) NeuronTier{units, role};
    if (!t) return NODUS_ERR_NOMEM;
    *out = reinterpret_cast<nodus_hal_tier_t>(t);
    if (granted) *granted = t->nc_count;
    if (ns) *ns = t;
    return NODUS_OK;
}

void nrt_tier_destroy(nodus_hal_device_t, nodus_hal_tier_t t) {
    delete reinterpret_cast<NeuronTier *>(t);
}

nodus_status_t nrt_tier_sync(nodus_hal_device_t, nodus_hal_tier_t t) {
    return t ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t nrt_evt_create(nodus_hal_device_t, nodus_hal_event_t *o) {
    if (!o) return NODUS_ERR_INVALID;
    auto *e = new (std::nothrow) NeuronEvt{0ULL, 0};
    if (!e) return NODUS_ERR_NOMEM;
    *o = reinterpret_cast<nodus_hal_event_t>(e);
    return NODUS_OK;
}

void nrt_evt_destroy(nodus_hal_device_t, nodus_hal_event_t e) {
    delete reinterpret_cast<NeuronEvt *>(e);
}

nodus_status_t nrt_evt_record(nodus_hal_device_t, nodus_hal_tier_t t, nodus_hal_event_t e) {
    if (!t || !e) return NODUS_ERR_INVALID;
    auto *ev = reinterpret_cast<NeuronEvt *>(e);
    ev->timestamp_ns = nodus::hal_util::monotonic_ns();
    ev->done = 1;
    return NODUS_OK;
}

nodus_status_t nrt_evt_query(nodus_hal_device_t, nodus_hal_event_t e, int *d) {
    if (!e || !d) return NODUS_ERR_INVALID;
    *d = reinterpret_cast<NeuronEvt *>(e)->done;
    return NODUS_OK;
}

nodus_status_t nrt_evt_wait(nodus_hal_device_t, nodus_hal_event_t e) {
    return e ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t nrt_tier_wait(nodus_hal_device_t, nodus_hal_tier_t t, nodus_hal_event_t e) {
    return (t && e) ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t nrt_evt_elapsed(nodus_hal_device_t, nodus_hal_event_t a, nodus_hal_event_t b, int64_t *ns) {
    if (!a || !b || !ns) return NODUS_ERR_INVALID;
    const uint64_t ta = reinterpret_cast<NeuronEvt *>(a)->timestamp_ns;
    const uint64_t tb = reinterpret_cast<NeuronEvt *>(b)->timestamp_ns;
    *ns = (tb >= ta) ? static_cast<int64_t>(tb - ta) : 0LL;
    return NODUS_OK;
}

nodus_status_t nrt_va_reserve(nodus_hal_device_t dev, size_t size_bytes, uint64_t *out_va) {
    if (!dev || size_bytes == 0 || !out_va) return NODUS_ERR_INVALID;
    if (!g_nrt.has_tensor_hbm()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    const size_t align = 2ULL << 20;
    const size_t span = ((size_bytes + align - 1ULL) / align) * align;
    const uint64_t va = d->next_va;
    d->next_va += span + align;
    d->slots[va] = VaSlot{va, size_bytes, nullptr};
    *out_va = va;
    return NODUS_OK;
}

void nrt_va_release(nodus_hal_device_t dev, uint64_t va, size_t) {
    if (!dev || !va) return;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    d->slots.erase(va);
}

nodus_status_t nrt_phys_alloc(nodus_hal_device_t dev, size_t size_bytes, nodus_hal_phys_mem_t *out_mem) {
    if (!dev || size_bytes == 0 || !out_mem) return NODUS_ERR_INVALID;
    if (!g_nrt.has_tensor_hbm()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    auto *pm = new (std::nothrow) NeuronPhys{};
    if (!pm) return NODUS_ERR_NOMEM;
    pm->size_bytes = size_bytes;
    pm->vnc = static_cast<int>(d->idx);
    if (g_nrt.tensor_allocate(kNrtPlacementDevice, pm->vnc, size_bytes, "nodus-hbm", &pm->tensor) != kNrtSuccess ||
        !pm->tensor) {
        delete pm;
        return NODUS_ERR_NOMEM;
    }
    *out_mem = reinterpret_cast<nodus_hal_phys_mem_t>(pm);
    return NODUS_OK;
}

void nrt_phys_free(nodus_hal_device_t, nodus_hal_phys_mem_t mem) {
    if (!mem) return;
    auto *pm = reinterpret_cast<NeuronPhys *>(mem);
    if (pm->tensor && g_nrt.tensor_free) {
        g_nrt.tensor_free(&pm->tensor);
    }
    delete pm;
}

nodus_status_t nrt_va_map(nodus_hal_device_t dev, uint64_t va, size_t size_bytes, nodus_hal_phys_mem_t mem) {
    if (!dev || !va || !mem) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    auto *pm = reinterpret_cast<NeuronPhys *>(mem);
    std::lock_guard<std::mutex> lk(d->mu);
    auto it = d->slots.find(va);
    if (it == d->slots.end() || size_bytes > it->second.size_bytes || size_bytes > pm->size_bytes) {
        return NODUS_ERR_INVALID;
    }
    it->second.mapped = pm;
    return NODUS_OK;
}

nodus_status_t nrt_va_unmap(nodus_hal_device_t dev, uint64_t va, size_t) {
    if (!dev || !va) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    auto it = d->slots.find(va);
    if (it == d->slots.end()) return NODUS_ERR_NOT_FOUND;
    it->second.mapped = nullptr;
    return NODUS_OK;
}

nodus_status_t nrt_host_pin(nodus_hal_device_t dev, size_t sz, void **out) {
    if (!out || sz == 0) return NODUS_ERR_INVALID;
    if (dev && g_nrt.pinned_malloc && g_nrt.pinned_free) {
        void *p = g_nrt.pinned_malloc(sz, kNrtPinnedMalloc);
        if (p) {
            auto *d = reinterpret_cast<NeuronDev *>(dev);
            std::lock_guard<std::mutex> lk(d->mu);
            d->host_alloc_is_nrt_pinned[p] = true;
            *out = p;
            return NODUS_OK;
        }
    }
    void *p = mmap(nullptr, sz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return NODUS_ERR_NOMEM;
    (void)mlock(p, sz);
    if (dev) {
        auto *d = reinterpret_cast<NeuronDev *>(dev);
        std::lock_guard<std::mutex> lk(d->mu);
        d->host_alloc_is_nrt_pinned[p] = false;
    }
    *out = p;
    return NODUS_OK;
}

void nrt_host_unpin(nodus_hal_device_t dev, void *p, size_t sz) {
    if (!p || sz == 0) return;
    bool was_nrt = false;
    if (dev) {
        auto *d = reinterpret_cast<NeuronDev *>(dev);
        std::lock_guard<std::mutex> lk(d->mu);
        auto it = d->host_alloc_is_nrt_pinned.find(p);
        if (it != d->host_alloc_is_nrt_pinned.end()) {
            was_nrt = it->second;
            d->host_alloc_is_nrt_pinned.erase(it);
        }
    }
    if (was_nrt && g_nrt.pinned_free) {
        g_nrt.pinned_free(p);
        return;
    }
    (void)munlock(p, sz);
    (void)munmap(p, sz);
}

nodus_status_t nrt_dma(nodus_hal_device_t dev, nodus_hal_tier_t tier, nodus_dma_dir_t dir,
                       uint64_t dst, uint64_t src, size_t sz) {
    if (!dev || !tier || sz == 0) return NODUS_ERR_INVALID;
    if (!g_nrt.has_tensor_hbm()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<NeuronDev *>(dev);

    if (dir == NODUS_DMA_H2D) {
        NeuronPhys *pm = nullptr; size_t off = 0;
        {
            std::lock_guard<std::mutex> lk(d->mu);
            if (!resolve_va_locked(d, dst, sz, &pm, &off)) return NODUS_ERR_INVALID;
        }
        return g_nrt.tensor_write(pm->tensor, reinterpret_cast<const void *>(src), off, sz) == kNrtSuccess
                   ? NODUS_OK : NODUS_ERR_IO;
    }
    if (dir == NODUS_DMA_D2H) {
        NeuronPhys *pm = nullptr; size_t off = 0;
        {
            std::lock_guard<std::mutex> lk(d->mu);
            if (!resolve_va_locked(d, src, sz, &pm, &off)) return NODUS_ERR_INVALID;
        }
        return g_nrt.tensor_read(pm->tensor, reinterpret_cast<void *>(dst), off, sz) == kNrtSuccess
                   ? NODUS_OK : NODUS_ERR_IO;
    }
    /* D2D: use native hardware nrt_tensor_copy when available, else bounded host bounce. */
    NeuronPhys *spm = nullptr, *dpm = nullptr;
    size_t soff = 0, doff = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, src, sz, &spm, &soff) ||
            !resolve_va_locked(d, dst, sz, &dpm, &doff)) {
            return NODUS_ERR_INVALID;
        }
    }
    if (g_nrt.tensor_copy) {
        if (g_nrt.tensor_copy(spm->tensor, soff, dpm->tensor, doff, sz) == kNrtSuccess) {
            return NODUS_OK;
        }
    }
    const size_t chunk = std::min<size_t>(sz, 16ULL << 20);
    std::vector<uint8_t> tmp(chunk);
    for (size_t pos = 0; pos < sz; pos += chunk) {
        const size_t n = std::min(chunk, sz - pos);
        if (g_nrt.tensor_read(spm->tensor, tmp.data(), soff + pos, n) != kNrtSuccess ||
            g_nrt.tensor_write(dpm->tensor, tmp.data(), doff + pos, n) != kNrtSuccess) {
            return NODUS_ERR_IO;
        }
    }
    return NODUS_OK;
}

nodus_status_t nrt_scrub_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                              uint64_t dev_va, size_t size_bytes) {
    if (!dev || !tier || !dev_va || size_bytes == 0) return NODUS_ERR_INVALID;
    if (!g_nrt.has_tensor_hbm()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    NeuronPhys *pm = nullptr; size_t off = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, dev_va, size_bytes, &pm, &off)) return NODUS_ERR_INVALID;
    }
    /* Prefer native on-device HBM zeroing via nrt_tensor_memset when available. */
    if (g_nrt.tensor_memset) {
        if (g_nrt.tensor_memset(pm->tensor, off, 0, size_bytes) == kNrtSuccess) {
            return NODUS_OK;
        }
    }
    const size_t chunk = std::min<size_t>(size_bytes, 16ULL << 20);
    std::vector<uint8_t> zeros(chunk, 0U);
    for (size_t pos = 0; pos < size_bytes; pos += chunk) {
        const size_t n = std::min(chunk, size_bytes - pos);
        if (g_nrt.tensor_write(pm->tensor, zeros.data(), off + pos, n) != kNrtSuccess) {
            return NODUS_ERR_IO;
        }
    }
    return NODUS_OK;
}

nodus_status_t nrt_verify_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                               uint64_t dev_va, size_t size_bytes, uint64_t *out_nonzero) {
    if (!dev || !tier || !out_nonzero) return NODUS_ERR_INVALID;
    if (size_bytes == 0) { *out_nonzero = 0ULL; return NODUS_OK; }
    if (!dev_va) return NODUS_ERR_INVALID;
    if (!g_nrt.has_tensor_hbm()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    NeuronPhys *pm = nullptr; size_t off = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, dev_va, size_bytes, &pm, &off)) return NODUS_ERR_INVALID;
    }
    const size_t chunk = std::min<size_t>(size_bytes, 16ULL << 20);
    void *pinned = (g_nrt.pinned_malloc && g_nrt.pinned_free) ? g_nrt.pinned_malloc(chunk, kNrtPinnedMalloc) : nullptr;
    std::vector<uint8_t> fallback;
    uint8_t *ptr = static_cast<uint8_t *>(pinned);
    if (!ptr) {
        fallback.resize(chunk);
        ptr = fallback.data();
    }
    uint64_t nonzero = 0ULL;
    for (size_t pos = 0; pos < size_bytes; pos += chunk) {
        const size_t n = std::min(chunk, size_bytes - pos);
        if (g_nrt.tensor_read(pm->tensor, ptr, off + pos, n) != kNrtSuccess) {
            if (pinned) g_nrt.pinned_free(pinned);
            return NODUS_ERR_IO;
        }
        nonzero += nodus::hal_util::count_nonzero_bytes(ptr, n);
    }
    if (pinned) g_nrt.pinned_free(pinned);
    *out_nonzero = nonzero;
    return NODUS_OK;
}

nodus_status_t nrt_crc32c_chunks(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                 uint64_t dev_va, size_t size_bytes,
                                 uint32_t num_chunks, uint32_t *out_crcs) {
    if (!dev || !tier || !dev_va || size_bytes == 0 || num_chunks == 0 || !out_crcs) {
        return NODUS_ERR_INVALID;
    }
    if (!g_nrt.has_tensor_hbm()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<NeuronDev *>(dev);
    NeuronPhys *pm = nullptr; size_t off = 0;
    {
        std::lock_guard<std::mutex> lk(d->mu);
        if (!resolve_va_locked(d, dev_va, size_bytes, &pm, &off)) return NODUS_ERR_INVALID;
    }
    void *pinned = (g_nrt.pinned_malloc && g_nrt.pinned_free) ? g_nrt.pinned_malloc(size_bytes, kNrtPinnedMalloc) : nullptr;
    std::vector<uint8_t> fallback;
    uint8_t *ptr = static_cast<uint8_t *>(pinned);
    if (!ptr) {
        fallback.resize(size_bytes);
        ptr = fallback.data();
    }
    if (g_nrt.tensor_read(pm->tensor, ptr, off, size_bytes) != kNrtSuccess) {
        if (pinned) g_nrt.pinned_free(pinned);
        return NODUS_ERR_IO;
    }
    nodus::hal_util::crc32c_chunks_parallel(ptr, size_bytes, num_chunks, out_crcs);
    if (pinned) g_nrt.pinned_free(pinned);
    return NODUS_OK;
}

nodus_status_t nrt_query_peer_link(nodus_hal_device_t src_dev, uint32_t dst_device_index,
                                   nodus_peer_link_info_t *out_link) {
    if (!src_dev || !out_link) return NODUS_ERR_INVALID;
    auto *s = reinterpret_cast<NeuronDev *>(src_dev);
    const bool same_chip = (s->idx / 2U) == (dst_device_index / 2U) && (g_nrt.tensor_copy != nullptr);
    nodus_peer_link_info_t link{};
    link.src_device = s->idx;
    link.dst_device = dst_device_index;
    link.p2p_direct_capable = same_chip ? 1U : 0U;
    link.estimated_bw_gbps = same_chip ? 384U : 32U;
    std::snprintf(link.interconnect, sizeof(link.interconnect), "%s",
                  same_chip ? "Neuron-OnChip-HBM" : "Host-PCIe");
    *out_link = link;
    return NODUS_OK;
}

nodus_status_t nrt_peer_copy_async(nodus_hal_device_t src_dev, uint32_t dst_device_index,
                                   nodus_hal_tier_t dma_tier, uint64_t dst_va,
                                   uint64_t src_va, size_t size_bytes) {
    if (!src_dev || !dma_tier || size_bytes == 0) return NODUS_ERR_INVALID;
    if (!g_nrt.tensor_copy) return NODUS_ERR_UNSUPPORTED;
    auto *sd = reinterpret_cast<NeuronDev *>(src_dev);
    NeuronDev *dd = nullptr;
    {
        std::lock_guard<std::mutex> dlk(g_open_devs_mu);
        auto it = g_open_devs.find(dst_device_index);
        if (it != g_open_devs.end()) dd = it->second;
    }
    if (!dd) return NODUS_ERR_NOT_FOUND;
    NeuronPhys *dpm = nullptr, *spm = nullptr;
    size_t doff = 0, soff = 0;
    if (dd == sd) {
        std::lock_guard<std::mutex> lk(dd->mu);
        if (!resolve_va_locked(dd, dst_va, size_bytes, &dpm, &doff) ||
            !resolve_va_locked(sd, src_va, size_bytes, &spm, &soff)) {
            return NODUS_ERR_INVALID;
        }
    } else {
        std::scoped_lock lk(dd->mu, sd->mu);
        if (!resolve_va_locked(dd, dst_va, size_bytes, &dpm, &doff) ||
            !resolve_va_locked(sd, src_va, size_bytes, &spm, &soff)) {
            return NODUS_ERR_INVALID;
        }
    }
    return g_nrt.tensor_copy(spm->tensor, soff, dpm->tensor, doff, size_bytes) == kNrtSuccess
               ? NODUS_OK : NODUS_ERR_IO;
}

const nodus_hal_vtable_t g_neuron_vtable = {
    NODUS_HAL_ABI_VERSION, NODUS_BACKEND_NEURON, "neuron",
    nrt_count, nrt_open, nrt_close_dev, nrt_query_peer_link,
    nrt_tier_create, nrt_tier_destroy, nrt_tier_sync,
    nrt_evt_create, nrt_evt_destroy, nrt_evt_record, nrt_evt_query,
    nrt_evt_wait, nrt_tier_wait, nrt_evt_elapsed,
    nrt_va_reserve, nrt_va_release, nrt_phys_alloc, nrt_phys_free,
    nrt_va_map, nrt_va_unmap,
    nrt_host_pin, nrt_host_unpin, nrt_dma,
    nrt_scrub_zero, nrt_verify_zero, nrt_crc32c_chunks,
    nrt_peer_copy_async,
    nullptr, nullptr, nullptr, nullptr, nullptr,
    nullptr
};

}  // namespace

extern "C" {
const nodus_hal_vtable_t* nodus_hal_neuron_vtable(void) { return &g_neuron_vtable; }
#ifndef NODUS_BUILTIN_HAL
NODUS_API const nodus_bind_vtable_t* nodus_bind_hal_vtable_v1(void) { return &g_neuron_vtable; }
#else
__attribute__((constructor)) static void register_nodus_hal_neuron_vtable_builtin(void) {
    (void)nodus_hal_register(&g_neuron_vtable);
}
#endif
}
