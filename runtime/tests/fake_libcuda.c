/* SPDX-License-Identifier: Apache-2.0
 * Minimal fake libcuda.so.1 used ONLY to prove libnodus_interpose.so's
 * transparent interception plumbing (symbol override + accounting + VMM
 * spill/restore) works end-to-end, without any physical NVIDIA GPU. This is
 * a CI test double, never a benchmark of real silicon.
 */
#define _GNU_SOURCE
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>

typedef int CUresult;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemGenericAllocationHandle;
typedef void *CUcontext, *CUstream, *CUgraphExec;
typedef int CUdevice;

#define CUDA_SUCCESS 0
#define FAKE_TOTAL_MEM (16ULL << 30) /* pretend 16 GiB GPU */
#define FAKE_ARENA_BYTES (256ULL << 20)

static uint64_t g_used = 0;
static _Atomic int g_launch_count = 0;


CUresult cuInit(unsigned int flags) { (void)flags; return CUDA_SUCCESS; }
CUresult cuDeviceGet(CUdevice *dev, int ordinal) { if (dev) *dev = ordinal; return CUDA_SUCCESS; }
CUresult cuDevicePrimaryCtxRetain(CUcontext *ctx, CUdevice dev) { (void)dev; if (ctx) *ctx = (void *)1; return CUDA_SUCCESS; }
CUresult cuCtxSetCurrent(CUcontext ctx) { (void)ctx; return CUDA_SUCCESS; }
CUresult cuCtxGetCurrent(CUcontext *ctx) { if (ctx) *ctx = (void *)1; return CUDA_SUCCESS; }
CUresult cuCtxGetDevice(CUdevice *dev) { if (dev) *dev = 0; return CUDA_SUCCESS; }
CUresult cuCtxSynchronize(void) { return CUDA_SUCCESS; }

static CUresult fake_alloc(CUdeviceptr *dptr, size_t bytesize) {
    void *p = malloc(bytesize ? bytesize : 1);
    if (!p) return 2;
    *dptr = (CUdeviceptr)(uintptr_t)p;
    g_used += bytesize;
    return CUDA_SUCCESS;
}
static CUresult fake_free(CUdeviceptr dptr) {
    free((void *)(uintptr_t)dptr);
    return CUDA_SUCCESS;
}
CUresult cuMemAlloc(CUdeviceptr *dptr, size_t bytesize) { return fake_alloc(dptr, bytesize); }

CUresult cuMemFree(CUdeviceptr dptr) {
    free((void *)(uintptr_t)dptr);
    return CUDA_SUCCESS;
}
CUresult cuMemGetInfo(size_t *free_b, size_t *total_b) {
    if (total_b) *total_b = FAKE_TOTAL_MEM;
    if (free_b) *free_b = FAKE_TOTAL_MEM - g_used;
    return CUDA_SUCCESS;
}
CUresult cuDeviceTotalMem(size_t *bytes, CUdevice dev) { (void)dev; if (bytes) *bytes = FAKE_TOTAL_MEM; return CUDA_SUCCESS; }

/* Fake CUDA VMM: real VA reservation backed by anonymous mmap + a plain
 * malloc'd "physical" buffer, enough to prove the spill/restore pipeline's
 * same-VA + DMA-copy + CRC32C bit-exactness logic end-to-end. */
