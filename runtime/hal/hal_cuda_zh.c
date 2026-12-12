/* SPDX-License-Identifier: Apache-2.0
 *
 * NodusBind zero-header CUDA HAL plugin for libnodus_interpose.so.
 *
 * Implements the subset of the 26-entry nodus_bind_vtable_t contract that
 * NodusLoom (same-VA VMM spill/restore) and NodusYield (compute pacing)
 * require, using ONLY the CUDA Driver API resolved via dlsym(RTLD_NEXT, ...)
 * against the host process's own already-loaded libcuda.so.1 — exactly the
 * zero-CUDA-header technique this repository already uses in
 * shim/vgpu_test.c and backends/cuda_prio_interposer.c. This file never
 * includes <cuda.h>, <cuda_runtime.h> or any vendor SDK header.
 *
 * Distinct from research/nodus_primitive/backends/hal_cuda.cu (which is a
 * standalone offline benchmarking HAL built against the real CUDA Toolkit
 * headers and NCCL for multi-GPU P2P/collectives): this plugin is purpose
 * built to run INSIDE an LD_PRELOAD'd process that may already hold its own
 * CUDA context, so it attaches via cuDevicePrimaryCtxRetain rather than
 * creating an exclusive context, and intentionally omits anything requiring
 * CUDA SDK headers.
 */
#define _GNU_SOURCE
#include "../include/nodus_bind.h"

#include <dlfcn.h>
#include <pthread.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

typedef int CUresult;
typedef int CUdevice;
typedef void *CUcontext, *CUstream, *CUevent;
typedef unsigned long long CUdeviceptr, CUmemGenericAllocationHandle;

#define CUDA_SUCCESS 0
#define CU_EVENT_DEFAULT 0
#define CU_STREAM_DEFAULT 0
#define CU_STREAM_NON_BLOCKING 1
#define CU_MEM_LOCATION_TYPE_DEVICE 1
#define CU_MEM_ALLOCATION_TYPE_PINNED 1
#define CU_MEM_ACCESS_FLAGS_PROT_READWRITE 3
#define CU_DEVICE_ATTRIBUTE_MULTIPROCESSOR_COUNT 16

typedef struct {
    int type, requestedHandleTypes, location_type, location_id;
    void *win32HandleMetaData;
    unsigned char compressionType, usage;
    unsigned char reserved[6];
} ZhAllocProp;
typedef struct { int location_type, location_id, flags; } ZhAccessDesc;

/* Resolves the REAL symbol via nodus_interpose.c's raw-dlsym wrapper, using
 * RTLD_NEXT (never RTLD_DEFAULT and never the bare dlsym() identifier): this
 * plugin is compiled into the same .so that both (a) globally overrides
 * process-wide dlsym, and (b) defines its own hooks under several of these
 * exact names (cuMemGetInfo, cuStreamCreate, cuStreamSynchronize, ...).
 * RTLD_DEFAULT would find OUR OWN hook first and self-recurse into
 * ensure_init() -> pthread_once() reentrantly (deadlock) the first time,
 * and silently mis-route through our accounting layer on every later call.
 * RTLD_NEXT explicitly skips the calling module (this library) and finds
 * the real fake/real CUDA driver's definition instead. */
extern void *nodus_interpose_raw_dlsym(void *handle, const char *symbol);
extern void *nodus_interpose_cuda_sym(const char *symbol);
extern uint32_t nodus_crc32c_host(const void *data, size_t len);
#define RESOLVE(var, name) do { if (!(var)) (var) = nodus_interpose_cuda_sym(name); } while (0)

