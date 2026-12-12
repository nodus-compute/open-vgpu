/* SPDX-License-Identifier: Apache-2.0
 * Production AMD Instinct ROCm/HIP + RCCL HAL Plugin for Nodus Continuum (ABI v1).
 *
 * ZERO vendor headers required for zero-header dlopen compilation; dynamically binds:
 *   - libamdhip64.so (or NODUS_ROCM_LIB):
 *       * Device discovery & HBM telemetry (hipDeviceGetName, hipMemGetInfo,
 *         hipDeviceGetAttribute with verified ROCm 6 enum indices:
 *         hipDeviceAttributeMultiprocessorCount=63, AsyncEngineCount=2, VMM=89)
 *       * Spatial CU-mask slicing (hipExtStreamCreateWithCUMask — disjoint upper CUs
 *         for secondary decode tiers!) + hardware stream priorities
 *       * Full HIP Virtual Memory Management (hipMemAddressReserve / hipMemCreate /
 *         hipMemMap / hipMemSetAccess / hipMemUnmap / hipMemRelease / hipMemAddressFree /
 *         hipMemGetAllocationGranularity)
 *       * Pre-pinned host arena (hipHostMalloc / hipHostFree) + async DMA (hipMemcpyAsync)
 *       * xGMI direct P2P copies (hipDeviceCanAccessPeer / hipDeviceEnablePeerAccess /
 *         hipMemcpyPeerAsync)
 *       * Device zero-scrub + independent readback verification + Castagnoli CRC32C
 *         (upgraded automatically to native hipcc uint4 GPU kernels when ENABLE_ROCM=1)
 *   - librccl.so (or NODUS_RCCL_LIB):
 *       * Non-blocking RCCL collectives (ncclGetUniqueId, ncclCommInitRank,
 *         ncclAllReduce, ncclCommAbort, ncclCommDestroy)
 *
 * Exports nodus_bind_hal_vtable_v1() for direct loading via nodus_ext_load().
 */
#include "../include/nodus_bind.h"
#include "hal_crc32c.hpp"

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <mutex>
#include <new>
#include <vector>

#if defined(NODUS_HAVE_ROCM_KERNELS)
extern "C" {
int nodus_rocm_kernel_scrub_zero(void *dev_ptr, size_t size_bytes, void *hip_stream);
int nodus_rocm_kernel_verify_zero(const void *dev_ptr, size_t size_bytes,
                                  void *hip_stream, uint64_t *out_nonzero);
int nodus_rocm_kernel_crc32c_chunks(const void *dev_ptr, size_t size_bytes,
                                    uint32_t num_chunks, uint32_t *out_crcs,
                                    void *hip_stream);
}
#endif

namespace {

/* Verified upstream ROCm 6 hip/hip_runtime_api.h & hip/driver_types.h ABI constants */
using hipError_t = int;
using hipDevice_t = int;
using hipStream_t = void*;
using hipEvent_t = void*;
using hipMemGenericAllocationHandle_t = void*;

constexpr int kHipAttrAsyncEngineCount = 2;
constexpr int kHipAttrMultiprocessorCount = 63;
constexpr int kHipAttrVmmSupported = 89;

constexpr unsigned int kHipStreamNonBlocking = 1U;

constexpr int kHipMemcpyH2D = 1;
constexpr int kHipMemcpyD2H = 2;
constexpr int kHipMemcpyD2D = 3;

constexpr int kHipMemAllocationTypePinned = 1;
constexpr int kHipMemHandleTypeNone = 0;
constexpr int kHipMemLocationTypeDevice = 1;
constexpr int kHipMemAccessFlagsProtReadWrite = 3;
constexpr int kHipMemAllocGranularityMinimum = 0;

struct HipMemLocation {
    int type;
    int id;
};

struct HipMemAllocationProp {
    int type;
    int requestedHandleTypes;
    HipMemLocation location;
    void *win32HandleMetaData;
    struct {
        unsigned char compressionType;
        unsigned char gpuDirectRDMACapable;
        unsigned short usage;
    } allocFlags;
};

struct HipMemAccessDesc {
    HipMemLocation location;
    int flags;
};

/* Verified NCCL/RCCL 2.x ABI constants */
using ncclResult_t = int;
using ncclComm_t = void*;
struct NcclUniqueId {
    char internal[128];
};
constexpr int kNcclUint8 = 1;
constexpr int kNcclFloat16 = 6;
constexpr int kNcclFloat32 = 7;
constexpr int kNcclBfloat16 = 9;
constexpr int kNcclSum = 0;
constexpr int kNcclAvg = 4;

struct HipSymbols {
    std::mutex mu;
    bool probed{false};
    void *lib{nullptr};

    hipError_t (*get_device_count)(int*){nullptr};
    hipError_t (*set_device)(int){nullptr};
    hipError_t (*device_get_name)(char*, int, hipDevice_t){nullptr};
    hipError_t (*get_device_attr)(int*, int, int){nullptr};
    hipError_t (*mem_get_info)(size_t*, size_t*){nullptr};
    hipError_t (*get_stream_prio_range)(int*, int*){nullptr};
    hipError_t (*can_access_peer)(int*, int, int){nullptr};
    hipError_t (*enable_peer_access)(int, unsigned int){nullptr};

