/* SPDX-License-Identifier: Apache-2.0
 * Production Google TPU / OpenXLA PJRT C-API v0 HAL Plugin for Nodus Continuum (ABI v1).
 *
 * ZERO vendor SDK headers required; uses pinned nodus_pjrt_abi.h + dlopen of
 * NODUS_PJRT_PLUGIN or libtpu.so:
 *   - GetPjrtApi -> PJRT_Plugin_Initialize -> PJRT_Client_Create
 *   - PJRT_Client_AddressableDevices / PJRT_Client_PlatformName
 *   - Real TPU HBM buffer allocation & transfers via PJRT_Client_BufferFromHostBuffer,
 *     PJRT_Buffer_ToHostBuffer, PJRT_Buffer_Delete, PJRT_Buffer_Destroy, PJRT_Event_Await
 *   - Stable logical VA mapping for chip-agnostic spill/restore, zero-scrub,
 *     independent full-readback zero verification, and Castagnoli CRC32C parity checks.
 *
 * Exports nodus_bind_hal_vtable_v1() for direct loading via nodus_ext_load().
 */
#include "../include/nodus_bind.h"
#include "abi/nodus_pjrt_ext.h"
#include "hal_crc32c.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <map>
#include <mutex>
#include <new>
#include <sys/mman.h>
#include <vector>

namespace {

bool pjrt_ok(const PJRT_Api *api, PJRT_Error *err) noexcept {
    if (!err) return true;
    if (api && api->PJRT_Error_Destroy) {
        PJRT_Error_Destroy_Args a{PJRT_Error_Destroy_Args_STRUCT_SIZE, nullptr, err};
        api->PJRT_Error_Destroy(&a);
    }
    return false;
}

bool pjrt_await_event(const PJRT_Api *api, PJRT_Event *ev) noexcept {
    if (!ev) return true;
    bool ok = true;
    if (api->PJRT_Event_Await) {
        PJRT_Event_Await_Args a{PJRT_Event_Await_Args_STRUCT_SIZE, nullptr, ev};
        ok = pjrt_ok(api, api->PJRT_Event_Await(&a));
    }
    if (api->PJRT_Event_Destroy) {
        PJRT_Event_Destroy_Args d{PJRT_Event_Destroy_Args_STRUCT_SIZE, nullptr, ev};
        (void)pjrt_ok(api, api->PJRT_Event_Destroy(&d));
    }
    return ok;
}

struct PjrtRuntime {
    std::mutex mu;
    bool probed{false};
    void *lib{nullptr};
    const PJRT_Api *api{nullptr};
    PJRT_Client *client{nullptr};
    std::vector<PJRT_Device*> devices{};
    char platform_name[64]{"pjrt"};