static CUresult (*p_cuInit)(unsigned);
static CUresult (*p_cuDeviceGet)(CUdevice *, int);
static CUresult (*p_cuDeviceGetCount)(int *);
static CUresult (*p_cuDeviceGetAttribute)(int *, int, CUdevice);
static CUresult (*p_cuDevicePrimaryCtxRetain)(CUcontext *, CUdevice);
static CUresult (*p_cuDevicePrimaryCtxRelease)(CUdevice);
static CUresult (*p_cuCtxSetCurrent)(CUcontext);
static CUresult (*p_cuMemGetInfo)(size_t *, size_t *);
static CUresult (*p_cuStreamCreate)(CUstream *, unsigned);
static CUresult (*p_cuStreamCreateWithPriority)(CUstream *, unsigned, int);
static CUresult (*p_cuCtxGetStreamPriorityRange)(int *, int *);
static CUresult (*p_cuStreamDestroy)(CUstream);
static CUresult (*p_cuStreamSynchronize)(CUstream);
static CUresult (*p_cuStreamWaitEvent)(CUstream, CUevent, unsigned);
static CUresult (*p_cuEventCreate)(CUevent *, unsigned);
static CUresult (*p_cuEventDestroy)(CUevent);
static CUresult (*p_cuEventRecord)(CUevent, CUstream);
static CUresult (*p_cuEventQuery)(CUevent);
static CUresult (*p_cuEventSynchronize)(CUevent);
static CUresult (*p_cuEventElapsedTime)(float *, CUevent, CUevent);
static CUresult (*p_cuMemAddressReserve)(CUdeviceptr *, size_t, size_t, CUdeviceptr, unsigned long long);
static CUresult (*p_cuMemAddressFree)(CUdeviceptr, size_t);
static CUresult (*p_cuMemCreate)(CUmemGenericAllocationHandle *, size_t, const ZhAllocProp *, unsigned long long);
static CUresult (*p_cuMemRelease)(CUmemGenericAllocationHandle);
static CUresult (*p_cuMemMap)(CUdeviceptr, size_t, size_t, CUmemGenericAllocationHandle, unsigned long long);
static CUresult (*p_cuMemUnmap)(CUdeviceptr, size_t);
static CUresult (*p_cuMemSetAccess)(CUdeviceptr, size_t, const ZhAccessDesc *, size_t);
static CUresult (*p_cuMemHostAlloc)(void **, size_t, unsigned);
static CUresult (*p_cuMemFreeHost)(void *);
static CUresult (*p_cuMemcpyAsync)(CUdeviceptr, CUdeviceptr, size_t, CUstream);
static CUresult (*p_cuMemsetD8Async)(CUdeviceptr, unsigned char, size_t, CUstream);

static pthread_once_t g_resolve_once = PTHREAD_ONCE_INIT;

static void resolve_all_impl(void) {
    RESOLVE(p_cuInit, "cuInit");
    RESOLVE(p_cuDeviceGet, "cuDeviceGet");
    RESOLVE(p_cuDeviceGetCount, "cuDeviceGetCount");
    RESOLVE(p_cuDeviceGetAttribute, "cuDeviceGetAttribute");
    RESOLVE(p_cuDevicePrimaryCtxRetain, "cuDevicePrimaryCtxRetain");
    RESOLVE(p_cuDevicePrimaryCtxRelease, "cuDevicePrimaryCtxRelease");
    RESOLVE(p_cuCtxSetCurrent, "cuCtxSetCurrent");
    RESOLVE(p_cuMemGetInfo, "cuMemGetInfo_v2");
    RESOLVE(p_cuMemGetInfo, "cuMemGetInfo");
    RESOLVE(p_cuStreamCreate, "cuStreamCreate");
    RESOLVE(p_cuStreamCreateWithPriority, "cuStreamCreateWithPriority");
    RESOLVE(p_cuCtxGetStreamPriorityRange, "cuCtxGetStreamPriorityRange");
    RESOLVE(p_cuStreamDestroy, "cuStreamDestroy_v2");
    RESOLVE(p_cuStreamDestroy, "cuStreamDestroy");
    RESOLVE(p_cuStreamSynchronize, "cuStreamSynchronize");
    RESOLVE(p_cuStreamWaitEvent, "cuStreamWaitEvent");
    RESOLVE(p_cuEventCreate, "cuEventCreate");
    RESOLVE(p_cuEventDestroy, "cuEventDestroy_v2");
    RESOLVE(p_cuEventDestroy, "cuEventDestroy");
    RESOLVE(p_cuEventRecord, "cuEventRecord");
    RESOLVE(p_cuEventQuery, "cuEventQuery");
    RESOLVE(p_cuEventSynchronize, "cuEventSynchronize");
    RESOLVE(p_cuEventElapsedTime, "cuEventElapsedTime");
    RESOLVE(p_cuMemAddressReserve, "cuMemAddressReserve");
    RESOLVE(p_cuMemAddressFree, "cuMemAddressFree");
    RESOLVE(p_cuMemCreate, "cuMemCreate");
    RESOLVE(p_cuMemRelease, "cuMemRelease");
    RESOLVE(p_cuMemMap, "cuMemMap");
    RESOLVE(p_cuMemUnmap, "cuMemUnmap");
    RESOLVE(p_cuMemSetAccess, "cuMemSetAccess");
    RESOLVE(p_cuMemHostAlloc, "cuMemHostAlloc");
    RESOLVE(p_cuMemFreeHost, "cuMemFreeHost");
    RESOLVE(p_cuMemcpyAsync, "cuMemcpyAsync");
    RESOLVE(p_cuMemsetD8Async, "cuMemsetD8Async");
}