    hipError_t (*stream_create_prio)(hipStream_t*, unsigned int, int){nullptr};
    hipError_t (*ext_stream_create_cumask)(hipStream_t*, uint32_t, const uint32_t*){nullptr};
    hipError_t (*stream_destroy)(hipStream_t){nullptr};
    hipError_t (*stream_sync)(hipStream_t){nullptr};

    hipError_t (*event_create)(hipEvent_t*){nullptr};
    hipError_t (*event_destroy)(hipEvent_t){nullptr};
    hipError_t (*event_record)(hipEvent_t, hipStream_t){nullptr};
    hipError_t (*event_query)(hipEvent_t){nullptr};
    hipError_t (*event_sync)(hipEvent_t){nullptr};
    hipError_t (*stream_wait_event)(hipStream_t, hipEvent_t, unsigned int){nullptr};
    hipError_t (*event_elapsed)(float*, hipEvent_t, hipEvent_t){nullptr};

    hipError_t (*mem_addr_reserve)(void**, size_t, size_t, void*, unsigned long long){nullptr};
    hipError_t (*mem_addr_free)(void*, size_t){nullptr};
    hipError_t (*mem_create)(hipMemGenericAllocationHandle_t*, size_t, const HipMemAllocationProp*, unsigned long long){nullptr};
    hipError_t (*mem_release)(hipMemGenericAllocationHandle_t){nullptr};
    hipError_t (*mem_map)(void*, size_t, size_t, hipMemGenericAllocationHandle_t, unsigned long long){nullptr};
    hipError_t (*mem_unmap)(void*, size_t){nullptr};
    hipError_t (*mem_set_access)(void*, size_t, const HipMemAccessDesc*, size_t){nullptr};
    hipError_t (*mem_get_granularity)(size_t*, const HipMemAllocationProp*, int){nullptr};

    hipError_t (*host_malloc)(void**, size_t, unsigned int){nullptr};
    hipError_t (*host_free)(void*){nullptr};
    hipError_t (*memcpy_async)(void*, const void*, size_t, int, hipStream_t){nullptr};
    hipError_t (*memcpy_peer_async)(void*, int, const void*, int, size_t, hipStream_t){nullptr};
    hipError_t (*memset_async)(void*, int, size_t, hipStream_t){nullptr};

    bool has_vmm() const noexcept {
        return mem_addr_reserve && mem_addr_free && mem_create && mem_release &&
               mem_map && mem_unmap && mem_set_access;
    }

    bool load() {
        std::lock_guard<std::mutex> lk(mu);
        if (probed) return lib != nullptr;
        probed = true;
        const char *env = std::getenv("NODUS_ROCM_LIB");
        if (env && *env) {
            lib = dlopen(env, RTLD_NOW | RTLD_LOCAL);
        } else {
            lib = dlopen("libamdhip64.so", RTLD_NOW | RTLD_LOCAL);
            if (!lib) lib = dlopen("libamdhip64.so.6", RTLD_NOW | RTLD_LOCAL);
        }
        if (!lib) return false;

        auto sym = [&](auto &fn, const char *name) {
            fn = reinterpret_cast<std::remove_reference_t<decltype(fn)>>(dlsym(lib, name));
        };
        sym(get_device_count,         "hipGetDeviceCount");
        sym(set_device,               "hipSetDevice");
        sym(device_get_name,          "hipDeviceGetName");
        sym(get_device_attr,          "hipDeviceGetAttribute");
        sym(mem_get_info,             "hipMemGetInfo");
        sym(get_stream_prio_range,    "hipDeviceGetStreamPriorityRange");
        sym(can_access_peer,          "hipDeviceCanAccessPeer");
        sym(enable_peer_access,       "hipDeviceEnablePeerAccess");

        sym(stream_create_prio,       "hipStreamCreateWithPriority");
        sym(ext_stream_create_cumask, "hipExtStreamCreateWithCUMask");
        sym(stream_destroy,           "hipStreamDestroy");
        sym(stream_sync,              "hipStreamSynchronize");

        sym(event_create,             "hipEventCreate");
        sym(event_destroy,            "hipEventDestroy");
        sym(event_record,             "hipEventRecord");
        sym(event_query,              "hipEventQuery");
        sym(event_sync,               "hipEventSynchronize");
        sym(stream_wait_event,        "hipStreamWaitEvent");
        sym(event_elapsed,            "hipEventElapsedTime");

        sym(mem_addr_reserve,         "hipMemAddressReserve");
        sym(mem_addr_free,            "hipMemAddressFree");
        sym(mem_create,               "hipMemCreate");
        sym(mem_release,              "hipMemRelease");
        sym(mem_map,                  "hipMemMap");
        sym(mem_unmap,                "hipMemUnmap");
        sym(mem_set_access,           "hipMemSetAccess");
        sym(mem_get_granularity,      "hipMemGetAllocationGranularity");

        sym(host_malloc,              "hipHostMalloc");
        sym(host_free,                "hipHostFree");
        sym(memcpy_async,             "hipMemcpyAsync");
        sym(memcpy_peer_async,        "hipMemcpyPeerAsync");
        sym(memset_async,             "hipMemsetAsync");

        if (!get_device_count || !set_device) {
            dlclose(lib);
            lib = nullptr;
            return false;
        }
        return true;
    }
} g_hip;

struct RcclSymbols {
    std::mutex mu;
    bool probed{false};
    void *lib{nullptr};