    bool load() {
        std::lock_guard<std::mutex> lk(mu);
        if (probed) return api != nullptr && client != nullptr;
        probed = true;
        const char *env = std::getenv("NODUS_PJRT_PLUGIN");
        if (env && *env) {
            lib = dlopen(env, RTLD_NOW | RTLD_LOCAL);
        } else {
            lib = dlopen("libtpu.so", RTLD_NOW | RTLD_LOCAL);
        }
        if (!lib) return false;

        using GetApiFn = const PJRT_Api* (*)(void);
        auto get_api = reinterpret_cast<GetApiFn>(dlsym(lib, "GetPjrtApi"));
        if (!get_api) {
            dlclose(lib);
            lib = nullptr;
            return false;
        }
        api = get_api();
        if (!api || api->pjrt_api_version.major_version != PJRT_API_MAJOR ||
            !api->PJRT_Client_Create || !api->PJRT_Client_Destroy) {
            api = nullptr;
            dlclose(lib);
            lib = nullptr;
            return false;
        }
        if (api->PJRT_Plugin_Initialize) {
            PJRT_Plugin_Initialize_Args init_a{PJRT_Plugin_Initialize_Args_STRUCT_SIZE, nullptr};
            if (!pjrt_ok(api, api->PJRT_Plugin_Initialize(&init_a))) {
                api = nullptr;
                return false;
            }
        }
        PJRT_Client_Create_Args ca{};
        ca.struct_size = PJRT_Client_Create_Args_STRUCT_SIZE;
        if (!pjrt_ok(api, api->PJRT_Client_Create(&ca)) || !ca.client) {
            api = nullptr;
            return false;
        }
        client = ca.client;

        if (api->PJRT_Client_PlatformName) {
            auto fn = reinterpret_cast<PJRT_Client_PlatformName_Fn *>(api->PJRT_Client_PlatformName);
            PJRT_Client_PlatformName_Args pa{PJRT_Client_PlatformName_Args_STRUCT_SIZE, nullptr, client, nullptr, 0};
            if (pjrt_ok(api, fn(&pa)) && pa.platform_name && pa.platform_name_size > 0) {
                const size_t n = std::min(sizeof(platform_name) - 1, pa.platform_name_size);
                std::memcpy(platform_name, pa.platform_name, n);
                platform_name[n] = '\0';
            }
        }

        if (api->PJRT_Client_AddressableDevices) {
            auto fn = reinterpret_cast<PJRT_Client_AddressableDevices_Fn *>(api->PJRT_Client_AddressableDevices);
            PJRT_Client_AddressableDevices_Args da{PJRT_Client_AddressableDevices_Args_STRUCT_SIZE, nullptr, client, nullptr, 0};
            if (pjrt_ok(api, fn(&da)) && da.addressable_devices && da.num_addressable_devices > 0) {
                devices.assign(da.addressable_devices, da.addressable_devices + da.num_addressable_devices);
            }
        }
        return true;
    }

    ~PjrtRuntime() {
        /* Avoid calling PJRT_Client_Destroy during __cxa_finalize when a dlopen'd
         * PJRT plugin (e.g., libneuronpjrt.so / libtpu.so) may already be unloading
         * its internal Abseil/XLA static singletons. */
    }