static void resolve_all(void) {
    pthread_once(&g_resolve_once, resolve_all_impl);
}

typedef struct { CUdevice dev; CUcontext ctx; size_t vmm_granularity; } ZhDevice;
typedef struct { CUstream stream; } ZhTier;
typedef struct { CUevent evt; } ZhEvent;
typedef struct { CUmemGenericAllocationHandle handle; size_t size; } ZhPhysMem;

static nodus_status_t zh_device_count(uint32_t *out_count) {
    resolve_all();
    int n = 0;
    if (!p_cuInit || p_cuInit(0) != CUDA_SUCCESS) return NODUS_ERR_NOT_FOUND;
    if (!p_cuDeviceGetCount || p_cuDeviceGetCount(&n) != CUDA_SUCCESS) return NODUS_ERR_NOT_FOUND;
    if (out_count) *out_count = (uint32_t)n;
    return n > 0 ? NODUS_OK : NODUS_ERR_NOT_FOUND;
}

static nodus_status_t zh_device_open(uint32_t device_index, nodus_bind_device_t *out_dev,
                                     nodus_device_info_t *out_info) {
    resolve_all();
    if (!p_cuInit || !p_cuDeviceGet || !p_cuDevicePrimaryCtxRetain || !p_cuCtxSetCurrent) {
        return NODUS_ERR_NOT_FOUND;
    }
    if (p_cuInit(0) != CUDA_SUCCESS) return NODUS_ERR_NOT_FOUND;
    CUdevice dev = 0;
    if (p_cuDeviceGet(&dev, (int)device_index) != CUDA_SUCCESS) return NODUS_ERR_NOT_FOUND;
    CUcontext ctx = NULL;
    if (p_cuDevicePrimaryCtxRetain(&ctx, dev) != CUDA_SUCCESS) return NODUS_ERR_NOT_FOUND;
    p_cuCtxSetCurrent(ctx);

    ZhDevice *d = calloc(1, sizeof *d);
    if (!d) { p_cuDevicePrimaryCtxRelease(dev); return NODUS_ERR_NOMEM; }
    d->dev = dev;
    d->ctx = ctx;
    d->vmm_granularity = 2U << 20; /* Standard 2 MiB CUDA VMM granularity on all supported GPUs. */

    if (out_info) {
        memset(out_info, 0, sizeof *out_info);
        out_info->device_index = device_index;
        out_info->backend_kind = NODUS_BACKEND_CUDA;
        snprintf(out_info->backend_name, sizeof out_info->backend_name, "cuda");
        snprintf(out_info->device_name, sizeof out_info->device_name, "cuda:%u", device_index);
    
        int mp = 0;
        if (p_cuDeviceGetAttribute) p_cuDeviceGetAttribute(&mp, CU_DEVICE_ATTRIBUTE_MULTIPROCESSOR_COUNT, dev);
    
        out_info->compute_units = mp > 0 ? (uint32_t)mp : 1U;
        out_info->compute_granularity = 1U;
        out_info->capabilities = NODUS_CAP_VIRTUAL_MEMORY | NODUS_CAP_ASYNC_DMA |
                                 NODUS_CAP_HW_SCRUB | NODUS_CAP_STREAM_PRIORITY;
    
        size_t free_b = 0, total_b = 0;
        if (p_cuMemGetInfo && p_cuMemGetInfo(&free_b, &total_b) == CUDA_SUCCESS) {
            out_info->total_mem_bytes = total_b;
            out_info->free_mem_bytes = free_b;
        }
        out_info->vmm_granularity_bytes = d->vmm_granularity;
        out_info->dma_engines = 1U;
    }
    *out_dev = (nodus_bind_device_t)d;
    return NODUS_OK;
}