    ncclResult_t (*get_unique_id)(NcclUniqueId*){nullptr};
    ncclResult_t (*comm_init_rank)(ncclComm_t*, int, NcclUniqueId, int){nullptr};
    ncclResult_t (*all_reduce)(const void*, void*, size_t, int, int, ncclComm_t, hipStream_t){nullptr};
    ncclResult_t (*comm_abort)(ncclComm_t){nullptr};
    ncclResult_t (*comm_destroy)(ncclComm_t){nullptr};

    bool load() {
        std::lock_guard<std::mutex> lk(mu);
        if (probed) return lib != nullptr;
        probed = true;
        const char *env = std::getenv("NODUS_RCCL_LIB");
        if (env && *env) {
            lib = dlopen(env, RTLD_NOW | RTLD_LOCAL);
        } else {
            lib = dlopen("librccl.so", RTLD_NOW | RTLD_LOCAL);
            if (!lib) lib = dlopen("librccl.so.1", RTLD_NOW | RTLD_LOCAL);
        }
        if (!lib) return false;
        auto sym = [&](auto &fn, const char *name) {
            fn = reinterpret_cast<std::remove_reference_t<decltype(fn)>>(dlsym(lib, name));
        };
        sym(get_unique_id,  "ncclGetUniqueId");
        sym(comm_init_rank, "ncclCommInitRank");
        sym(all_reduce,     "ncclAllReduce");
        sym(comm_abort,     "ncclCommAbort");
        sym(comm_destroy,   "ncclCommDestroy");
        if (!get_unique_id || !comm_init_rank || !all_reduce || !comm_destroy) {
            dlclose(lib);
            lib = nullptr;
            return false;
        }
        return true;
    }
} g_rccl;

struct RocmDev {
    uint32_t index{0};
    uint32_t cus{0};
    int prio_low{0};
    int prio_high{-1};
    size_t vmm_gran{2ULL << 20};
    bool vmm_supported{false};
};

struct RocmTier {
    hipStream_t stream{nullptr};
    uint32_t units{0};
    bool used_cu_mask{false};
};

struct RocmEvt {
    hipEvent_t evt{nullptr};
};

struct RocmPhys {
    hipMemGenericAllocationHandle_t handle{nullptr};
    size_t size_bytes{0};
};

struct RocmComm {
    ncclComm_t comm{nullptr};
    bool aborted{false};
};

HipMemAllocationProp make_alloc_prop(uint32_t dev_index) noexcept {
    HipMemAllocationProp prop{};
    prop.type = kHipMemAllocationTypePinned;
    prop.requestedHandleTypes = kHipMemHandleTypeNone;
    prop.location.type = kHipMemLocationTypeDevice;
    prop.location.id = static_cast<int>(dev_index);
    return prop;
}

nodus_status_t rocm_count(uint32_t *out) {
    if (!out) return NODUS_ERR_INVALID;
    if (!g_hip.load()) return NODUS_ERR_NOT_FOUND;
    int n = 0;
    if (g_hip.get_device_count(&n) != 0) return NODUS_ERR_FAULT;
    *out = n > 0 ? static_cast<uint32_t>(n) : 0U;
    return NODUS_OK;
}

nodus_status_t rocm_open(uint32_t idx, nodus_hal_device_t *out_dev, nodus_device_info_t *out_info) {
    if (!out_dev || !out_info) return NODUS_ERR_INVALID;
    if (!g_hip.load()) return NODUS_ERR_NOT_FOUND;
    int n = 0;
    if (g_hip.get_device_count(&n) != 0 || static_cast<int>(idx) >= n) return NODUS_ERR_NOT_FOUND;
    if (g_hip.set_device(static_cast<int>(idx)) != 0) return NODUS_ERR_FAULT;

    int cus = 0;
    if (g_hip.get_device_attr) {
        g_hip.get_device_attr(&cus, kHipAttrMultiprocessorCount, static_cast<int>(idx));
    }
    if (cus <= 0) cus = 64;

    int dma_engines = 2;
    if (g_hip.get_device_attr) {
        int ae = 0;
        if (g_hip.get_device_attr(&ae, kHipAttrAsyncEngineCount, static_cast<int>(idx)) == 0 && ae > 0) {
            dma_engines = ae;
        }
    }

    int vmm_flag = 1;
    if (g_hip.get_device_attr) {
        int vf = 0;
        if (g_hip.get_device_attr(&vf, kHipAttrVmmSupported, static_cast<int>(idx)) == 0) {
            vmm_flag = vf;
        }
    }
    const bool vmm_ok = g_hip.has_vmm() && (vmm_flag != 0);

    size_t vmm_gran = 2ULL << 20;
    if (vmm_ok && g_hip.mem_get_granularity) {
        const HipMemAllocationProp prop = make_alloc_prop(idx);
        size_t g = 0;
        if (g_hip.mem_get_granularity(&g, &prop, kHipMemAllocGranularityMinimum) == 0 && g > 0) {
            vmm_gran = g;
        }
    }

    size_t free_b = 0, total_b = 0;
    if (g_hip.mem_get_info) {
        g_hip.mem_get_info(&free_b, &total_b);
    }

    int prio_low = 0, prio_high = -1;
    if (g_hip.get_stream_prio_range) {
        g_hip.get_stream_prio_range(&prio_low, &prio_high);
    }

    uint32_t peers = 0;
    if (g_hip.can_access_peer && n > 1) {
        for (int p = 0; p < n; ++p) {
            if (p == static_cast<int>(idx)) continue;
            int can = 0;
            if (g_hip.can_access_peer(&can, static_cast<int>(idx), p) == 0 && can) {
                ++peers;
            }
        }
    }

    auto *d = new (std::nothrow) RocmDev{};
    if (!d) return NODUS_ERR_NOMEM;
    d->index = idx;
    d->cus = static_cast<uint32_t>(cus);
    d->prio_low = prio_low;
    d->prio_high = prio_high;
    d->vmm_gran = vmm_gran;
    d->vmm_supported = vmm_ok;

    nodus_device_info_t info{};
    info.device_index = idx;
    info.backend_kind = NODUS_BACKEND_ROCM;
    std::snprintf(info.backend_name, sizeof(info.backend_name), "rocm");
    if (!g_hip.device_get_name ||
        g_hip.device_get_name(info.device_name, static_cast<int>(sizeof(info.device_name)),
                              static_cast<hipDevice_t>(idx)) != 0 ||
        info.device_name[0] == '\0') {
        std::snprintf(info.device_name, sizeof(info.device_name), "AMD-Instinct-HIP-%u", idx);
    }
    std::snprintf(info.arch_id, sizeof(info.arch_id), "cdna");

    uint64_t caps = NODUS_CAP_STREAM_PRIORITY | NODUS_CAP_ASYNC_DMA |
                    NODUS_CAP_HW_SCRUB | NODUS_CAP_HW_EVENT_TIMING |
                    NODUS_CAP_HOST_PINNED_ARENA;
    if (g_hip.ext_stream_create_cumask) caps |= NODUS_CAP_SPATIAL_SLICE;
    if (vmm_ok)                         caps |= NODUS_CAP_VIRTUAL_MEMORY;
    if (peers > 0 || g_hip.memcpy_peer_async) caps |= NODUS_CAP_P2P_DIRECT;
    if (g_rccl.load() && g_rccl.comm_abort)   caps |= NODUS_CAP_COLLECTIVE_ABORT;

    info.capabilities = caps;
    info.compute_units = d->cus;
    info.compute_granularity = 8U;
    info.total_mem_bytes = total_b;
    info.free_mem_bytes = free_b;
    info.vmm_granularity_bytes = vmm_gran;
    info.dma_engines = static_cast<uint32_t>(dma_engines);
    info.peer_count = peers;

    *out_dev = reinterpret_cast<nodus_hal_device_t>(d);
    *out_info = info;
    return NODUS_OK;
}

void rocm_close(nodus_hal_device_t dev) {
    delete reinterpret_cast<RocmDev *>(dev);
}

nodus_status_t rocm_peer(nodus_hal_device_t src, uint32_t dst, nodus_peer_link_info_t *out) {
    if (!src || !out) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<RocmDev *>(src);
    int can = 0;
    if (g_hip.can_access_peer && dst != d->index) {
        g_hip.can_access_peer(&can, static_cast<int>(d->index), static_cast<int>(dst));
    }
    nodus_peer_link_info_t l{};
    l.src_device = d->index;
    l.dst_device = dst;
    l.p2p_direct_capable = can ? 1U : 0U;
    l.estimated_bw_gbps = can ? 400U : 32U;
    std::snprintf(l.interconnect, sizeof(l.interconnect), can ? "xgmi" : "pcie");
    *out = l;
    return NODUS_OK;
}

nodus_status_t rocm_tier_create(nodus_hal_device_t dev, nodus_tier_role_t role, uint32_t req,
                                nodus_hal_tier_t *out, uint32_t *granted, void **ns) {
    if (!dev || !out || !g_hip.stream_create_prio) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<RocmDev *>(dev);
    if (g_hip.set_device(static_cast<int>(d->index)) != 0) return NODUS_ERR_FAULT;

    const bool is_decode_tier =
        (role == NODUS_TIER_DECODE_HIGH || role == NODUS_TIER_DECODE_MED || role == NODUS_TIER_DECODE_LOW);
    const uint32_t target_units = (req > 0 && req < d->cus) ? req : d->cus;

    auto *t = new (std::nothrow) RocmTier{};
    if (!t) return NODUS_ERR_NOMEM;
    t->units = target_units;

    /* For secondary decode tiers with partial CU request, place work on disjoint UPPER CUs
     * via hipExtStreamCreateWithCUMask (mirroring Hopper Green Context upper-SM isolation). */
    if (is_decode_tier && target_units < d->cus && g_hip.ext_stream_create_cumask) {
        const uint32_t words = (d->cus + 31U) / 32U;
        std::vector<uint32_t> mask(words, 0U);
        const uint32_t start_cu = d->cus - target_units;
        for (uint32_t cu = start_cu; cu < d->cus; ++cu) {
            mask[cu / 32U] |= (1U << (cu % 32U));
        }
        if (g_hip.ext_stream_create_cumask(&t->stream, words, mask.data()) == 0) {
            t->used_cu_mask = true;
            *out = reinterpret_cast<nodus_hal_tier_t>(t);
            if (granted) *granted = t->units;
            if (ns) *ns = t->stream;
            return NODUS_OK;
        }
    }

    int prio = 0;
    if (role == NODUS_TIER_PRIMARY_HIGH) {
        prio = d->prio_high;
    } else if (is_decode_tier) {
        prio = d->prio_low;
    }
    if (g_hip.stream_create_prio(&t->stream, kHipStreamNonBlocking, prio) != 0) {
        delete t;
        return NODUS_ERR_FAULT;
    }
    t->units = d->cus;
    *out = reinterpret_cast<nodus_hal_tier_t>(t);
    if (granted) *granted = t->units;
    if (ns) *ns = t->stream;
    return NODUS_OK;
}

void rocm_tier_destroy(nodus_hal_device_t, nodus_hal_tier_t tier) {
    if (!tier) return;
    auto *t = reinterpret_cast<RocmTier *>(tier);
    if (t->stream && g_hip.stream_destroy) g_hip.stream_destroy(t->stream);
    delete t;
}

nodus_status_t rocm_tier_sync(nodus_hal_device_t, nodus_hal_tier_t tier) {
    if (!tier || !g_hip.stream_sync) return NODUS_ERR_INVALID;
    return g_hip.stream_sync(reinterpret_cast<RocmTier *>(tier)->stream) == 0 ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t rocm_evt_create(nodus_hal_device_t, nodus_hal_event_t *out) {
    if (!out || !g_hip.event_create) return NODUS_ERR_UNSUPPORTED;
    auto *e = new (std::nothrow) RocmEvt{};
    if (!e || g_hip.event_create(&e->evt) != 0) {
        delete e;
        return NODUS_ERR_FAULT;
    }
    *out = reinterpret_cast<nodus_hal_event_t>(e);
    return NODUS_OK;
}

void rocm_evt_destroy(nodus_hal_device_t, nodus_hal_event_t evt) {
    if (!evt) return;
    auto *e = reinterpret_cast<RocmEvt *>(evt);
    if (e->evt && g_hip.event_destroy) g_hip.event_destroy(e->evt);
    delete e;
}

nodus_status_t rocm_evt_record(nodus_hal_device_t, nodus_hal_tier_t tier, nodus_hal_event_t evt) {
    if (!tier || !evt || !g_hip.event_record) return NODUS_ERR_INVALID;
    return g_hip.event_record(reinterpret_cast<RocmEvt *>(evt)->evt,
                              reinterpret_cast<RocmTier *>(tier)->stream) == 0
               ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t rocm_evt_query(nodus_hal_device_t, nodus_hal_event_t evt, int *done) {
    if (!evt || !done || !g_hip.event_query) return NODUS_ERR_INVALID;
    *done = (g_hip.event_query(reinterpret_cast<RocmEvt *>(evt)->evt) == 0) ? 1 : 0;
    return NODUS_OK;
}

nodus_status_t rocm_evt_wait(nodus_hal_device_t, nodus_hal_event_t evt) {
    if (!evt || !g_hip.event_sync) return NODUS_ERR_INVALID;
    return g_hip.event_sync(reinterpret_cast<RocmEvt *>(evt)->evt) == 0 ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t rocm_tier_wait(nodus_hal_device_t, nodus_hal_tier_t tier, nodus_hal_event_t evt) {
    if (!tier || !evt || !g_hip.stream_wait_event) return NODUS_ERR_INVALID;
    return g_hip.stream_wait_event(reinterpret_cast<RocmTier *>(tier)->stream,
                                   reinterpret_cast<RocmEvt *>(evt)->evt, 0U) == 0
               ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t rocm_evt_elapsed(nodus_hal_device_t, nodus_hal_event_t a, nodus_hal_event_t b, int64_t *ns) {
    if (!a || !b || !ns || !g_hip.event_elapsed) return NODUS_ERR_INVALID;
    float ms = 0.0f;
    if (g_hip.event_elapsed(&ms, reinterpret_cast<RocmEvt *>(a)->evt,
                            reinterpret_cast<RocmEvt *>(b)->evt) != 0) {
        return NODUS_ERR_FAULT;
    }
    *ns = static_cast<int64_t>(static_cast<double>(ms) * 1.0e6);
    return NODUS_OK;
}

/* ==================== HIP Virtual Memory Management ==================== */

nodus_status_t rocm_va_reserve(nodus_hal_device_t dev, size_t size_bytes, uint64_t *out_va) {
    if (!dev || size_bytes == 0 || !out_va) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<RocmDev *>(dev);
    if (!d->vmm_supported) return NODUS_ERR_UNSUPPORTED;
    g_hip.set_device(static_cast<int>(d->index));
    void *ptr = nullptr;
    if (g_hip.mem_addr_reserve(&ptr, size_bytes, d->vmm_gran, nullptr, 0ULL) != 0 || !ptr) {
        return NODUS_ERR_NOMEM;
    }
    *out_va = reinterpret_cast<uint64_t>(ptr);
    return NODUS_OK;
}

void rocm_va_release(nodus_hal_device_t dev, uint64_t va, size_t size_bytes) {
    if (!dev || !va || !g_hip.mem_addr_free) return;
    g_hip.mem_addr_free(reinterpret_cast<void *>(va), size_bytes);
}

nodus_status_t rocm_phys_alloc(nodus_hal_device_t dev, size_t size_bytes, nodus_hal_phys_mem_t *out_mem) {
    if (!dev || size_bytes == 0 || !out_mem) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<RocmDev *>(dev);
    if (!d->vmm_supported) return NODUS_ERR_UNSUPPORTED;
    g_hip.set_device(static_cast<int>(d->index));
    const HipMemAllocationProp prop = make_alloc_prop(d->index);
    auto *pm = new (std::nothrow) RocmPhys{};
    if (!pm) return NODUS_ERR_NOMEM;
    pm->size_bytes = size_bytes;
    if (g_hip.mem_create(&pm->handle, size_bytes, &prop, 0ULL) != 0) {
        delete pm;
        return NODUS_ERR_NOMEM;
    }
    *out_mem = reinterpret_cast<nodus_hal_phys_mem_t>(pm);
    return NODUS_OK;
}

void rocm_phys_free(nodus_hal_device_t, nodus_hal_phys_mem_t mem) {
    if (!mem) return;
    auto *pm = reinterpret_cast<RocmPhys *>(mem);
    if (pm->handle && g_hip.mem_release) g_hip.mem_release(pm->handle);
    delete pm;
}

nodus_status_t rocm_va_map(nodus_hal_device_t dev, uint64_t va, size_t size_bytes, nodus_hal_phys_mem_t mem) {
    if (!dev || !va || size_bytes == 0 || !mem) return NODUS_ERR_INVALID;
    auto *d = reinterpret_cast<RocmDev *>(dev);
    if (!d->vmm_supported) return NODUS_ERR_UNSUPPORTED;
    auto *pm = reinterpret_cast<RocmPhys *>(mem);
    if (g_hip.mem_map(reinterpret_cast<void *>(va), size_bytes, 0, pm->handle, 0ULL) != 0) {
        return NODUS_ERR_FAULT;
    }
    HipMemAccessDesc desc{};
    desc.location.type = kHipMemLocationTypeDevice;
    desc.location.id = static_cast<int>(d->index);
    desc.flags = kHipMemAccessFlagsProtReadWrite;
    if (g_hip.mem_set_access(reinterpret_cast<void *>(va), size_bytes, &desc, 1) != 0) {
        g_hip.mem_unmap(reinterpret_cast<void *>(va), size_bytes);
        return NODUS_ERR_FAULT;
    }
    return NODUS_OK;
}

nodus_status_t rocm_va_unmap(nodus_hal_device_t dev, uint64_t va, size_t size_bytes) {
    if (!dev || !va || size_bytes == 0 || !g_hip.mem_unmap) return NODUS_ERR_INVALID;
    return g_hip.mem_unmap(reinterpret_cast<void *>(va), size_bytes) == 0 ? NODUS_OK : NODUS_ERR_FAULT;
}

/* ==================== Pinned Host Arena & Async DMA ==================== */

nodus_status_t rocm_host_pin(nodus_hal_device_t, size_t sz, void **out) {
    if (!out || sz == 0 || !g_hip.host_malloc) return NODUS_ERR_UNSUPPORTED;
    return g_hip.host_malloc(out, sz, 0U) == 0 ? NODUS_OK : NODUS_ERR_NOMEM;
}

void rocm_host_unpin(nodus_hal_device_t, void *p, size_t) {
    if (p && g_hip.host_free) g_hip.host_free(p);
}

nodus_status_t rocm_dma(nodus_hal_device_t dev, nodus_hal_tier_t tier, nodus_dma_dir_t dir,
                        uint64_t dst, uint64_t src, size_t sz) {
    if (!dev || !tier || !g_hip.memcpy_async) return NODUS_ERR_UNSUPPORTED;
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    const int kind = (dir == NODUS_DMA_H2D) ? kHipMemcpyH2D
                   : (dir == NODUS_DMA_D2H) ? kHipMemcpyD2H
                                            : kHipMemcpyD2D;
    return g_hip.memcpy_async(reinterpret_cast<void *>(dst), reinterpret_cast<const void *>(src),
                              sz, kind, reinterpret_cast<RocmTier *>(tier)->stream) == 0
               ? NODUS_OK : NODUS_ERR_IO;
}

/* ==================== Device Zero-Scrub, Verify & CRC32C ==================== */

nodus_status_t rocm_scrub_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                               uint64_t dev_va, size_t size_bytes) {
    if (!dev || !tier || !dev_va || size_bytes == 0) return NODUS_ERR_INVALID;
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    hipStream_t st = reinterpret_cast<RocmTier *>(tier)->stream;
#if defined(NODUS_HAVE_ROCM_KERNELS)
    if (nodus_rocm_kernel_scrub_zero(reinterpret_cast<void *>(dev_va), size_bytes, st) == 0) {
        return NODUS_OK;
    }
#endif
    if (!g_hip.memset_async) return NODUS_ERR_UNSUPPORTED;
    return g_hip.memset_async(reinterpret_cast<void *>(dev_va), 0, size_bytes, st) == 0
               ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t rocm_verify_zero(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                uint64_t dev_va, size_t size_bytes,
                                uint64_t *out_nonzero) {
    if (!dev || !tier || !out_nonzero) return NODUS_ERR_INVALID;
    if (size_bytes == 0) { *out_nonzero = 0ULL; return NODUS_OK; }
    if (!dev_va) return NODUS_ERR_INVALID;
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    hipStream_t st = reinterpret_cast<RocmTier *>(tier)->stream;
#if defined(NODUS_HAVE_ROCM_KERNELS)
    if (nodus_rocm_kernel_verify_zero(reinterpret_cast<const void *>(dev_va), size_bytes, st, out_nonzero) == 0) {
        return NODUS_OK;
    }
#endif
    if (!g_hip.memcpy_async || !g_hip.stream_sync) return NODUS_ERR_UNSUPPORTED;

    /* Independent full D2H readback verification into pinned staging buffer */
    const size_t chunk = std::min<size_t>(size_bytes, 64ULL << 20);
    void *stage = nullptr;
    bool pinned = false;
    if (g_hip.host_malloc && g_hip.host_malloc(&stage, chunk, 0U) == 0) {
        pinned = true;
    } else {
        stage = std::malloc(chunk);
    }
    if (!stage) return NODUS_ERR_NOMEM;

    uint64_t nonzero = 0ULL;
    nodus_status_t rc = NODUS_OK;
    for (size_t off = 0; off < size_bytes; off += chunk) {
        const size_t len = std::min(chunk, size_bytes - off);
        if (g_hip.memcpy_async(stage, reinterpret_cast<const void *>(dev_va + off),
                               len, kHipMemcpyD2H, st) != 0 ||
            g_hip.stream_sync(st) != 0) {
            rc = NODUS_ERR_IO;
            break;
        }
        nonzero += nodus::hal_util::count_nonzero_bytes(static_cast<const uint8_t *>(stage), len);
    }
    if (pinned) g_hip.host_free(stage);
    else std::free(stage);

    if (rc == NODUS_OK) *out_nonzero = nonzero;
    return rc;
}

nodus_status_t rocm_crc32c_chunks(nodus_hal_device_t dev, nodus_hal_tier_t tier,
                                  uint64_t dev_va, size_t size_bytes,
                                  uint32_t num_chunks, uint32_t *out_crcs) {
    if (!dev || !tier || !dev_va || size_bytes == 0 || num_chunks == 0 || !out_crcs) {
        return NODUS_ERR_INVALID;
    }
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    hipStream_t st = reinterpret_cast<RocmTier *>(tier)->stream;
#if defined(NODUS_HAVE_ROCM_KERNELS)
    if (nodus_rocm_kernel_crc32c_chunks(reinterpret_cast<const void *>(dev_va),
                                        size_bytes, num_chunks, out_crcs, st) == 0) {
        return NODUS_OK;
    }
#endif
    if (!g_hip.memcpy_async || !g_hip.stream_sync) return NODUS_ERR_UNSUPPORTED;

    void *host_buf = nullptr;
    bool pinned = false;
    if (g_hip.host_malloc && g_hip.host_malloc(&host_buf, size_bytes, 0U) == 0) {
        pinned = true;
    } else {
        host_buf = std::malloc(size_bytes);
    }
    if (!host_buf) return NODUS_ERR_NOMEM;

    nodus_status_t rc = NODUS_OK;
    if (g_hip.memcpy_async(host_buf, reinterpret_cast<const void *>(dev_va),
                           size_bytes, kHipMemcpyD2H, st) != 0 ||
        g_hip.stream_sync(st) != 0) {
        rc = NODUS_ERR_IO;
    } else {
        nodus::hal_util::crc32c_chunks_parallel(static_cast<const uint8_t *>(host_buf),
                                                size_bytes, num_chunks, out_crcs);
    }
    if (pinned) g_hip.host_free(host_buf);
    else std::free(host_buf);
    return rc;
}

/* ==================== xGMI Peer Copy & RCCL Collectives ==================== */

nodus_status_t rocm_peer_copy(nodus_hal_device_t src_dev, uint32_t dst_idx, nodus_hal_tier_t tier,
                              uint64_t dst_va, uint64_t src_va, size_t sz) {
    if (!src_dev || !tier || !g_hip.memcpy_peer_async) return NODUS_ERR_UNSUPPORTED;
    auto *d = reinterpret_cast<RocmDev *>(src_dev);
    g_hip.set_device(static_cast<int>(d->index));
    if (g_hip.enable_peer_access && dst_idx != d->index) {
        (void)g_hip.enable_peer_access(static_cast<int>(dst_idx), 0U);
    }
    return g_hip.memcpy_peer_async(reinterpret_cast<void *>(dst_va), static_cast<int>(dst_idx),
                                   reinterpret_cast<const void *>(src_va),
                                   static_cast<int>(d->index),
                                   sz, reinterpret_cast<RocmTier *>(tier)->stream) == 0
               ? NODUS_OK : NODUS_ERR_IO;
}

nodus_status_t rocm_comm_uid(uint8_t out_uid[128]) {
    if (!out_uid) return NODUS_ERR_INVALID;
    if (!g_rccl.load()) return NODUS_ERR_UNSUPPORTED;
    NcclUniqueId uid{};
    if (g_rccl.get_unique_id(&uid) != 0) return NODUS_ERR_FAULT;
    std::memcpy(out_uid, uid.internal, 128);
    return NODUS_OK;
}

nodus_status_t rocm_comm_init(nodus_hal_device_t dev, uint32_t rank, uint32_t world_size,
                              const uint8_t unique_id[128], nodus_hal_comm_t *out_comm) {
    if (!dev || !unique_id || !out_comm || world_size == 0 || rank >= world_size) {
        return NODUS_ERR_INVALID;
    }
    if (!g_rccl.load()) return NODUS_ERR_UNSUPPORTED;
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    NcclUniqueId uid{};
    std::memcpy(uid.internal, unique_id, 128);
    auto *c = new (std::nothrow) RocmComm{};
    if (!c) return NODUS_ERR_NOMEM;
    if (g_rccl.comm_init_rank(&c->comm, static_cast<int>(world_size), uid, static_cast<int>(rank)) != 0) {
        delete c;
        return NODUS_ERR_FAULT;
    }
    *out_comm = reinterpret_cast<nodus_hal_comm_t>(c);
    return NODUS_OK;
}

nodus_status_t rocm_comm_allreduce(nodus_hal_device_t dev, nodus_hal_comm_t comm,
                                   nodus_hal_tier_t tier, uint64_t send_va, uint64_t recv_va,
                                   size_t count, nodus_dtype_t dtype, nodus_reduce_op_t op) {
    if (!dev || !comm || !tier || !g_rccl.all_reduce) return NODUS_ERR_INVALID;
    auto *c = reinterpret_cast<RocmComm *>(comm);
    if (c->aborted || !c->comm) return NODUS_ERR_FAULT;
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    const int ndt = (dtype == NODUS_DTYPE_FP16) ? kNcclFloat16
                  : (dtype == NODUS_DTYPE_BF16) ? kNcclBfloat16
                  : (dtype == NODUS_DTYPE_FP32) ? kNcclFloat32
                                                : kNcclUint8;
    const int nop = (op == NODUS_REDUCE_AVG) ? kNcclAvg : kNcclSum;
    return g_rccl.all_reduce(reinterpret_cast<const void *>(send_va),
                             reinterpret_cast<void *>(recv_va),
                             count, ndt, nop, c->comm,
                             reinterpret_cast<RocmTier *>(tier)->stream) == 0
               ? NODUS_OK : NODUS_ERR_FAULT;
}

nodus_status_t rocm_comm_abort(nodus_hal_device_t dev, nodus_hal_comm_t comm) {
    if (!dev || !comm) return NODUS_ERR_INVALID;
    if (!g_rccl.comm_abort) return NODUS_ERR_UNSUPPORTED;
    auto *c = reinterpret_cast<RocmComm *>(comm);
    if (c->aborted || !c->comm) return NODUS_OK;
    g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
    const int r = g_rccl.comm_abort(c->comm);
    c->aborted = true;
    c->comm = nullptr;
    return r == 0 ? NODUS_OK : NODUS_ERR_FAULT;
}

void rocm_comm_destroy(nodus_hal_device_t dev, nodus_hal_comm_t comm) {
    if (!comm) return;
    auto *c = reinterpret_cast<RocmComm *>(comm);
    if (c->comm && !c->aborted && g_rccl.comm_destroy) {
        if (dev) g_hip.set_device(static_cast<int>(reinterpret_cast<RocmDev *>(dev)->index));
        g_rccl.comm_destroy(c->comm);
    }
    delete c;
}

const nodus_hal_vtable_t g_rocm_vtable = {
    NODUS_HAL_ABI_VERSION, NODUS_BACKEND_ROCM, "rocm",
    rocm_count, rocm_open, rocm_close, rocm_peer,
    rocm_tier_create, rocm_tier_destroy, rocm_tier_sync,
    rocm_evt_create, rocm_evt_destroy, rocm_evt_record, rocm_evt_query,
    rocm_evt_wait, rocm_tier_wait, rocm_evt_elapsed,
    rocm_va_reserve, rocm_va_release, rocm_phys_alloc, rocm_phys_free,
    rocm_va_map, rocm_va_unmap,
    rocm_host_pin, rocm_host_unpin, rocm_dma,
    rocm_scrub_zero, rocm_verify_zero, rocm_crc32c_chunks,
    rocm_peer_copy, rocm_comm_init, rocm_comm_uid,
    rocm_comm_allreduce, rocm_comm_abort, rocm_comm_destroy,
    nullptr
};

}  // namespace

extern "C" {
const nodus_hal_vtable_t* nodus_hal_rocm_vtable(void) { return &g_rocm_vtable; }
#ifndef NODUS_BUILTIN_HAL
NODUS_API const nodus_bind_vtable_t* nodus_bind_hal_vtable_v1(void) { return &g_rocm_vtable; }
#else
__attribute__((constructor)) static void register_nodus_hal_rocm_vtable_builtin(void) {
    (void)nodus_hal_register(&g_rocm_vtable);
}
#endif
}