    bool has_hbm_io() const noexcept {
        return api && client &&
               api->PJRT_Client_BufferFromHostBuffer &&
               api->PJRT_Buffer_ToHostBuffer &&
               api->PJRT_Buffer_Destroy;
    }
} g_pjrt;

struct PjrtPhys {
    PJRT_Buffer *buffer{nullptr};
    PJRT_Device *device{nullptr};
    size_t size_bytes{0};
    std::vector<uint8_t> partial_stage{};
    bool dirty_stage{false};
};

struct VaSlot {
    uint64_t base_va{0};
    size_t size_bytes{0};
    PjrtPhys *mapped{nullptr};
};

struct PjrtDev {
    uint32_t idx{0};
    PJRT_Device *device{nullptr};
    std::mutex mu;
    uint64_t next_va{0x504A525400000000ULL};
    std::map<uint64_t, VaSlot> slots;
};

struct PjrtTier {
    uint32_t units{1};
};

struct PjrtEvt {
    uint64_t timestamp_ns{0};
    int done{0};
};

nodus_status_t upload_buffer(PjrtPhys *pm, const void *host_data, size_t size_bytes) {
    const auto *api = g_pjrt.api;
    if (!g_pjrt.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;

    const int64_t dim = static_cast<int64_t>(size_bytes);
    PJRT_Client_BufferFromHostBuffer_Args a{};
    a.struct_size = PJRT_Client_BufferFromHostBuffer_Args_STRUCT_SIZE;
    a.client = g_pjrt.client;
    a.data = host_data;
    a.type = PJRT_Buffer_Type_U8;
    a.dims = &dim;
    a.num_dims = 1;
    a.host_buffer_semantics = PJRT_HostBufferSemantics_kImmutableOnlyDuringCall;
    a.device = pm->device;

    if (!pjrt_ok(api, api->PJRT_Client_BufferFromHostBuffer(&a)) || !a.buffer) {
        return NODUS_ERR_IO;
    }
    if (!pjrt_await_event(api, a.done_with_host_buffer)) {
        PJRT_Buffer_Destroy_Args d{PJRT_Buffer_Destroy_Args_STRUCT_SIZE, nullptr, a.buffer};
        (void)pjrt_ok(api, api->PJRT_Buffer_Destroy(&d));
        return NODUS_ERR_IO;
    }

    if (pm->buffer) {
        if (api->PJRT_Buffer_Delete) {
            PJRT_Buffer_Delete_Args del{PJRT_Buffer_Delete_Args_STRUCT_SIZE, nullptr, pm->buffer};
            (void)pjrt_ok(api, api->PJRT_Buffer_Delete(&del));
        }
        PJRT_Buffer_Destroy_Args dst{PJRT_Buffer_Destroy_Args_STRUCT_SIZE, nullptr, pm->buffer};
        (void)pjrt_ok(api, api->PJRT_Buffer_Destroy(&dst));
    }
    pm->buffer = a.buffer;
    return NODUS_OK;
}

nodus_status_t download_buffer(const PjrtPhys *pm, void *host_dst, size_t size_bytes) {
    const auto *api = g_pjrt.api;
    if (!pm || !pm->buffer || !g_pjrt.has_hbm_io()) return NODUS_ERR_INVALID;
    PJRT_Buffer_ToHostBuffer_Args a{};
    a.struct_size = PJRT_Buffer_ToHostBuffer_Args_STRUCT_SIZE;
    a.src = pm->buffer;
    a.dst = host_dst;
    a.dst_size = size_bytes;
    if (!pjrt_ok(api, api->PJRT_Buffer_ToHostBuffer(&a))) {
        return NODUS_ERR_IO;
    }
    if (!pjrt_await_event(api, a.event)) {
        return NODUS_ERR_IO;
    }
    return NODUS_OK;
}

nodus_status_t flush_dirty_stage(PjrtPhys *pm) {
    if (!pm || !pm->dirty_stage) return NODUS_OK;
    const nodus_status_t rc = upload_buffer(pm, pm->partial_stage.data(), pm->size_bytes);
    if (rc == NODUS_OK) {
        pm->dirty_stage = false;
        std::vector<uint8_t>().swap(pm->partial_stage);
    }
    return rc;
}

bool resolve_va_locked(PjrtDev *d, uint64_t va, size_t len, PjrtPhys **out_phys, size_t *out_off) {
    auto it = d->slots.upper_bound(va);
    if (it == d->slots.begin()) return false;
    --it;
    const VaSlot &s = it->second;
    if (!s.mapped || va < s.base_va) return false;
    const size_t off = static_cast<size_t>(va - s.base_va);
    if (off > s.size_bytes || len > s.size_bytes - off) return false;
    *out_phys = s.mapped;
    *out_off = off;
    return true;
}

nodus_status_t pjrt_count(uint32_t *out) {
    if (!out) return NODUS_ERR_INVALID;
    if (!g_pjrt.load()) return NODUS_ERR_NOT_FOUND;
    *out = g_pjrt.devices.empty() ? 1U : static_cast<uint32_t>(g_pjrt.devices.size());
    return NODUS_OK;
}

nodus_status_t pjrt_open(uint32_t idx, nodus_hal_device_t *out_dev, nodus_device_info_t *out_info) {
    if (!out_dev || !out_info) return NODUS_ERR_INVALID;
    if (!g_pjrt.load()) return NODUS_ERR_NOT_FOUND;
    const uint32_t n = g_pjrt.devices.empty() ? 1U : static_cast<uint32_t>(g_pjrt.devices.size());
    if (idx >= n) return NODUS_ERR_NOT_FOUND;

    auto *d = new (std::nothrow) PjrtDev{};
    if (!d) return NODUS_ERR_NOMEM;
    d->idx = idx;
    d->device = g_pjrt.devices.empty() ? nullptr : g_pjrt.devices[idx];

    nodus_device_info_t di{};
    di.device_index = idx;
    di.backend_kind = NODUS_BACKEND_PJRT;
    std::snprintf(di.backend_name, sizeof(di.backend_name), "pjrt");
    std::snprintf(di.device_name, sizeof(di.device_name), "OpenXLA-PJRT-%s-%u",
                  g_pjrt.platform_name, idx);
    std::snprintf(di.arch_id, sizeof(di.arch_id), "pjrt-v0");
    uint64_t caps = NODUS_CAP_STATIC_GRAPH | NODUS_CAP_P2P_DIRECT |
                    NODUS_CAP_ASYNC_DMA | NODUS_CAP_HOST_PINNED_ARENA;
    if (g_pjrt.has_hbm_io()) {
        caps |= NODUS_CAP_VIRTUAL_MEMORY | NODUS_CAP_HW_SCRUB;
    }
    di.capabilities = caps;
    di.compute_units = 1U;
    di.compute_granularity = 1U;
    di.total_mem_bytes = 16ULL << 30;
    di.free_mem_bytes = 16ULL << 30;
    di.vmm_granularity_bytes = 2ULL << 20;
    di.dma_engines = 1U;
    di.peer_count = (n > 1) ? (n - 1U) : 0U;

    *out_dev = reinterpret_cast<nodus_hal_device_t>(d);
    *out_info = di;
    return NODUS_OK;
}

void pjrt_close(nodus_hal_device_t dev) {
    delete reinterpret_cast<PjrtDev *>(dev);
}

nodus_status_t pjrt_tier_create(nodus_hal_device_t dev, nodus_tier_role_t, uint32_t req,
                                nodus_hal_tier_t *out, uint32_t *g, void **ns) {
    if (!dev || !out) return NODUS_ERR_INVALID;
    auto *t = new (std::nothrow) PjrtTier{req ? req : 1U};
    if (!t) return NODUS_ERR_NOMEM;
    *out = reinterpret_cast<nodus_hal_tier_t>(t);
    if (g) *g = t->units;
    if (ns) *ns = t;
    return NODUS_OK;
}

void pjrt_tier_destroy(nodus_hal_device_t, nodus_hal_tier_t t) {
    delete reinterpret_cast<PjrtTier *>(t);
}

nodus_status_t pjrt_tier_sync(nodus_hal_device_t dev, nodus_hal_tier_t t) {
    if (!dev || !t) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    for (auto &kv : d->slots) {
        if (kv.second.mapped && kv.second.mapped->dirty_stage) {
            const nodus_status_t rc = flush_dirty_stage(kv.second.mapped);
            if (rc != NODUS_OK) return rc;
        }
    }
    return NODUS_OK;
}

nodus_status_t pjrt_evt_create(nodus_hal_device_t, nodus_hal_event_t *o) {
    if (!o) return NODUS_ERR_INVALID;
    auto *e = new (std::nothrow) PjrtEvt{0ULL, 0};
    if (!e) return NODUS_ERR_NOMEM;
    *o = reinterpret_cast<nodus_hal_event_t>(e);
    return NODUS_OK;
}

void pjrt_evt_destroy(nodus_hal_device_t, nodus_hal_event_t e) {
    delete reinterpret_cast<PjrtEvt *>(e);
}

nodus_status_t pjrt_evt_record(nodus_hal_device_t dev, nodus_hal_tier_t t, nodus_hal_event_t e) {
    if (!t || !e) return NODUS_ERR_INVALID;
    const nodus_status_t rc = pjrt_tier_sync(dev, t);
    if (rc != NODUS_OK) return rc;
    auto *ev = reinterpret_cast<PjrtEvt *>(e);
    ev->timestamp_ns = nodus::hal_util::monotonic_ns();
    ev->done = 1;
    return NODUS_OK;
}

nodus_status_t pjrt_evt_query(nodus_hal_device_t, nodus_hal_event_t e, int *d) {
    if (!e || !d) return NODUS_ERR_INVALID;
    *d = reinterpret_cast<PjrtEvt *>(e)->done;
    return NODUS_OK;
}

nodus_status_t pjrt_evt_wait(nodus_hal_device_t, nodus_hal_event_t e) {
    return e ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t pjrt_tier_wait(nodus_hal_device_t, nodus_hal_tier_t t, nodus_hal_event_t e) {
    return (t && e) ? NODUS_OK : NODUS_ERR_INVALID;
}

nodus_status_t pjrt_evt_elapsed(nodus_hal_device_t, nodus_hal_event_t a, nodus_hal_event_t b, int64_t *ns) {
    if (!a || !b || !ns) return NODUS_ERR_INVALID;
    const uint64_t ta = reinterpret_cast<PjrtEvt *>(a)->timestamp_ns;
    const uint64_t tb = reinterpret_cast<PjrtEvt *>(b)->timestamp_ns;
    *ns = (tb >= ta) ? static_cast<int64_t>(tb - ta) : 0LL;
    return NODUS_OK;
}

nodus_status_t pjrt_va_reserve(nodus_hal_device_t dev, size_t size_bytes, uint64_t *out_va) {
    if (!dev || size_bytes == 0 || !out_va) return NODUS_ERR_INVALID;
    if (!g_pjrt.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    const size_t align = 2ULL << 20;
    const size_t span = ((size_bytes + align - 1ULL) / align) * align;
    const uint64_t va = d->next_va;
    d->next_va += span + align;
    d->slots[va] = VaSlot{va, size_bytes, nullptr};
    *out_va = va;
    return NODUS_OK;
}

void pjrt_va_release(nodus_hal_device_t dev, uint64_t va, size_t) {
    if (!dev || !va) return;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    d->slots.erase(va);
}

nodus_status_t pjrt_phys_alloc(nodus_hal_device_t dev, size_t size_bytes, nodus_hal_phys_mem_t *out_mem) {
    if (!dev || size_bytes == 0 || !out_mem) return NODUS_ERR_INVALID;
    if (!g_pjrt.has_hbm_io()) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    auto *pm = new (std::nothrow) PjrtPhys{};
    if (!pm) return NODUS_ERR_NOMEM;
    pm->device = d->device;
    pm->size_bytes = size_bytes;
    std::vector<uint8_t> zeros(size_bytes, 0U);
    const nodus_status_t rc = upload_buffer(pm, zeros.data(), size_bytes);
    if (rc != NODUS_OK) {
        delete pm;
        return rc;
    }
    *out_mem = reinterpret_cast<nodus_hal_phys_mem_t>(pm);
    return NODUS_OK;
}

void pjrt_phys_free(nodus_hal_device_t, nodus_hal_phys_mem_t mem) {
    if (!mem) return;
    auto *pm = reinterpret_cast<PjrtPhys *>(mem);
    if (pm->buffer && g_pjrt.api) {
        if (g_pjrt.api->PJRT_Buffer_Delete) {
            PJRT_Buffer_Delete_Args del{PJRT_Buffer_Delete_Args_STRUCT_SIZE, nullptr, pm->buffer};
            (void)pjrt_ok(g_pjrt.api, g_pjrt.api->PJRT_Buffer_Delete(&del));
        }
        if (g_pjrt.api->PJRT_Buffer_Destroy) {
            PJRT_Buffer_Destroy_Args dst{PJRT_Buffer_Destroy_Args_STRUCT_SIZE, nullptr, pm->buffer};
            (void)pjrt_ok(g_pjrt.api, g_pjrt.api->PJRT_Buffer_Destroy(&dst));
        }
    }
    delete pm;
}

nodus_status_t pjrt_va_map(nodus_hal_device_t dev, uint64_t va, size_t size_bytes, nodus_hal_phys_mem_t mem) {
    if (!dev || !va || !mem) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    auto *pm = reinterpret_cast<PjrtPhys *>(mem);
    std::lock_guard<std::mutex> lk(d->mu);
    auto it = d->slots.find(va);
    if (it == d->slots.end() || size_bytes > it->second.size_bytes || size_bytes > pm->size_bytes) {
        return NODUS_ERR_INVALID;
    }
    it->second.mapped = pm;
    return NODUS_OK;
}

nodus_status_t pjrt_va_unmap(nodus_hal_device_t dev, uint64_t va, size_t) {
    if (!dev || !va) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    auto it = d->slots.find(va);
    if (it == d->slots.end()) return NODUS_ERR_NOT_FOUND;
    it->second.mapped = nullptr;
    return NODUS_OK;
}

nodus_status_t pjrt_host_pin(nodus_hal_device_t, size_t sz, void **out) {
    if (!out || sz == 0) return NODUS_ERR_INVALID;
    void *p = mmap(nullptr, sz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return NODUS_ERR_NOMEM;
    (void)mlock(p, sz);
    *out = p;
    return NODUS_OK;
}

void pjrt_host_unpin(nodus_hal_device_t, void *p, size_t sz) {
    if (!p || sz == 0) return;
    (void)munlock(p, sz);
    (void)munmap(p, sz);
}

nodus_status_t pjrt_dma(nodus_hal_device_t dev, nodus_hal_tier_t tier, nodus_dma_dir_t dir,
                        uint64_t dst, uint64_t src, size_t sz) {
    if (!dev || !tier || sz == 0) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);

    if (dir == NODUS_DMA_H2D) {
        PjrtPhys *pm = nullptr; size_t off = 0;
        if (!resolve_va_locked(d, dst, sz, &pm, &off)) return NODUS_ERR_INVALID;
        if (off == 0 && sz == pm->size_bytes) {
            pm->dirty_stage = false;
            std::vector<uint8_t>().swap(pm->partial_stage);
            return upload_buffer(pm, reinterpret_cast<const void *>(src), sz);
        }
        if (!pm->dirty_stage) {
            pm->partial_stage.resize(pm->size_bytes);
            const nodus_status_t rc = download_buffer(pm, pm->partial_stage.data(), pm->size_bytes);
            if (rc != NODUS_OK) return rc;
            pm->dirty_stage = true;
        }
        std::memcpy(pm->partial_stage.data() + off, reinterpret_cast<const void *>(src), sz);
        if (off + sz == pm->size_bytes) {
            return flush_dirty_stage(pm);
        }
        return NODUS_OK;
    }
    if (dir == NODUS_DMA_D2H) {
        PjrtPhys *pm = nullptr; size_t off = 0;
        if (!resolve_va_locked(d, src, sz, &pm, &off)) return NODUS_ERR_INVALID;
        const nodus_status_t frc = flush_dirty_stage(pm);
        if (frc != NODUS_OK) return frc;
        if (off == 0 && sz == pm->size_bytes) {
            return download_buffer(pm, reinterpret_cast<void *>(dst), sz);
        }
        std::vector<uint8_t> full(pm->size_bytes);
        const nodus_status_t rc = download_buffer(pm, full.data(), pm->size_bytes);
        if (rc != NODUS_OK) return rc;
        std::memcpy(reinterpret_cast<void *>(dst), full.data() + off, sz);
        return NODUS_OK;
    }
    PjrtPhys *spm = nullptr, *dpm = nullptr;
    size_t soff = 0, doff = 0;
    if (!resolve_va_locked(d, src, sz, &spm, &soff) ||
        !resolve_va_locked(d, dst, sz, &dpm, &doff)) {
        return NODUS_ERR_INVALID;
    }
    if (flush_dirty_stage(spm) != NODUS_OK) return NODUS_ERR_IO;
    std::vector<uint8_t> sbuf(spm->size_bytes);
    if (download_buffer(spm, sbuf.data(), spm->size_bytes) != NODUS_OK) return NODUS_ERR_IO;
    if (doff == 0 && sz == dpm->size_bytes) {
        return upload_buffer(dpm, sbuf.data() + soff, sz);
    }
    std::vector<uint8_t> dbuf(dpm->size_bytes);
    if (download_buffer(dpm, dbuf.data(), dpm->size_bytes) != NODUS_OK) return NODUS_ERR_IO;
    std::memcpy(dbuf.data() + doff, sbuf.data() + soff, sz);
    return upload_buffer(dpm, dbuf.data(), dpm->size_bytes);
}

nodus_status_t pjrt_scrub_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                               uint64_t dev_va, size_t size_bytes) {
    if (!dev || !tier || !dev_va || size_bytes == 0) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    PjrtPhys *pm = nullptr; size_t off = 0;
    if (!resolve_va_locked(d, dev_va, size_bytes, &pm, &off)) return NODUS_ERR_INVALID;
    if (off != 0 || size_bytes != pm->size_bytes) return NODUS_ERR_INVALID;
    pm->dirty_stage = false;
    std::vector<uint8_t>().swap(pm->partial_stage);
    std::vector<uint8_t> zeros(size_bytes, 0U);
    return upload_buffer(pm, zeros.data(), size_bytes);
}

nodus_status_t pjrt_verify_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                uint64_t dev_va, size_t size_bytes, uint64_t *out_nonzero) {
    if (!dev || !tier || !out_nonzero) return NODUS_ERR_INVALID;
    if (size_bytes == 0) { *out_nonzero = 0ULL; return NODUS_OK; }
    if (!dev_va) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    PjrtPhys *pm = nullptr; size_t off = 0;
    if (!resolve_va_locked(d, dev_va, size_bytes, &pm, &off)) return NODUS_ERR_INVALID;
    if (flush_dirty_stage(pm) != NODUS_OK) return NODUS_ERR_IO;
    std::vector<uint8_t> buf(pm->size_bytes);
    const nodus_status_t rc = download_buffer(pm, buf.data(), pm->size_bytes);
    if (rc != NODUS_OK) return rc;
    *out_nonzero = nodus::hal_util::count_nonzero_bytes(buf.data() + off, size_bytes);
    return NODUS_OK;
}

nodus_status_t pjrt_crc32c_chunks(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                  uint64_t dev_va, size_t size_bytes,
                                  uint32_t num_chunks, uint32_t *out_crcs) {
    if (!dev || !tier || !dev_va || size_bytes == 0 || num_chunks == 0 || !out_crcs) {
        return NODUS_ERR_INVALID;
    }
    auto *d = reinterpret_cast<PjrtDev *>(dev);
    std::lock_guard<std::mutex> lk(d->mu);
    PjrtPhys *pm = nullptr; size_t off = 0;
    if (!resolve_va_locked(d, dev_va, size_bytes, &pm, &off)) return NODUS_ERR_INVALID;
    if (flush_dirty_stage(pm) != NODUS_OK) return NODUS_ERR_IO;
    std::vector<uint8_t> buf(pm->size_bytes);
    const nodus_status_t rc = download_buffer(pm, buf.data(), pm->size_bytes);
    if (rc != NODUS_OK) return rc;
    nodus::hal_util::crc32c_chunks_parallel(buf.data() + off, size_bytes, num_chunks, out_crcs);
    return NODUS_OK;
}

const nodus_hal_vtable_t g_pjrt_vtable = {
    NODUS_HAL_ABI_VERSION, NODUS_BACKEND_PJRT, "pjrt",
    pjrt_count, pjrt_open, pjrt_close, nullptr,
    pjrt_tier_create, pjrt_tier_destroy, pjrt_tier_sync,
    pjrt_evt_create, pjrt_evt_destroy, pjrt_evt_record, pjrt_evt_query,
    pjrt_evt_wait, pjrt_tier_wait, pjrt_evt_elapsed,
    pjrt_va_reserve, pjrt_va_release, pjrt_phys_alloc, pjrt_phys_free,
    pjrt_va_map, pjrt_va_unmap,
    pjrt_host_pin, pjrt_host_unpin, pjrt_dma,
    pjrt_scrub_zero, pjrt_verify_zero, pjrt_crc32c_chunks,
    nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
    nullptr
};

}  // namespace

extern "C" {
const nodus_hal_vtable_t* nodus_hal_pjrt_vtable(void) { return &g_pjrt_vtable; }
#ifndef NODUS_BUILTIN_HAL
NODUS_API const nodus_bind_vtable_t* nodus_bind_hal_vtable_v1(void) { return &g_pjrt_vtable; }
#else
__attribute__((constructor)) static void register_nodus_hal_pjrt_vtable_builtin(void) {
    (void)nodus_hal_register(&g_pjrt_vtable);
}
#endif
}