static void zh_device_close(nodus_bind_device_t dev) {
    ZhDevice *d = (ZhDevice *)dev;
    if (!d) return;
    if (p_cuDevicePrimaryCtxRelease) p_cuDevicePrimaryCtxRelease(d->dev);
    free(d);
}

static nodus_status_t zh_tier_create(nodus_bind_device_t dev, nodus_tier_role_t role,
                                    uint32_t requested_units, nodus_bind_tier_t *out_tier,
                                    uint32_t *out_granted_units, void **out_native_stream) {
    (void)dev;
    resolve_all();
    if (!p_cuStreamCreate && !p_cuStreamCreateWithPriority) return NODUS_ERR_UNSUPPORTED;
    ZhTier *t = calloc(1, sizeof *t);
    if (!t) return NODUS_ERR_NOMEM;
    CUresult sr = 1;
    if (p_cuStreamCreateWithPriority && p_cuCtxGetStreamPriorityRange) {
        int least = 0, greatest = 0;
        if (p_cuCtxGetStreamPriorityRange(&least, &greatest) == CUDA_SUCCESS) {
            int prio = (role == NODUS_TIER_PRIMARY_HIGH) ? greatest : least;
            sr = p_cuStreamCreateWithPriority(&t->stream, CU_STREAM_NON_BLOCKING, prio);
        }
    }
    if (sr != CUDA_SUCCESS) {
        if (!p_cuStreamCreate || p_cuStreamCreate(&t->stream, CU_STREAM_DEFAULT) != CUDA_SUCCESS) {
            free(t);
            return NODUS_ERR_FAULT;
        }
    }
    *out_tier = (nodus_bind_tier_t)t;
    if (out_granted_units) *out_granted_units = requested_units;
    if (out_native_stream) *out_native_stream = t->stream;
    return NODUS_OK;
}

static void zh_tier_destroy(nodus_bind_device_t dev, nodus_bind_tier_t tier) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    if (!t) return;
    if (p_cuStreamDestroy && t->stream) p_cuStreamDestroy(t->stream);
    free(t);
}

static nodus_status_t zh_tier_sync(nodus_bind_device_t dev, nodus_bind_tier_t tier) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    if (!t || !p_cuStreamSynchronize) return NODUS_ERR_INVALID;
    return p_cuStreamSynchronize(t->stream) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

static nodus_status_t zh_event_create(nodus_bind_device_t dev, nodus_bind_event_t *out_evt) {
    (void)dev;
    if (!p_cuEventCreate) return NODUS_ERR_UNSUPPORTED;
    ZhEvent *e = calloc(1, sizeof *e);
    if (!e) return NODUS_ERR_NOMEM;
    if (p_cuEventCreate(&e->evt, CU_EVENT_DEFAULT) != CUDA_SUCCESS) { free(e); return NODUS_ERR_FAULT; }
    *out_evt = (nodus_bind_event_t)e;
    return NODUS_OK;
}

static void zh_event_destroy(nodus_bind_device_t dev, nodus_bind_event_t evt) {
    (void)dev;
    ZhEvent *e = (ZhEvent *)evt;
    if (!e) return;
    if (p_cuEventDestroy && e->evt) p_cuEventDestroy(e->evt);
    free(e);
}

static nodus_status_t zh_event_record(nodus_bind_device_t dev, nodus_bind_tier_t tier, nodus_bind_event_t evt) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    ZhEvent *e = (ZhEvent *)evt;
    if (!e || !p_cuEventRecord) return NODUS_ERR_INVALID;
    return p_cuEventRecord(e->evt, t ? t->stream : NULL) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

static nodus_status_t zh_event_query(nodus_bind_device_t dev, nodus_bind_event_t evt, int *out_complete) {
    (void)dev;
    ZhEvent *e = (ZhEvent *)evt;
    if (!e || !p_cuEventQuery) return NODUS_ERR_INVALID;
    CUresult r = p_cuEventQuery(e->evt);
    if (out_complete) *out_complete = (r == CUDA_SUCCESS) ? 1 : 0;
    return NODUS_OK;
}