#include <sys/mman.h>
CUresult cuMemAddressReserve(CUdeviceptr *va, size_t size, size_t align, CUdeviceptr hint, unsigned long long flags) {
    (void)align; (void)hint; (void)flags;
    void *p = mmap(NULL, size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return 2;
    *va = (CUdeviceptr)(uintptr_t)p;
    return CUDA_SUCCESS;
}
CUresult cuMemAddressFree(CUdeviceptr va, size_t size) { munmap((void *)(uintptr_t)va, size); return CUDA_SUCCESS; }
CUresult cuMemCreate(CUmemGenericAllocationHandle *h, size_t size, const void *prop, unsigned long long flags) {
    (void)prop; (void)flags;
    void *backing = malloc(size);
    if (!backing) return 2;
    memset(backing, 0, size);
    /* Encode the handle as a pointer to a {size, backing} pair for our own use. */
    struct rec { size_t size; void *backing; } *r = malloc(sizeof *r);
    r->size = size; r->backing = backing;
    *h = (CUmemGenericAllocationHandle)(uintptr_t)r;
    g_used += size;
    return CUDA_SUCCESS;
}
CUresult cuMemRelease(CUmemGenericAllocationHandle h) {
    struct rec { size_t size; void *backing; } *r = (void *)(uintptr_t)h;
    if (r) { g_used -= r->size; free(r->backing); free(r); }
    return CUDA_SUCCESS;
}
CUresult cuMemMap(CUdeviceptr va, size_t size, size_t offset, CUmemGenericAllocationHandle h, unsigned long long flags) {
    (void)offset; (void)flags;
    struct rec { size_t size; void *backing; } *r = (void *)(uintptr_t)h;
    if (!r || r->size < size) return 1;
    mprotect((void *)(uintptr_t)va, size, PROT_READ | PROT_WRITE);
    memcpy((void *)(uintptr_t)va, r->backing, size);
    return CUDA_SUCCESS;
}
CUresult cuMemUnmap(CUdeviceptr va, size_t size) {
    mprotect((void *)(uintptr_t)va, size, PROT_NONE);
    return CUDA_SUCCESS;
}
CUresult cuMemSetAccess(CUdeviceptr va, size_t size, const void *desc, size_t count) {
    (void)va; (void)size; (void)desc; (void)count;
    return CUDA_SUCCESS;
}

CUresult cuStreamCreate(CUstream *s, unsigned int flags) { (void)flags; if (s) *s = (void *)1; return CUDA_SUCCESS; }
CUresult cuStreamSynchronize(CUstream s) { (void)s; return CUDA_SUCCESS; }
CUresult cuLaunchKernel(void *f, unsigned gx, unsigned gy, unsigned gz, unsigned bx, unsigned by, unsigned bz,
                        unsigned shmem, CUstream stream, void **kp, void **extra) {
    (void)f; (void)gx; (void)gy; (void)gz; (void)bx; (void)by; (void)bz; (void)shmem; (void)stream; (void)kp; (void)extra;
    atomic_fetch_add_explicit(&g_launch_count, 1, memory_order_relaxed);
    return CUDA_SUCCESS;
}
CUresult cuGraphLaunch(CUgraphExec e, CUstream s) { (void)e; (void)s; atomic_fetch_add_explicit(&g_launch_count, 1, memory_order_relaxed); return CUDA_SUCCESS; }
typedef struct { unsigned int x, y, z; } fake_dim3_t;
int cudaLaunchKernel(const void *func, fake_dim3_t gridDim, fake_dim3_t blockDim,
                     void **args, size_t sharedMem, void *stream) {
    (void)func; (void)gridDim; (void)blockDim; (void)args; (void)sharedMem; (void)stream;
    atomic_fetch_add_explicit(&g_launch_count, 1, memory_order_relaxed);
    return 0;
}

CUresult cuGetProcAddress(const char *symbol, void **pfn, int version, unsigned long long flags) {
    (void)symbol; (void)version; (void)flags;
    if (pfn) *pfn = NULL;
    return CUDA_SUCCESS;
}
CUresult cuGetProcAddress_v2(const char *symbol, void **pfn, int version, unsigned long long flags, int *status) {
    (void)symbol; (void)version; (void)flags;
    if (pfn) *pfn = NULL;
    if (status) *status = 0;
    return CUDA_SUCCESS;
}

/* Additional symbols required by runtime/hal/hal_cuda_zh.c's zero-header
 * NodusBind CUDA HAL plugin (device discovery, events, pinned host memory). */
CUresult cuDeviceGetCount(int *count) { if (count) *count = 1; return CUDA_SUCCESS; }
CUresult cuDeviceGetAttribute(int *val, int attr, CUdevice dev) {
    (void)dev;
    if (attr == 16 /* MULTIPROCESSOR_COUNT */ && val) { *val = 8; return CUDA_SUCCESS; }
    if (val) *val = 0;
    return CUDA_SUCCESS;
}
CUresult cuDevicePrimaryCtxRelease(CUdevice dev) { (void)dev; return CUDA_SUCCESS; }
CUresult cuStreamDestroy(CUstream s) { (void)s; return CUDA_SUCCESS; }

CUresult cuEventCreate(void **evt, unsigned flags) { (void)flags; if (evt) *evt = malloc(1); return CUDA_SUCCESS; }
CUresult cuEventDestroy(void *evt) { free(evt); return CUDA_SUCCESS; }
CUresult cuEventRecord(void *evt, CUstream s) { (void)evt; (void)s; return CUDA_SUCCESS; }
CUresult cuEventQuery(void *evt) { (void)evt; return CUDA_SUCCESS; }
CUresult cuEventSynchronize(void *evt) { (void)evt; return CUDA_SUCCESS; }
CUresult cuEventElapsedTime(float *ms, void *a, void *b) { (void)a; (void)b; if (ms) *ms = 1.0f; return CUDA_SUCCESS; }

CUresult cuMemHostAlloc(void **pp, size_t bytesize, unsigned flags) {
    (void)flags;
    void *p = malloc(bytesize ? bytesize : 1);
    if (!p) return 2;
    if (pp) *pp = p;
    return CUDA_SUCCESS;
}
CUresult cuMemFreeHost(void *p) { free(p); return CUDA_SUCCESS; }

/* cuMemcpyAsync: unified-addressing copy between any two CUdeviceptr-typed
 * addresses (host pinned or device-VMM-mapped); our fake driver backs every
 * address with real process memory, so a plain memcpy is behaviorally
 * equivalent for this zero-GPU conformance double. */
CUresult cuMemcpyAsync(CUdeviceptr dst, CUdeviceptr src, size_t byteCount, CUstream stream) {
    (void)stream;
    memcpy((void *)(uintptr_t)dst, (void *)(uintptr_t)src, byteCount);
    return CUDA_SUCCESS;
}
CUresult cuMemsetD8Async(CUdeviceptr dst, unsigned char value, size_t n, CUstream stream) {
    (void)stream;
    memset((void *)(uintptr_t)dst, value, n);
    return CUDA_SUCCESS;
}

CUresult cuMemAllocPitch_v2(CUdeviceptr *dptr, size_t *pPitch, size_t w, size_t h, unsigned int elem) {
    (void)elem;
    size_t pitch = ((w + 255) / 256) * 256;
    if (pPitch) *pPitch = pitch;
    return fake_alloc(dptr, pitch * h);
}
CUresult cuMemAllocPitch(CUdeviceptr *dptr, size_t *pPitch, size_t w, size_t h, unsigned int elem) {
    return cuMemAllocPitch_v2(dptr, pPitch, w, h, elem);
}
CUresult cuMemAllocManaged(CUdeviceptr *dptr, size_t bytesize, unsigned int flags) {
    (void)flags;
    return fake_alloc(dptr, bytesize);
}
CUresult cuMemAllocAsync(CUdeviceptr *dptr, size_t bytesize, CUstream stream) {
    (void)stream;
    return fake_alloc(dptr, bytesize);
}
CUresult cuMemAllocAsync_ptsz(CUdeviceptr *dptr, size_t bytesize, CUstream stream) {
    return cuMemAllocAsync(dptr, bytesize, stream);
}
CUresult cuMemFreeAsync(CUdeviceptr dptr, CUstream stream) {
    (void)stream;
    return fake_free(dptr);
}
CUresult cuMemFreeAsync_ptsz(CUdeviceptr dptr, CUstream stream) {
    return cuMemFreeAsync(dptr, stream);
}
CUresult cuMemAllocFromPoolAsync(CUdeviceptr *dptr, size_t bytesize, void *pool, CUstream stream) {
    (void)pool; (void)stream;
    return fake_alloc(dptr, bytesize);
}
CUresult cuMemAllocFromPoolAsync_ptsz(CUdeviceptr *dptr, size_t bytesize, void *pool, CUstream stream) {
    return cuMemAllocFromPoolAsync(dptr, bytesize, pool, stream);
}
CUresult cuCtxGetStreamPriorityRange(int *least, int *greatest) {
    if (least) *least = 0;
    if (greatest) *greatest = -1;
    return CUDA_SUCCESS;
}
CUresult cuStreamCreateWithPriority(CUstream *s, unsigned int flags, int priority) {
    (void)flags;
    if (s) *s = (CUstream)(uintptr_t)(priority < 0 ? 2 : 1);
    return CUDA_SUCCESS;
}
typedef struct { unsigned long long total, free, used; } fake_nvml_mem_t;
typedef struct { unsigned int version; unsigned long long total, reserved, free, used; } fake_nvml_mem_v2_t;
int nvmlDeviceGetMemoryInfo(void *dev, fake_nvml_mem_t *mem) {
    (void)dev;
    if (mem) { mem->total = FAKE_TOTAL_MEM; mem->used = g_used; mem->free = FAKE_TOTAL_MEM - g_used; }
    return 0;
}
int nvmlDeviceGetMemoryInfo_v2(void *dev, fake_nvml_mem_v2_t *mem) {
    (void)dev;
    if (mem) { mem->version = 2; mem->total = FAKE_TOTAL_MEM; mem->reserved = 0; mem->used = g_used; mem->free = FAKE_TOTAL_MEM - g_used; }
    return 0;
}