static nodus_status_t zh_event_wait_host(nodus_bind_device_t dev, nodus_bind_event_t evt) {
    (void)dev;
    ZhEvent *e = (ZhEvent *)evt;
    if (!e || !p_cuEventSynchronize) return NODUS_ERR_INVALID;
    return p_cuEventSynchronize(e->evt) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

static nodus_status_t zh_tier_wait_event(nodus_bind_device_t dev, nodus_bind_tier_t tier, nodus_bind_event_t evt) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    ZhEvent *e = (ZhEvent *)evt;
    if (!t || !e || !p_cuStreamWaitEvent) return NODUS_ERR_INVALID;
    return p_cuStreamWaitEvent(t->stream, e->evt, 0) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

static nodus_status_t zh_event_elapsed_ns(nodus_bind_device_t dev, nodus_bind_event_t a,
                                         nodus_bind_event_t b, int64_t *out_ns) {
    (void)dev;
    ZhEvent *ea = (ZhEvent *)a, *eb = (ZhEvent *)b;
    if (!ea || !eb || !p_cuEventElapsedTime || !out_ns) return NODUS_ERR_INVALID;
    float ms = 0.0f;
    if (p_cuEventElapsedTime(&ms, ea->evt, eb->evt) != CUDA_SUCCESS) return NODUS_ERR_FAULT;
    *out_ns = (int64_t)(ms * 1.0e6);
    return NODUS_OK;
}

static nodus_status_t zh_va_reserve(nodus_bind_device_t dev, size_t size_bytes, uint64_t *out_va) {
    (void)dev;
    if (!p_cuMemAddressReserve) return NODUS_ERR_UNSUPPORTED;
    CUdeviceptr va = 0;
    if (p_cuMemAddressReserve(&va, size_bytes, 0, 0, 0) != CUDA_SUCCESS) return NODUS_ERR_NOMEM;
    *out_va = (uint64_t)va;
    return NODUS_OK;
}

static void zh_va_release(nodus_bind_device_t dev, uint64_t va, size_t size_bytes) {
    (void)dev;
    if (p_cuMemAddressFree) p_cuMemAddressFree((CUdeviceptr)va, size_bytes);
}

static nodus_status_t zh_phys_alloc(nodus_bind_device_t dev, size_t size_bytes, nodus_bind_phys_mem_t *out_mem) {
    ZhDevice *d = (ZhDevice *)dev;
    if (!p_cuMemCreate) return NODUS_ERR_UNSUPPORTED;
    ZhAllocProp prop;
    memset(&prop, 0, sizeof prop);
    prop.type = CU_MEM_ALLOCATION_TYPE_PINNED;
    prop.location_type = CU_MEM_LOCATION_TYPE_DEVICE;
    prop.location_id = d ? d->dev : 0;
    CUmemGenericAllocationHandle h = 0;
    if (p_cuMemCreate(&h, size_bytes, &prop, 0) != CUDA_SUCCESS) return NODUS_ERR_NOMEM;
    ZhPhysMem *m = calloc(1, sizeof *m);
    if (!m) { p_cuMemRelease(h); return NODUS_ERR_NOMEM; }
    m->handle = h;
    m->size = size_bytes;
    *out_mem = (nodus_bind_phys_mem_t)m;
    return NODUS_OK;
}

static void zh_phys_free(nodus_bind_device_t dev, nodus_bind_phys_mem_t mem) {
    (void)dev;
    ZhPhysMem *m = (ZhPhysMem *)mem;
    if (!m) return;
    if (p_cuMemRelease) p_cuMemRelease(m->handle);
    free(m);
}

static nodus_status_t zh_va_map(nodus_bind_device_t dev, uint64_t va, size_t size_bytes, nodus_bind_phys_mem_t mem) {
    ZhDevice *d = (ZhDevice *)dev;
    ZhPhysMem *m = (ZhPhysMem *)mem;
    if (!m || !p_cuMemMap || !p_cuMemSetAccess) return NODUS_ERR_UNSUPPORTED;
    if (p_cuMemMap((CUdeviceptr)va, size_bytes, 0, m->handle, 0) != CUDA_SUCCESS) return NODUS_ERR_FAULT;
    ZhAccessDesc acc;
    memset(&acc, 0, sizeof acc);
    acc.location_type = CU_MEM_LOCATION_TYPE_DEVICE;
    acc.location_id = d ? d->dev : 0;
    acc.flags = CU_MEM_ACCESS_FLAGS_PROT_READWRITE;
    if (p_cuMemSetAccess((CUdeviceptr)va, size_bytes, &acc, 1) != CUDA_SUCCESS) return NODUS_ERR_FAULT;
    return NODUS_OK;
}

static nodus_status_t zh_va_unmap(nodus_bind_device_t dev, uint64_t va, size_t size_bytes) {
    (void)dev;
    if (!p_cuMemUnmap) return NODUS_ERR_UNSUPPORTED;
    return p_cuMemUnmap((CUdeviceptr)va, size_bytes) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

static nodus_status_t zh_host_pin_alloc(nodus_bind_device_t dev, size_t size_bytes, void **out_host_ptr) {
    (void)dev;
    if (!p_cuMemHostAlloc) return NODUS_ERR_UNSUPPORTED;
    return p_cuMemHostAlloc(out_host_ptr, size_bytes, 0) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_NOMEM;
}

static void zh_host_pin_free(nodus_bind_device_t dev, void *host_ptr, size_t size_bytes) {
    (void)dev; (void)size_bytes;
    if (p_cuMemFreeHost) p_cuMemFreeHost(host_ptr);
}

static nodus_status_t zh_dma_async(nodus_bind_device_t dev, nodus_bind_tier_t dma_tier, nodus_dma_dir_t dir,
                                   uint64_t dst_addr, uint64_t src_addr, size_t size_bytes) {
    (void)dev; (void)dir; /* cuMemcpyAsync is direction-agnostic: driver inspects pointer attributes. */
    ZhTier *t = (ZhTier *)dma_tier;
    if (!p_cuMemcpyAsync) return NODUS_ERR_UNSUPPORTED;
    CUresult r = p_cuMemcpyAsync((CUdeviceptr)dst_addr, (CUdeviceptr)src_addr, size_bytes, t ? t->stream : NULL);
    return r == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

static nodus_status_t zh_scrub_zero(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                   uint64_t dev_va, size_t size_bytes) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    if (!p_cuMemsetD8Async || !p_cuStreamSynchronize) return NODUS_ERR_UNSUPPORTED;
    if (p_cuMemsetD8Async((CUdeviceptr)dev_va, 0, size_bytes, t ? t->stream : NULL) != CUDA_SUCCESS) {
        return NODUS_ERR_FAULT;
    }
    return p_cuStreamSynchronize(t ? t->stream : NULL) == CUDA_SUCCESS ? NODUS_OK : NODUS_ERR_FAULT;
}

/* Honest zero-verification: DMA the (already scrubbed) region back to a
 * bounded host staging buffer in chunks and count any non-zero bytes, rather
 * than trusting the scrub call blindly. */
static nodus_status_t zh_verify_zero(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                     uint64_t dev_va, size_t size_bytes, uint64_t *out_nonzero_count) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    if (!out_nonzero_count) return NODUS_ERR_INVALID;
    if (size_bytes == 0) {
        *out_nonzero_count = 0;
        return NODUS_OK;
    }
    if (!dev_va) return NODUS_ERR_INVALID;
    if (!p_cuMemcpyAsync || !p_cuStreamSynchronize) return NODUS_ERR_UNSUPPORTED;
    const size_t CHUNK = 4U << 20;
    unsigned char *staging = malloc(CHUNK < size_bytes ? CHUNK : size_bytes);
    if (!staging) return NODUS_ERR_NOMEM;
    uint64_t nonzero = 0;
    for (size_t off = 0; off < size_bytes; off += CHUNK) {
        size_t len = (size_bytes - off) < CHUNK ? (size_bytes - off) : CHUNK;
        if (p_cuMemcpyAsync((CUdeviceptr)(uintptr_t)staging, (CUdeviceptr)(dev_va + off), len,
                            t ? t->stream : NULL) != CUDA_SUCCESS) {
            free(staging);
            return NODUS_ERR_FAULT;
        }
        p_cuStreamSynchronize(t ? t->stream : NULL);
        for (size_t i = 0; i < len; i++) if (staging[i] != 0) nonzero++;
    }
    free(staging);
    if (out_nonzero_count) *out_nonzero_count = nonzero;
    return NODUS_OK;
}


/* Real D2H staging readback CRC32C so NodusLoom restore verifies actual restored
 * device memory rather than re-hashing host_base against itself. */
static nodus_status_t zh_crc32c_chunks(nodus_bind_device_t dev, nodus_bind_tier_t tier,
                                       uint64_t dev_va, size_t size_bytes,
                                       uint32_t num_chunks, uint32_t *out_crcs) {
    (void)dev;
    ZhTier *t = (ZhTier *)tier;
    if (!dev_va || num_chunks == 0 || !out_crcs) return NODUS_ERR_INVALID;
    if (size_bytes == 0) {
        for (uint32_t c = 0; c < num_chunks; ++c) out_crcs[c] = 0U;
        return NODUS_OK;
    }
    if (!p_cuMemcpyAsync || !p_cuStreamSynchronize) return NODUS_ERR_UNSUPPORTED;
    size_t max_len = 0;
    for (uint32_t c = 0; c < num_chunks; ++c) {
        size_t off = (size_bytes * c) / num_chunks;
        size_t end = (size_bytes * (c + 1U)) / num_chunks;
        if (end - off > max_len) max_len = end - off;
    }
    unsigned char *staging = malloc(max_len ? max_len : 1);
    if (!staging) return NODUS_ERR_NOMEM;
    for (uint32_t c = 0; c < num_chunks; ++c) {
        size_t off = (size_bytes * c) / num_chunks;
        size_t len = (size_bytes * (c + 1U)) / num_chunks - off;
        if (len == 0) {
            out_crcs[c] = 0U;
            continue;
        }
        if (p_cuMemcpyAsync((CUdeviceptr)(uintptr_t)staging, (CUdeviceptr)(dev_va + off), len,
                            t ? t->stream : NULL) != CUDA_SUCCESS ||
            p_cuStreamSynchronize(t ? t->stream : NULL) != CUDA_SUCCESS) {
            free(staging);
            return NODUS_ERR_FAULT;
        }
        out_crcs[c] = nodus_crc32c_host(staging, len);
    }
    free(staging);
    return NODUS_OK;
}

static const nodus_bind_vtable_t g_zh_cuda_vtable = {
    .abi_version = NODUS_BIND_ABI_VERSION,
    .kind = NODUS_BACKEND_CUDA,
    .name = "cuda",
    .device_count = zh_device_count,
    .device_open = zh_device_open,
    .device_close = zh_device_close,
    .query_peer_link = NULL,
    .tier_create = zh_tier_create,
    .tier_destroy = zh_tier_destroy,
    .tier_sync = zh_tier_sync,
    .event_create = zh_event_create,
    .event_destroy = zh_event_destroy,
    .event_record = zh_event_record,
    .event_query = zh_event_query,
    .event_wait_host = zh_event_wait_host,
    .tier_wait_event = zh_tier_wait_event,
    .event_elapsed_ns = zh_event_elapsed_ns,
    .va_reserve = zh_va_reserve,
    .va_release = zh_va_release,
    .phys_alloc = zh_phys_alloc,
    .phys_free = zh_phys_free,
    .va_map = zh_va_map,
    .va_unmap = zh_va_unmap,
    .host_pin_alloc = zh_host_pin_alloc,
    .host_pin_free = zh_host_pin_free,
    .dma_async = zh_dma_async,
    .device_scrub_zero = zh_scrub_zero,
    .device_verify_zero = zh_verify_zero,
    .device_crc32c_chunks = zh_crc32c_chunks,
    .peer_copy_async = NULL,
    .comm_init = NULL,
    .comm_get_unique_id = NULL,
    .comm_allreduce = NULL,
    .comm_abort = NULL,
    .comm_destroy = NULL,
    .tier_activate = NULL,
};

const nodus_bind_vtable_t *nodus_bind_hal_cuda_zh_vtable(void) {
    return &g_zh_cuda_vtable;
}

nodus_status_t nodus_bind_register_cuda_zh(void) {
    return nodus_bind_register(&g_zh_cuda_vtable);
}
