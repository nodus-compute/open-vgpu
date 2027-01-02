/* libopenvgpu.so: open-source software vGPU memory virtualization for unmodified CUDA programs.
 *
 *     LD_PRELOAD=libopenvgpu.so VGPU_MEM_LIMIT_MB=12288 python3 app.py
 *
 * Apache-2.0 — Open-source core by Nodus Compute (https://github.com/nodus-compute/open-vgpu).
 * Enforces hard per-device VRAM caps across CUDA allocation, VMM, IPC, array, pool, and graph APIs
 * across all 3 interposition doors (exported ABI v1/v2 driver symbols, dlsym/dlvsym including
 * RTLD_NEXT, and cuGetProcAddress/_v2), and virtualizes cuMemGetInfo, cuDeviceTotalMem, and NVML
 * memory queries with near-zero overhead. Zero CUDA toolkit headers required.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#if defined(__linux__)
#include <elf.h>
#include <link.h>
#endif

typedef int CUresult;
typedef int CUdevice;
typedef unsigned int CUdeviceptr_v1;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemHandle;
typedef unsigned long long cuuint64_t;
typedef void *CUstream;
typedef void *CUfunction;
typedef void *CUcontext;
typedef void *CUpool;
typedef void *CUarr;
typedef void *CUgraph;
typedef void *CUgraphNode;
typedef void *CUgraphExec;
typedef int nvmlReturn_t;
typedef void *nvmlDevice_t;
typedef struct { unsigned long long total, free, used; } nvmlMemory_t;
typedef struct { unsigned int version; unsigned long long total, reserved, free, used; } nvmlMemory_v2_t;

typedef struct CUipcMemHandle_st {
    char reserved[64];
} CUipcMemHandle;
_Static_assert(sizeof(CUipcMemHandle) == 64, "CUipcMemHandle ABI size");

typedef struct CUmemPoolProps_st {
    int allocType;
    int handleTypes;
    int locType;
    int locId;
    void *win32SecurityAttributes;
    size_t maxSize;
    unsigned short usage;
    unsigned char gpuDirectRDMACapable;
    unsigned char reserved[53];
} CUmemPoolProps;
_Static_assert(sizeof(CUmemPoolProps) == 88, "CUmemPoolProps LP64 ABI size");

typedef struct CUDA_MEM_ALLOC_NODE_PARAMS_st {
    CUmemPoolProps poolProps;
    const void *accessDescs;
    size_t accessDescCount;
    size_t bytesize;
    CUdeviceptr dptr;
} CUDA_MEM_ALLOC_NODE_PARAMS;
_Static_assert(sizeof(CUDA_MEM_ALLOC_NODE_PARAMS) == 120, "CUDA_MEM_ALLOC_NODE_PARAMS LP64 ABI size");

/* CUgraphNodeParams is a type, 12 reserved bytes, then a union. Only these two members matter here. */
typedef struct CUgraphNodeParams_st {
    int type;
    int reserved0[3];
    union {
        CUDA_MEM_ALLOC_NODE_PARAMS alloc;
        struct { CUgraph graph; int ownership; } child;
        char bytes[232];
    } u;
    long long reserved2;
} CUgraphNodeParams;
_Static_assert(sizeof(CUgraphNodeParams) == 256, "CUgraphNodeParams LP64 ABI size");
_Static_assert(offsetof(CUgraphNodeParams, u) == 16, "CUgraphNodeParams union offset");

typedef struct CUarrayMapInfo_st {
    int resourceType;
    union {
        CUarr mipmap;
        CUarr array;
    } resource;
    int subresourceType;
    union {
        struct {
            unsigned int level;
            unsigned int layer;
            unsigned int offsetX;
            unsigned int offsetY;
            unsigned int offsetZ;
            unsigned int extentWidth;
            unsigned int extentHeight;
            unsigned int extentDepth;
        } sparseLevel;
        struct {
            unsigned int layer;
            unsigned long long offset;
            unsigned long long size;
        } miptail;
    } subresource;
    int memOperationType;
    int memHandleType;
    union {
        CUmemHandle memHandle;
    } memHandle;
    unsigned long long offset;
    unsigned int deviceBitMask;
    unsigned int flags;
    unsigned int reserved[2];
} CUarrayMapInfo;
_Static_assert(sizeof(CUarrayMapInfo) == 96, "CUarrayMapInfo LP64 ABI size");

typedef struct CUDA_ARRAY_DESCRIPTOR_v1_st {
    unsigned int width, height;
    unsigned int format, channels;
} arr_desc_v1;

typedef struct CUDA_ARRAY_DESCRIPTOR_st {
    size_t width, height;
    unsigned int format, channels;
} arr_desc;

typedef struct CUDA_ARRAY3D_DESCRIPTOR_v1_st {
    unsigned int width, height, depth;
    unsigned int format, channels, flags;
} arr3d_desc_v1;

typedef struct CUDA_ARRAY3D_DESCRIPTOR_st {
    size_t width, height, depth;
    unsigned int format, channels, flags;
} arr3d_desc;

#define CUDA_SUCCESS 0
#define CUDA_ERROR_OUT_OF_MEMORY 2
#define CUDA_ERROR_NOT_INITIALIZED 3
#define PTDS_FLAG (1ULL << 1)
#define ANY_STREAM_MODE -1
#define LOC_DEVICE 1
#define LOC_HOST 2
#define LOC_HOST_NUMA 3
#define LOC_HOST_NUMA_CURRENT 4
#define LOC_DEVICE_LOCALITY_DOMAIN 6
#define POOL_ATTR_LOCATION_ID 11
#define POOL_ATTR_LOCATION_TYPE 12
#define MEM_OP_MAP 1
#define MEM_OP_UNMAP 2
#define SUBRES_SPARSE_LEVEL 0
#define SUBRES_MIPTAIL 1
#define GRAPH_NODE_CHILD 4
#define GRAPH_NODE_MEM_ALLOC 10
#define GRAPH_CHILD_MOVED 1
#define MIN_PTR_SLAB 256ULL
#define MAX_HEAP_ENTS (1 << 20)
#define MAXDEV 16
#define NSLOT 128
#define NB 4096
#define VIS __attribute__((visibility("default")))
#define HID __attribute__((visibility("hidden")))

enum {
    OWN_PRIMARY = 0,
    OWN_CTX = 1,
    OWN_POOL = 2,
    OWN_GRAPH = 3,
    OWN_ASYNC = 4 /* default-pool memory: outlives the context it was allocated in */
};

#define VMM_EXPORTED 0x01u
#define VMM_IMPORTED_UNCHARGED 0x02u

static uint64_t limit_b, reserve_b;
static uint64_t dev_limit_b[MAXDEV];
static int log_lvl;
static int sm_limit_pct;
static uint64_t sm_active_ns;
static uint64_t sm_window_start_ns;
static uint32_t sm_launches;
static pthread_mutex_t sm_mu = PTHREAD_MUTEX_INITIALIZER;
static uint64_t used_b[MAXDEV];

static inline uint64_t limit_for(int dev) {
    if (dev < 0 || dev >= MAXDEV) return limit_b;
    return dev_limit_b[dev] ? dev_limit_b[dev] : limit_b;
}

static inline uint64_t charge_size(uint64_t n) {
    return (n > 0 && n < MIN_PTR_SLAB) ? MIN_PTR_SLAB : n;
}

static inline uint64_t add_u64_sat(uint64_t a, uint64_t b) {
    uint64_t out = 0;
    return __builtin_add_overflow(a, b, &out) ? UINT64_MAX : out;
}

static inline int add_u64_checked(uint64_t a, uint64_t b, uint64_t *out) {
    return !__builtin_add_overflow(a, b, out);
}

static inline int mul_u64_checked(uint64_t a, uint64_t b, uint64_t *out) {
    return !__builtin_mul_overflow(a, b, out);
}

static inline void sub_u64_atomic_clamp(uint64_t *target, uint64_t n) {
    uint64_t cur = __atomic_load_n(target, __ATOMIC_ACQUIRE);
    for (;;) {
        uint64_t next = (cur > n) ? (cur - n) : 0;
        if (__atomic_compare_exchange_n(target, &cur, next, 1, __ATOMIC_ACQ_REL, __ATOMIC_RELAXED))
            break;
    }
}

struct shslot {
    int pid;
    int pad; /* per-slot OOM denial count, saturated at INT32_MAX */
    uint64_t used[MAXDEV];
};
_Static_assert(sizeof(struct shslot) == 136, "shslot ABI size");
_Static_assert(__builtin_offsetof(struct shslot, pad) == 4, "shslot pad offset");

struct shreg {
    uint32_t magic, nslot;
    uint64_t limit; /* cumulative slice OOM denial count at byte offset 8 */
    struct shslot s[NSLOT];
};
_Static_assert(sizeof(struct shreg) == 17424, "shreg ABI size");
_Static_assert(__builtin_offsetof(struct shreg, limit) == 8, "shreg limit offset");
#define SHMAGIC 0x6f766770u
static struct shreg *shr;
static int shr_fd = -1, shr_me = -1, shr_required = 0;
static char shr_saved_path[4096];
/* flock does not exclude threads sharing shr_fd */
static pthread_mutex_t shr_mu = PTHREAD_MUTEX_INITIALIZER;

typedef void *(*dlsym_t)(void *, const char *);
typedef void *(*dlvsym_t)(void *, const char *, const char *);
#if !defined(__APPLE__)
HID __attribute__((used)) void *vgpu_real_dlsym = NULL;
HID __attribute__((used)) void *vgpu_real_dlvsym = NULL;
#endif
static pthread_once_t once = PTHREAD_ONCE_INIT;

#define LOAD(x) __atomic_load_n(&(x), __ATOMIC_ACQUIRE)

#define HOOKS(X)                                                                                                     \
    X(cuMemAlloc, "cuMemAlloc", 0, ANY_STREAM_MODE)                                                                  \
    X(cuMemAlloc_v2, "cuMemAlloc", 3020, ANY_STREAM_MODE)                                                            \
    X(cuMemFree, "cuMemFree", 0, ANY_STREAM_MODE)                                                                    \
    X(cuMemFree_v2, "cuMemFree", 3020, ANY_STREAM_MODE)                                                              \
    X(cuMemAllocPitch, "cuMemAllocPitch", 0, ANY_STREAM_MODE)                                                        \
    X(cuMemAllocPitch_v2, "cuMemAllocPitch", 3020, ANY_STREAM_MODE)                                                  \
    X(cuMemAllocManaged, "cuMemAllocManaged", 0, ANY_STREAM_MODE)                                                    \
    X(cuMemAllocAsync, "cuMemAllocAsync", 0, 0)                                                                      \
    X(cuMemAllocAsync_ptsz, "cuMemAllocAsync", 0, 1)                                                                 \
    X(cuMemFreeAsync, "cuMemFreeAsync", 0, 0)                                                                        \
    X(cuMemFreeAsync_ptsz, "cuMemFreeAsync", 0, 1)                                                                   \
    X(cuMemAllocFromPoolAsync, "cuMemAllocFromPoolAsync", 0, 0)                                                      \
    X(cuMemAllocFromPoolAsync_ptsz, "cuMemAllocFromPoolAsync", 0, 1)                                                 \
    X(cuMemPoolCreate, "cuMemPoolCreate", 11020, ANY_STREAM_MODE)                                                    \
    X(cuMemPoolDestroy, "cuMemPoolDestroy", 11020, ANY_STREAM_MODE)                                                  \
    X(cuDeviceGetDefaultMemPool, "cuDeviceGetDefaultMemPool", 11020, ANY_STREAM_MODE)                                \
    X(cuDeviceGetMemPool, "cuDeviceGetMemPool", 11020, ANY_STREAM_MODE)                                              \
    X(cuMemGetDefaultMemPool, "cuMemGetDefaultMemPool", 13000, ANY_STREAM_MODE)                                      \
    X(cuMemGetMemPool, "cuMemGetMemPool", 13000, ANY_STREAM_MODE)                                                    \
    X(cuMemCreate, "cuMemCreate", 0, ANY_STREAM_MODE)                                                                \
    X(cuMemRelease, "cuMemRelease", 0, ANY_STREAM_MODE)                                                              \
    X(cuMemMap, "cuMemMap", 0, ANY_STREAM_MODE)                                                                      \
    X(cuMemUnmap, "cuMemUnmap", 0, ANY_STREAM_MODE)                                                                  \
    X(cuMemRetainAllocationHandle, "cuMemRetainAllocationHandle", 0, ANY_STREAM_MODE)                                \
    X(cuMemExportToShareableHandle, "cuMemExportToShareableHandle", 0, ANY_STREAM_MODE)                              \
    X(cuMemImportFromShareableHandle, "cuMemImportFromShareableHandle", 0, ANY_STREAM_MODE)                          \
    X(cuMemMapArrayAsync, "cuMemMapArrayAsync", 0, 0)                                                                \
    X(cuMemMapArrayAsync_ptsz, "cuMemMapArrayAsync", 0, 1)                                                           \
    X(cuIpcOpenMemHandle, "cuIpcOpenMemHandle", 0, ANY_STREAM_MODE)                                                  \
    X(cuIpcOpenMemHandle_v2, "cuIpcOpenMemHandle", 11000, ANY_STREAM_MODE)                                           \
    X(cuIpcCloseMemHandle, "cuIpcCloseMemHandle", 0, ANY_STREAM_MODE)                                                \
    X(cuArrayCreate, "cuArrayCreate", 0, ANY_STREAM_MODE)                                                            \
    X(cuArrayCreate_v2, "cuArrayCreate", 3020, ANY_STREAM_MODE)                                                      \
    X(cuArray3DCreate, "cuArray3DCreate", 0, ANY_STREAM_MODE)                                                        \
    X(cuArray3DCreate_v2, "cuArray3DCreate", 3020, ANY_STREAM_MODE)                                                  \
    X(cuArrayDestroy, "cuArrayDestroy", 0, ANY_STREAM_MODE)                                                          \
    X(cuMipmappedArrayCreate, "cuMipmappedArrayCreate", 0, ANY_STREAM_MODE)                                          \
    X(cuMipmappedArrayDestroy, "cuMipmappedArrayDestroy", 0, ANY_STREAM_MODE)                                        \
    X(cuGraphAddMemAllocNode, "cuGraphAddMemAllocNode", 0, ANY_STREAM_MODE)                                          \
    X(cuGraphAddNode, "cuGraphAddNode", 12020, ANY_STREAM_MODE)                                                      \
    X(cuGraphAddNode_v2, "cuGraphAddNode", 13000, ANY_STREAM_MODE)                                                   \
    X(cuGraphAddNode_v3, "cuGraphAddNode_v3", 13000, ANY_STREAM_MODE)                                                \
    X(cuGraphInstantiate, "cuGraphInstantiate", 0, ANY_STREAM_MODE)                                                  \
    X(cuGraphInstantiate_v2, "cuGraphInstantiate", 11000, ANY_STREAM_MODE)                                           \
    X(cuGraphInstantiateWithFlags, "cuGraphInstantiate", 12000, ANY_STREAM_MODE)                                     \
    X(cuGraphInstantiateWithParams, "cuGraphInstantiateWithParams", 0, 0)                                            \
    X(cuGraphInstantiateWithParams_ptsz, "cuGraphInstantiateWithParams", 0, 1)                                       \
    X(cuGraphExecDestroy, "cuGraphExecDestroy", 0, ANY_STREAM_MODE)                                                  \
    X(cuGraphDestroy, "cuGraphDestroy", 0, ANY_STREAM_MODE)                                                          \
    X(cuDeviceGraphMemTrim, "cuDeviceGraphMemTrim", 0, ANY_STREAM_MODE)                                              \
    X(cuCtxCreate, "cuCtxCreate", 0, ANY_STREAM_MODE)                                                                \
    X(cuCtxCreate_v2, "cuCtxCreate", 3020, ANY_STREAM_MODE)                                                          \
    X(cuCtxCreate_v3, "cuCtxCreate_v3", 11040, ANY_STREAM_MODE)                                                      \
    X(cuCtxCreate_v4, "cuCtxCreate", 13000, ANY_STREAM_MODE)                                                         \
    X(cuCtxDestroy, "cuCtxDestroy", 0, ANY_STREAM_MODE)                                                              \
    X(cuCtxDestroy_v2, "cuCtxDestroy", 4000, ANY_STREAM_MODE)                                                        \
    X(cuCtxSetCurrent, "cuCtxSetCurrent", 0, ANY_STREAM_MODE)                                                        \
    X(cuCtxPushCurrent, "cuCtxPushCurrent", 0, ANY_STREAM_MODE)                                                      \
    X(cuCtxPushCurrent_v2, "cuCtxPushCurrent", 4000, ANY_STREAM_MODE)                                                \
    X(cuCtxPopCurrent, "cuCtxPopCurrent", 0, ANY_STREAM_MODE)                                                        \
    X(cuCtxPopCurrent_v2, "cuCtxPopCurrent", 4000, ANY_STREAM_MODE)                                                  \
    X(cuDevicePrimaryCtxReset, "cuDevicePrimaryCtxReset", 0, ANY_STREAM_MODE)                                        \
    X(cuDevicePrimaryCtxReset_v2, "cuDevicePrimaryCtxReset", 11000, ANY_STREAM_MODE)                                 \
    X(cuMemGetInfo, "cuMemGetInfo", 0, ANY_STREAM_MODE)                                                              \
    X(cuMemGetInfo_v2, "cuMemGetInfo", 3020, ANY_STREAM_MODE)                                                        \
    X(cuDeviceTotalMem, "cuDeviceTotalMem", 0, ANY_STREAM_MODE)                                                      \
    X(cuDeviceTotalMem_v2, "cuDeviceTotalMem", 3020, ANY_STREAM_MODE)                                                \
    X(cuLaunchKernel, "cuLaunchKernel", 0, 0)                                                                        \
    X(cuLaunchKernel_ptsz, "cuLaunchKernel", 0, 1)                                                                   \
    X(cuLaunchCooperativeKernel, "cuLaunchCooperativeKernel", 0, 0)                                                  \
    X(cuLaunchCooperativeKernel_ptsz, "cuLaunchCooperativeKernel", 0, 1)                                             \
    X(cuGetProcAddress, "cuGetProcAddress", 0, ANY_STREAM_MODE)                                                      \
    X(cuGetProcAddress_v2, "cuGetProcAddress", 11030, ANY_STREAM_MODE)                                               \
    X(nvmlDeviceGetMemoryInfo, "", 0, ANY_STREAM_MODE)                                                               \
    X(nvmlDeviceGetMemoryInfo_v2, "", 0, ANY_STREAM_MODE)

#define ENUM(n, b, v, p) F_##n,
enum {
    HOOKS(ENUM)
    F_cuCtxGetDevice,
    F_cuCtxGetCurrent,
    F_cuCtxFromGreenCtx,
    F_cuStreamGetDevice,
    F_cuStreamGetCtx,
    F_cuStreamGetCtx_v2,
    F_cuMemPoolGetAttribute,
    F_cuMemGetAllocationPropertiesFromHandle,
    F_cuMemGetAddressRange_v2,
    F_cuMemGetAddressRange,
    F_cuStreamSynchronize,
    F_cuStreamSynchronize_ptsz,
    F_nvmlDeviceGetIndex,
    F_N
};

struct fn { const char *name, *base; int minver, ptsz; void *hook; void *real; };
static struct fn F[F_N];

static void vlog(int lvl, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void vlog(int lvl, const char *fmt, ...) {
    if (log_lvl < lvl) return;
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    fprintf(stderr, "[open-vgpu %d] %s\n", (int)getpid(), buf);
}

static int is_ascii_space(unsigned char c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

static unsigned char ascii_lower(unsigned char c) {
    return (c >= 'A' && c <= 'Z') ? (unsigned char)(c + ('a' - 'A')) : c;
}

static uint64_t scale_bytes(double v, uint64_t m) {
    double bytes = v * (double)m;
    if (!__builtin_isfinite(bytes) || bytes < 1.0 || bytes >= 0x1p64) return 0;
    return (uint64_t)bytes;
}

static uint64_t parse_size(const char *s) {
    if (!s) return 0;
    const char *p = s;
    while (is_ascii_space((unsigned char)*p)) p++;
    if (!*p) return 0;
    char *end;
    double v = strtod(p, &end);
    if (end == p || !__builtin_isfinite(v) || v <= 0.0) return 0;
    uint64_t m = 1;
    const char *u = end;
    unsigned char c0 = ascii_lower((unsigned char)*u);
    if (c0 == 'b') {
        u++;
    } else if (c0 == 'k' || c0 == 'm' || c0 == 'g' || c0 == 't') {
        if (c0 == 'k') m = 1ULL << 10;
        else if (c0 == 'm') m = 1ULL << 20;
        else if (c0 == 'g') m = 1ULL << 30;
        else m = 1ULL << 40;
        u++;
        unsigned char c1 = ascii_lower((unsigned char)*u);
        if (c1 == 'b') {
            u++;
        } else if (c1 == 'i') {
            u++;
            if (ascii_lower((unsigned char)*u) == 'b') u++;
        }
    }
    while (is_ascii_space((unsigned char)*u)) u++;
    if (*u != '\0') return 0;
    return scale_bytes(v, m);
}

static uint64_t parse_mb(const char *s) {
    if (!s) return 0;
    const char *p = s;
    while (is_ascii_space((unsigned char)*p)) p++;
    if (!*p) return 0;
    char *end;
    double v = strtod(p, &end);
    if (end == p || !__builtin_isfinite(v) || v <= 0.0) return 0;
    while (is_ascii_space((unsigned char)*end)) end++;
    if (*end != '\0') return 0;
    return scale_bytes(v, 1ULL << 20);
}

static int parse_pct_1_100(const char *s) {
    if (!s) return 0;
    const char *p = s;
    while (is_ascii_space((unsigned char)*p)) p++;
    if (*p < '0' || *p > '9') return 0;
    int val = 0;
    while (*p >= '0' && *p <= '9') {
        val = val * 10 + (*p - '0');
        if (val > 100) return 0;
        p++;
    }
    if (*p == '%') p++;
    while (is_ascii_space((unsigned char)*p)) p++;
    if (*p != '\0') return 0;
    return (val >= 1 && val <= 100) ? val : 0;
}

#if defined(__linux__)
struct elf_dl_syms {
    void *found_dlsym;
    void *found_dlvsym;
};

static uint32_t elf_gnu_hash(const char *s) {
    uint32_t h = 5381u;
    for (unsigned char c; (c = (unsigned char)*s++) != 0;) h = h * 33u + c;
    return h;
}

static uint32_t elf_sysv_hash(const char *s) {
    uint32_t h = 0, g = 0;
    for (unsigned char c; (c = (unsigned char)*s++) != 0;) {
        h = (h << 4) + c;
        g = h & 0xf0000000u;
        if (g) h ^= g >> 24;
        h &= ~g;
    }
    return h;
}

static uintptr_t elf_dyn_ptr(uintptr_t base, uintptr_t p) {
    return (p < base) ? (base + p) : p;
}

static void *elf_lookup_in_dso(uintptr_t base, const ElfW(Dyn) *dyn, const char *target) {
    const ElfW(Sym) *symtab = NULL;
    const char *strtab = NULL;
    const uint32_t *gnu_h = NULL;
    const uint32_t *sysv_h = NULL;
    const ElfW(Half) *versym = NULL;

    for (const ElfW(Dyn) *d = dyn; d->d_tag != DT_NULL; d++) {
        if (d->d_tag == DT_SYMTAB) symtab = (const ElfW(Sym) *)elf_dyn_ptr(base, d->d_un.d_ptr);
        else if (d->d_tag == DT_STRTAB) strtab = (const char *)elf_dyn_ptr(base, d->d_un.d_ptr);
        else if (d->d_tag == DT_GNU_HASH) gnu_h = (const uint32_t *)elf_dyn_ptr(base, d->d_un.d_ptr);
        else if (d->d_tag == DT_HASH) sysv_h = (const uint32_t *)elf_dyn_ptr(base, d->d_un.d_ptr);
        else if (d->d_tag == DT_VERSYM) versym = (const ElfW(Half) *)elf_dyn_ptr(base, d->d_un.d_ptr);
    }
    if (!symtab || !strtab) return NULL;

    void *fallback = NULL;
    if (gnu_h) {
        uint32_t nbuckets = gnu_h[0], symoffset = gnu_h[1], bloom_size = gnu_h[2];
        if (nbuckets > 0) {
            const ElfW(Addr) *bloom = (const ElfW(Addr) *)&gnu_h[4];
            const uint32_t *buckets = (const uint32_t *)&bloom[bloom_size];
            const uint32_t *chain = &buckets[nbuckets];
            uint32_t h = elf_gnu_hash(target);
            uint32_t idx = buckets[h % nbuckets];
            if (idx >= symoffset) {
                for (;; idx++) {
                    uint32_t ch = chain[idx - symoffset];
                    if (((ch ^ h) >> 1) == 0) {
                        const ElfW(Sym) *s = &symtab[idx];
                        unsigned st_type = (unsigned)(s->st_info & 0x0fu);
                        if (s->st_shndx != SHN_UNDEF && s->st_value != 0 &&
                            (st_type == STT_FUNC || st_type == STT_GNU_IFUNC) &&
                            !strcmp(strtab + s->st_name, target)) {
                            void *addr = (void *)(base + s->st_value);
                            if (st_type == STT_GNU_IFUNC) addr = ((void *(*)(void))addr)();
                            if (!versym || (versym[idx] & 0x8000u) == 0) return addr;
                            if (!fallback) fallback = addr;
                        }
                    }
                    if (ch & 1u) break;
                }
            }
        }
    }
    if (fallback) return fallback;
    if (sysv_h) {
        uint32_t nbuckets = sysv_h[0], nchains = sysv_h[1];
        if (nbuckets > 0) {
            const uint32_t *buckets = &sysv_h[2];
            const uint32_t *chains = &buckets[nbuckets];
            uint32_t h = elf_sysv_hash(target);
            for (uint32_t idx = buckets[h % nbuckets]; idx != 0 && idx < nchains; idx = chains[idx]) {
                const ElfW(Sym) *s = &symtab[idx];
                unsigned st_type = (unsigned)(s->st_info & 0x0fu);
                if (s->st_shndx != SHN_UNDEF && s->st_value != 0 &&
                    (st_type == STT_FUNC || st_type == STT_GNU_IFUNC) &&
                    !strcmp(strtab + s->st_name, target)) {
                    void *addr = (void *)(base + s->st_value);
                    if (st_type == STT_GNU_IFUNC) addr = ((void *(*)(void))addr)();
                    if (!versym || (versym[idx] & 0x8000u) == 0) return addr;
                    if (!fallback) fallback = addr;
                }
            }
        }
    }
    return fallback;
}

static int is_libc_or_libdl_name(const char *path) {
    if (!path || !*path) return 0;
    const char *slash = strrchr(path, '/');
    const char *base = slash ? slash + 1 : path;
    return !strncmp(base, "libc.so", 7) || !strncmp(base, "libdl.so", 8) ||
           !strncmp(base, "libc-", 5) || !strncmp(base, "libdl-", 6) ||
           !strncmp(base, "ld-musl-", 8);
}

static int resolve_dl_phdr_cb(struct dl_phdr_info *info, size_t size, void *data) {
    (void)size;
    struct elf_dl_syms *out = (struct elf_dl_syms *)data;
    uintptr_t self_addr = (uintptr_t)&vgpu_real_dlsym;
    const ElfW(Dyn) *dyn = NULL;
    for (int i = 0; i < info->dlpi_phnum; i++) {
        const ElfW(Phdr) *ph = &info->dlpi_phdr[i];
        if (ph->p_type == PT_LOAD) {
            uintptr_t lo = (uintptr_t)info->dlpi_addr + (uintptr_t)ph->p_vaddr;
            uintptr_t hi = lo + (uintptr_t)ph->p_memsz;
            if (self_addr >= lo && self_addr < hi) return 0;
        } else if (ph->p_type == PT_DYNAMIC) {
            dyn = (const ElfW(Dyn) *)((uintptr_t)info->dlpi_addr + (uintptr_t)ph->p_vaddr);
        }
    }
    if (!dyn || !is_libc_or_libdl_name(info->dlpi_name)) return 0;
    if (!out->found_dlsym) out->found_dlsym = elf_lookup_in_dso((uintptr_t)info->dlpi_addr, dyn, "dlsym");
    if (!out->found_dlvsym) out->found_dlvsym = elf_lookup_in_dso((uintptr_t)info->dlpi_addr, dyn, "dlvsym");
    return (out->found_dlsym && out->found_dlvsym) ? 1 : 0;
}

static void resolve_linux_dl_fns(void) {
    if (LOAD(vgpu_real_dlsym)) return;
    struct elf_dl_syms syms = {NULL, NULL};
    dl_iterate_phdr(resolve_dl_phdr_cb, &syms);
    if (syms.found_dlvsym) __atomic_store_n(&vgpu_real_dlvsym, syms.found_dlvsym, __ATOMIC_RELEASE);
    if (syms.found_dlsym) __atomic_store_n(&vgpu_real_dlsym, syms.found_dlsym, __ATOMIC_RELEASE);
}
#endif

static dlsym_t real_dlsym(void) {
#if defined(__APPLE__)
    return &dlsym;
#elif defined(__linux__)
    void *p = LOAD(vgpu_real_dlsym);
    if (!p) {
        resolve_linux_dl_fns();
        p = LOAD(vgpu_real_dlsym);
    }
    return (dlsym_t)p;
#else
    void *p = LOAD(vgpu_real_dlsym);
    if (!p) {
        static __thread int resolving;
        if (!resolving) {
            resolving = 1;
            p = dlsym(RTLD_NEXT, "dlsym");
            resolving = 0;
            __atomic_store_n(&vgpu_real_dlsym, p, __ATOMIC_RELEASE);
        }
    }
    return (dlsym_t)p;
#endif
}

#if defined(__linux__) && defined(__GLIBC__)
static dlvsym_t real_dlvsym(void) {
    void *p = LOAD(vgpu_real_dlvsym);
    if (!p) {
        resolve_linux_dl_fns();
        p = LOAD(vgpu_real_dlvsym);
    }
    return (dlvsym_t)p;
}
#endif

static void *libhandle(int nvml) {
    static void *h[2];
    void *x = LOAD(h[nvml]);
    if (x) return x;
    const char *so = nvml ? "libnvidia-ml.so.1" : "libcuda.so.1";
    x = dlopen(so, RTLD_NOW | RTLD_NOLOAD);
    if (!x) x = dlopen(so, RTLD_NOW | RTLD_GLOBAL);
    __atomic_store_n(&h[nvml], x, __ATOMIC_RELEASE);
    return x;
}

static int is_hook(void *p) {
    for (int i = 0; i < F_N; i++)
        if (p && F[i].hook == p) return 1;
    return 0;
}

static void *real(int i) {
    void *p = LOAD(F[i].real);
    if (p) return p;
    void *h = libhandle(F[i].name[0] == 'n');
    dlsym_t ds = real_dlsym();
    p = h && ds ? ds(h, F[i].name) : NULL;
    if (p && !is_hook(p)) __atomic_store_n(&F[i].real, p, __ATOMIC_RELEASE);
    return p;
}

static void set_real(int i, void *p) {
    if (!p || is_hook(p)) return;
    void *was = NULL;
    __atomic_compare_exchange_n(&F[i].real, &was, p, 0, __ATOMIC_ACQ_REL, __ATOMIC_ACQUIRE);
}

/* Shared container memory cap region (VGPU_SHARED) */
static int alive(int pid) { return pid > 0 && (kill(pid, 0) == 0 || errno != ESRCH); }

static int shared_path_ok(const char *path) {
    if (!path || path[0] != '/') return 0;
    const char *p = path;
    while (*p) {
        while (*p == '/') p++;
        const char *seg = p;
        while (*p && *p != '/') p++;
        if (p - seg == 2 && seg[0] == '.' && seg[1] == '.') return 0;
    }
    return 1;
}

static int alloc_file_zeroed(int fd, size_t len) {
#ifdef __linux__
    if (posix_fallocate(fd, 0, (off_t)len) != 0) return 0;
#endif
    if (lseek(fd, 0, SEEK_SET) != 0) return 0;
    unsigned char zero[4096];
    memset(zero, 0, sizeof zero);
    size_t done = 0;
    while (done < len) {
        size_t chunk = (len - done < sizeof zero) ? (len - done) : sizeof zero;
        ssize_t w = write(fd, zero, chunk);
        if (w < 0) {
            if (errno == EINTR) continue;
            return 0;
        }
        if (w == 0) return 0;
        done += (size_t)w;
    }
    return 1;
}

static void shared_open(const char *path) {
    if (!shared_path_ok(path)) return;
    const char *grp = getenv("VGPU_SHARED_GROUP");
    int group_ok = (grp && !strcmp(grp, "1"));
    mode_t mode = group_ok ? 0660 : 0600;
    int flags = O_RDWR | O_CREAT | O_CLOEXEC | O_NONBLOCK;
#ifdef O_NOFOLLOW
    flags |= O_NOFOLLOW;
#endif
    int fd = open(path, flags, mode);
    if (fd < 0) return;
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink > 1) {
        close(fd);
        return;
    }
    if (flock(fd, LOCK_EX) != 0) {
        close(fd);
        return;
    }
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink > 1) {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    uid_t euid = geteuid();
    int owner_match = (st.st_uid == euid);
    int group_match = (group_ok && st.st_gid == getegid() && ((st.st_mode & 0777) == 0660));
    if (!owner_match && !group_match) {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    int cur_fl = fcntl(fd, F_GETFL);
    if (cur_fl >= 0 && (cur_fl & O_NONBLOCK)) (void)fcntl(fd, F_SETFL, cur_fl & ~O_NONBLOCK);

    struct shreg *r = MAP_FAILED;
    if (st.st_size == 0) {
        if (owner_match && fchmod(fd, mode) != 0) {
            flock(fd, LOCK_UN);
            close(fd);
            return;
        }
        if (!alloc_file_zeroed(fd, sizeof(struct shreg))) {
            if (ftruncate(fd, 0) < 0) {}
            flock(fd, LOCK_UN);
            close(fd);
            return;
        }
        r = mmap(NULL, sizeof *r, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
        if (r == MAP_FAILED) {
            flock(fd, LOCK_UN);
            close(fd);
            return;
        }
        memset(r, 0, sizeof *r);
        r->nslot = NSLOT;
        __atomic_store_n(&r->magic, SHMAGIC, __ATOMIC_RELEASE);
    } else if (st.st_size == (off_t)sizeof(struct shreg)) {
        /* Verify magic and slot count before mutating metadata or bytes of an existing file. */
        r = mmap(NULL, sizeof *r, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
        if (r == MAP_FAILED) {
            flock(fd, LOCK_UN);
            close(fd);
            return;
        }
        if (LOAD(r->magic) != SHMAGIC || r->nslot != NSLOT) {
            munmap(r, sizeof *r);
            flock(fd, LOCK_UN);
            close(fd);
            return;
        }
        if (owner_match && (st.st_mode & 0777) != mode && fchmod(fd, mode) != 0) {
            munmap(r, sizeof *r);
            flock(fd, LOCK_UN);
            close(fd);
            return;
        }
    } else {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    flock(fd, LOCK_UN);
    snprintf(shr_saved_path, sizeof shr_saved_path, "%s", path);
    shr = r;
    shr_fd = fd;
}

/* Lock hierarchy matches atfork_prepare: shr_mu (+ flock) -> mu -> sm_mu.
 * Callers of sh_lock, vused, and take_room never hold mu or sm_mu.
 */
static int sh_lock(void) {
    pthread_mutex_lock(&shr_mu);
    for (;;) {
        if (flock(shr_fd, LOCK_EX) == 0) return 1;
        if (errno != EINTR) {
            pthread_mutex_unlock(&shr_mu);
            return 0;
        }
    }
}

static void sh_unlock(void) {
    (void)flock(shr_fd, LOCK_UN);
    pthread_mutex_unlock(&shr_mu);
}

static void record_shared_oom_locked(int me) {
    (void)__atomic_add_fetch(&shr->limit, 1, __ATOMIC_RELAXED);
    if (me >= 0 && me < NSLOT) {
        int cur_pad = __atomic_load_n(&shr->s[me].pad, __ATOMIC_RELAXED);
        if (cur_pad < 0) {
            __atomic_store_n(&shr->s[me].pad, 1, __ATOMIC_RELEASE);
        } else if (cur_pad < INT32_MAX) {
            __atomic_store_n(&shr->s[me].pad, cur_pad + 1, __ATOMIC_RELEASE);
        }
    }
}

static int my_slot(void) {
    int me = getpid();
    int cur_slot = __atomic_load_n(&shr_me, __ATOMIC_ACQUIRE);
    if (cur_slot >= 0 && LOAD(shr->s[cur_slot].pid) == me) return cur_slot;
    int slot = -1;
    for (int i = 0; i < NSLOT && slot < 0; i++)
        if (LOAD(shr->s[i].pid) == me) slot = i;
    for (int i = 0; i < NSLOT && slot < 0; i++)
        if (!alive(LOAD(shr->s[i].pid))) slot = i;
    if (slot >= 0) {
        __atomic_store_n(&shr->s[slot].pad, 0, __ATOMIC_RELEASE);
        for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&shr->s[slot].used[d], 0, __ATOMIC_RELEASE);
        __atomic_store_n(&shr->s[slot].pid, me, __ATOMIC_RELEASE);
    }
    __atomic_store_n(&shr_me, slot, __ATOMIC_RELEASE);
    return slot;
}

static uint64_t shared_sum(int dev, int reap) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    uint64_t s = 0;
    int me = getpid();
    for (int i = 0; i < NSLOT; i++) {
        struct shslot *slot = &shr->s[i];
        int pid = LOAD(slot->pid);
        if (!pid) continue;
        if (pid != me && !alive(pid)) {
            if (reap) {
                for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&slot->used[d], 0, __ATOMIC_RELEASE);
                __atomic_store_n(&slot->pad, 0, __ATOMIC_RELEASE);
                __atomic_store_n(&slot->pid, 0, __ATOMIC_RELEASE);
            }
            continue;
        }
        uint64_t used = LOAD(slot->used[dev]);
        /* A reporting reader can race with a writer reusing the slot. */
        if (reap || LOAD(slot->pid) == pid) s = add_u64_sat(s, used);
    }
    return s;
}

static void init(void);

static uint64_t vused(int dev) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    if (shr_required && !shr) return UINT64_MAX;
    if (!shr) return add_u64_sat(reserve_b, LOAD(used_b[dev]));
    uint64_t used = 0;
    if (sh_lock()) {
        used = shared_sum(dev, 1);
        sh_unlock();
    } else {
        used = shared_sum(dev, 0);
    }
    return add_u64_sat(reserve_b, used);
}

static int take_room(int dev, uint64_t n, const char *what) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    uint64_t lim = limit_for(dev);
    if (shr_required && !shr) {
        if (lim) {
            vlog(1, "%s of %llu MiB refused on device %d: required VGPU_SHARED ledger unavailable",
                 what, (unsigned long long)(n >> 20), dev);
            return 0;
        }
        return 1;
    }
    int ok = 1;
    if (shr) {
        if (!sh_lock()) {
            (void)__atomic_add_fetch(&shr->limit, 1, __ATOMIC_RELAXED);
            return 0;
        }
        int me = my_slot();
        if (me < 0) {
            ok = 0;
        } else {
            uint64_t cur_all = shared_sum(dev, 1);
            uint64_t me_cur = LOAD(shr->s[me].used[dev]);
            uint64_t with_res = 0, total_need = 0, me_next = 0;
            if (!add_u64_checked(reserve_b, cur_all, &with_res) ||
                !add_u64_checked(with_res, n, &total_need) ||
                !add_u64_checked(me_cur, n, &me_next) ||
                (lim && total_need > lim)) {
                ok = 0;
            } else {
                __atomic_fetch_add(&shr->s[me].used[dev], n, __ATOMIC_ACQ_REL);
            }
        }
        if (!ok) record_shared_oom_locked(me);
        sh_unlock();
    } else {
        uint64_t cur = LOAD(used_b[dev]);
        for (;;) {
            uint64_t with_res = 0, total_need = 0, next = 0;
            if (!add_u64_checked(reserve_b, cur, &with_res) ||
                !add_u64_checked(with_res, n, &total_need) ||
                !add_u64_checked(cur, n, &next) ||
                (lim && total_need > lim)) {
                ok = 0;
                break;
            }
            if (__atomic_compare_exchange_n(&used_b[dev], &cur, next, 1, __ATOMIC_ACQ_REL, __ATOMIC_RELAXED))
                break;
        }
    }
    if (!ok && log_lvl >= 1) {
        vlog(1, "%s of %llu MiB refused on device %d: %llu of %llu MiB used", what, (unsigned long long)(n >> 20), dev,
             (unsigned long long)(vused(dev) >> 20), (unsigned long long)(lim >> 20));
    }
    return ok;
}

static void give_room(int dev, uint64_t n) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    int slot = __atomic_load_n(&shr_me, __ATOMIC_ACQUIRE);
    if (shr && slot >= 0 && LOAD(shr->s[slot].pid) == getpid())
        sub_u64_atomic_clamp(&shr->s[slot].used[dev], n);
    else if (!shr && !shr_required)
        sub_u64_atomic_clamp(&used_b[dev], n);
}

static int cur_dev(void) {
    CUdevice d = 0;
    CUresult (*f)(CUdevice *) = real(F_cuCtxGetDevice);
    if (!f || f(&d) != CUDA_SUCCESS || d < 0 || d >= MAXDEV) d = 0;
    return d;
}

static int is_host_loc_type(int type) {
    return type == LOC_HOST || type == LOC_HOST_NUMA || type == LOC_HOST_NUMA_CURRENT;
}

static int resolve_mem_location(const int *loc, int *is_host) {
    if (is_host) *is_host = 0;
    if (!loc) return cur_dev();
    if (is_host_loc_type(loc[0])) {
        if (is_host) *is_host = 1;
        return 0;
    }
    if (loc[0] == LOC_DEVICE) {
        return (loc[1] >= 0 && loc[1] < MAXDEV) ? loc[1] : cur_dev();
    }
    CUdevice d = -1;
    CUresult (*f)(CUdevice *) = real(F_cuCtxGetDevice);
    if (f && f(&d) == CUDA_SUCCESS && d >= 0 && d < MAXDEV) return d;
    if (loc[1] >= 0 && loc[1] < MAXDEV) return loc[1];
    return 0;
}

/* Pre-allocated freelist pool avoids hot-path malloc/free overhead */
struct ent {
    uint64_t key, size, aux;
    uintptr_t owner;
    int dev, refs;
    unsigned char kind, flags;
    struct ent *next;
};

static struct ent *t_ptr[NB], *t_vmm[NB], *t_handle[NB], *t_map[NB], *t_pool[NB];
static struct ent *t_array[NB], *t_mipmap[NB], *t_arr_bind[NB], *t_ctx[NB], *t_ipc[NB];
static struct ent *t_graph[NB], *t_exec[NB], *t_group[NB];
static struct ent ent_pool[8192];
static struct ent *ent_free;
static int ent_pool_used;
static int heap_ents;
static uint64_t vmm_seq;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;

static __thread uintptr_t tls_cur_ctx;
static __thread uintptr_t tls_ctx_stack[16];
static __thread int tls_ctx_sp;

static inline struct ent *alloc_ent(void) {
    if (ent_free) { struct ent *e = ent_free; ent_free = e->next; return e; }
    if (ent_pool_used < 8192) return &ent_pool[ent_pool_used++];
    if (heap_ents >= MAX_HEAP_ENTS) return NULL;
    struct ent *e = malloc(sizeof(struct ent));
    if (e) heap_ents++;
    return e;
}

static inline void free_ent(struct ent *e) {
    if (e >= ent_pool && e < ent_pool + 8192) {
        e->next = ent_free;
        ent_free = e;
    } else {
        if (heap_ents > 0) heap_ents--;
        free(e);
    }
}

static unsigned hsh(uint64_t k) {
    k ^= k >> 33;
    k *= 0xff51afd7ed558ccdULL;
    k ^= k >> 33;
    return (unsigned)(k % NB);
}

static struct ent *find(struct ent **t, uint64_t k) {
    for (struct ent *e = t[hsh(k)]; e; e = e->next)
        if (e->key == k) return e;
    return NULL;
}

static struct ent *put_owned(struct ent **t, uint64_t k, uint64_t size, int dev, uint64_t aux,
                             unsigned char kind, uintptr_t owner) {
    struct ent *e = alloc_ent();
    if (!e) return NULL;
    *e = (struct ent){k, size, aux, owner, dev, 1, kind, 0, NULL};
    unsigned b = hsh(k);
    e->next = t[b];
    t[b] = e;
    return e;
}

static struct ent *put(struct ent **t, uint64_t k, uint64_t size, int dev, uint64_t aux) {
    return put_owned(t, k, size, dev, aux, OWN_PRIMARY, 0);
}

static int drop(struct ent **t, uint64_t k, struct ent *out) {
    for (struct ent **pp = &t[hsh(k)]; *pp; pp = &(*pp)->next)
        if ((*pp)->key == k) {
            struct ent *e = *pp;
            *pp = e->next;
            if (out) *out = *e;
            free_ent(e);
            return 1;
        }
    return 0;
}

static int is_explicit_ctx_locked(uintptr_t ctx_val) {
    return ctx_val != 0 && find(t_ctx, (uint64_t)ctx_val) != NULL;
}

static void cur_ctx_owner(unsigned char *kind_out, uintptr_t *owner_out) {
    uintptr_t cand = 0;
    CUresult (*get_cur)(CUcontext *) = real(F_cuCtxGetCurrent);
    if (get_cur) {
        CUcontext cur = NULL;
        if (get_cur(&cur) == CUDA_SUCCESS) cand = (uintptr_t)cur;
    } else {
        cand = tls_cur_ctx;
    }
    unsigned char k = OWN_PRIMARY;
    uintptr_t ow = 0;
    if (cand) {
        pthread_mutex_lock(&mu);
        if (is_explicit_ctx_locked(cand)) {
            k = OWN_CTX;
            ow = cand;
        }
        pthread_mutex_unlock(&mu);
    }
    *kind_out = k;
    *owner_out = ow;
}

#define NEED(IDX) if (!real(IDX)) return CUDA_ERROR_NOT_INITIALIZED

typedef CUresult (*alloc_v1_fn)(CUdeviceptr_v1 *, unsigned int);
typedef CUresult (*alloc_fn)(CUdeviceptr *, size_t);
typedef CUresult (*free_v1_fn)(CUdeviceptr_v1);
typedef CUresult (*free_fn)(CUdeviceptr);
typedef CUresult (*pitch_v1_fn)(CUdeviceptr_v1 *, unsigned int *, unsigned int, unsigned int, unsigned int);
typedef CUresult (*pitch_fn)(CUdeviceptr *, size_t *, size_t, size_t, unsigned int);
typedef CUresult (*managed_fn)(CUdeviceptr *, size_t, unsigned int);
typedef CUresult (*async_fn)(CUdeviceptr *, size_t, CUstream);
typedef CUresult (*freeasync_fn)(CUdeviceptr, CUstream);
typedef CUresult (*pool_fn)(CUdeviceptr *, size_t, CUpool, CUstream);

static int rollback_ptr_free(CUdeviceptr ptr, int use_v1, CUstream stream, int is_async) {
    if (!ptr) return 1;
    if (is_async && real(F_cuMemFreeAsync)) {
        return ((freeasync_fn)real(F_cuMemFreeAsync))(ptr, stream) == CUDA_SUCCESS;
    }
    if (use_v1 && ptr <= UINT32_MAX && real(F_cuMemFree)) {
        return ((free_v1_fn)real(F_cuMemFree))((CUdeviceptr_v1)ptr) == CUDA_SUCCESS;
    }
    if (real(F_cuMemFree_v2)) {
        return ((free_fn)real(F_cuMemFree_v2))(ptr) == CUDA_SUCCESS;
    }
    if (ptr <= UINT32_MAX && real(F_cuMemFree)) {
        return ((free_v1_fn)real(F_cuMemFree))((CUdeviceptr_v1)ptr) == CUDA_SUCCESS;
    }
    return 0;
}

static CUresult record_ptr_or_rollback(CUdeviceptr ptr, uint64_t charged, int dev, unsigned char kind,
                                       uintptr_t owner, int use_v1, CUstream stream, int is_async) {
    pthread_mutex_lock(&mu);
    struct ent *e = put_owned(t_ptr, (uint64_t)ptr, charged, dev, 0, kind, owner);
    pthread_mutex_unlock(&mu);
    if (e) return CUDA_SUCCESS;
    if (rollback_ptr_free(ptr, use_v1, stream, is_async) && charged) give_room(dev, charged);
    return CUDA_ERROR_OUT_OF_MEMORY;
}

VIS CUresult cuMemAlloc(CUdeviceptr_v1 *p, unsigned int n) {
    init(); NEED(F_cuMemAlloc);
    int dev = cur_dev();
    uint64_t ch = charge_size((uint64_t)n);
    if (ch && !take_room(dev, ch, "cuMemAlloc")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((alloc_v1_fn)real(F_cuMemAlloc))(p, n);
    if (r != CUDA_SUCCESS) { if (ch) give_room(dev, ch); return r; }
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    cur_ctx_owner(&kind, &owner);
    return record_ptr_or_rollback(p ? (CUdeviceptr)(*p) : 0, ch, dev, kind, owner, 1, NULL, 0);
}

VIS CUresult cuMemAlloc_v2(CUdeviceptr *p, size_t n) {
    init(); NEED(F_cuMemAlloc_v2);
    int dev = cur_dev();
    uint64_t ch = charge_size((uint64_t)n);
    if (ch && !take_room(dev, ch, "cuMemAlloc_v2")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((alloc_fn)real(F_cuMemAlloc_v2))(p, n);
    if (r != CUDA_SUCCESS) { if (ch) give_room(dev, ch); return r; }
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    cur_ctx_owner(&kind, &owner);
    return record_ptr_or_rollback(p ? *p : 0, ch, dev, kind, owner, 0, NULL, 0);
}

VIS CUresult cuMemAllocManaged(CUdeviceptr *p, size_t n, unsigned int flags) {
    init(); NEED(F_cuMemAllocManaged);
    int dev = cur_dev();
    uint64_t ch = charge_size((uint64_t)n);
    if (ch && !take_room(dev, ch, "cuMemAllocManaged")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((managed_fn)real(F_cuMemAllocManaged))(p, n, flags);
    if (r != CUDA_SUCCESS) { if (ch) give_room(dev, ch); return r; }
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    cur_ctx_owner(&kind, &owner);
    return record_ptr_or_rollback(p ? *p : 0, ch, dev, kind, owner, 0, NULL, 0);
}

static CUresult stream_device_and_owner(CUstream stream, CUdevice *dev, unsigned char *kind_out, uintptr_t *owner_out) {
    *kind_out = OWN_PRIMARY;
    *owner_out = 0;
    CUresult (*ctx_device)(CUdevice *) = real(F_cuCtxGetDevice);
    if (!ctx_device) return CUDA_ERROR_NOT_INITIALIZED;
    /* NULL, CU_STREAM_LEGACY and CU_STREAM_PER_THREAD use the caller's context. */
    if ((uintptr_t)stream <= 2) {
        CUresult r = ctx_device(dev);
        if (r == CUDA_SUCCESS) cur_ctx_owner(kind_out, owner_out);
        return r;
    }

    CUresult (*get_ctx)(CUstream, CUcontext *) = real(F_cuStreamGetCtx);
    CUresult (*get_ctx_v2)(CUstream, CUcontext *, void **) = real(F_cuStreamGetCtx_v2);
    CUcontext s_ctx = NULL;
    void *green_ctx = NULL;
    int have_s_ctx = 0;
    if (get_ctx_v2 && get_ctx_v2(stream, &s_ctx, &green_ctx) == CUDA_SUCCESS) {
        if (!s_ctx && green_ctx) {
            CUresult (*from_green)(CUcontext *, void *) = real(F_cuCtxFromGreenCtx);
            if (from_green && from_green(&s_ctx, green_ctx) == CUDA_SUCCESS) have_s_ctx = (s_ctx != NULL);
        } else {
            have_s_ctx = (s_ctx != NULL);
        }
    } else if (get_ctx && get_ctx(stream, &s_ctx) == CUDA_SUCCESS) {
        have_s_ctx = (s_ctx != NULL);
    }

    if (have_s_ctx) {
        pthread_mutex_lock(&mu);
        if (is_explicit_ctx_locked((uintptr_t)s_ctx)) {
            *kind_out = OWN_CTX;
            *owner_out = (uintptr_t)s_ctx;
        }
        pthread_mutex_unlock(&mu);
    }

    CUresult (*get_device)(CUstream, CUdevice *) = real(F_cuStreamGetDevice);
    if (get_device) return get_device(stream, dev);

    CUresult (*push)(CUcontext) = real(F_cuCtxPushCurrent_v2);
    if (!push) push = real(F_cuCtxPushCurrent);
    CUresult (*pop)(CUcontext *) = real(F_cuCtxPopCurrent_v2);
    if (!pop) pop = real(F_cuCtxPopCurrent);
    if ((!get_ctx && !get_ctx_v2) || !push || !pop) return CUDA_ERROR_NOT_INITIALIZED;

    if (!have_s_ctx) {
        CUresult r = get_ctx_v2 ? get_ctx_v2(stream, &s_ctx, &green_ctx) : get_ctx(stream, &s_ctx);
        if (r != CUDA_SUCCESS) return r;
        if (!s_ctx && green_ctx) {
            CUresult (*from_green)(CUcontext *, void *) = real(F_cuCtxFromGreenCtx);
            if (!from_green) return CUDA_ERROR_NOT_INITIALIZED;
            r = from_green(&s_ctx, green_ctx);
            if (r != CUDA_SUCCESS) return r;
        }
    }
    CUresult r = push(s_ctx);
    if (r != CUDA_SUCCESS) return r;
    r = ctx_device(dev);
    CUresult restored = pop(&s_ctx);
    return restored == CUDA_SUCCESS ? r : restored;
}

static void remember_pool(CUpool pool, CUdevice dev, int explicit_pool) {
    pthread_mutex_lock(&mu);
    struct ent *entry = find(t_pool, (uintptr_t)pool);
    if (entry) {
        entry->dev = dev;
        if (explicit_pool) entry->aux = 1;
    } else {
        (void)put(t_pool, (uintptr_t)pool, 0, dev, explicit_pool ? 1ULL : 0ULL);
    }
    pthread_mutex_unlock(&mu);
}

static void drop_owned_entries_locked(struct ent **tbl, int match_dev, CUdevice dev,
                                      unsigned char kind, uintptr_t owner, int is_array_tbl);

VIS CUresult cuMemPoolCreate(CUpool *pool, const void *props) {
    init(); NEED(F_cuMemPoolCreate);
    CUresult (*create)(CUpool *, const void *) = real(F_cuMemPoolCreate);
    CUresult r = create(pool, props);
    if (r == CUDA_SUCCESS && pool && props) {
        /* CUmemPoolProps starts with two enums and a CUmemLocation. */
        int location[2];
        memcpy(location, (const char *)props + 2 * sizeof(int), sizeof location);
        int is_host = 0;
        int dev = resolve_mem_location(location, &is_host);
        if (!is_host) remember_pool(*pool, dev, 1);
    }
    return r;
}

VIS CUresult cuMemPoolDestroy(CUpool pool) {
    init(); NEED(F_cuMemPoolDestroy);
    CUresult (*destroy)(CUpool) = real(F_cuMemPoolDestroy);
    CUresult r = destroy(pool);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        /* The driver keeps a destroyed pool's memory until its last allocation is freed, so each
         * allocation stays charged until then. */
        drop(t_pool, (uintptr_t)pool, NULL);
        pthread_mutex_unlock(&mu);
    }
    return r;
}

static CUresult get_device_pool(int idx, CUpool *pool, CUdevice dev) {
    init(); NEED(idx);
    CUresult (*get)(CUpool *, CUdevice) = real(idx);
    CUresult r = get(pool, dev);
    if (r == CUDA_SUCCESS && pool) remember_pool(*pool, dev, 0);
    return r;
}

VIS CUresult cuDeviceGetDefaultMemPool(CUpool *pool, CUdevice dev) {
    return get_device_pool(F_cuDeviceGetDefaultMemPool, pool, dev);
}

VIS CUresult cuDeviceGetMemPool(CUpool *pool, CUdevice dev) {
    return get_device_pool(F_cuDeviceGetMemPool, pool, dev);
}

static CUresult get_location_pool(int idx, CUpool *pool, int *location, int type) {
    init(); NEED(idx);
    CUresult (*get)(CUpool *, int *, int) = real(idx);
    CUresult r = get(pool, location, type);
    if (r == CUDA_SUCCESS && pool && location) {
        int is_host = 0;
        int dev = resolve_mem_location(location, &is_host);
        if (!is_host) remember_pool(*pool, dev, 0);
    }
    return r;
}

VIS CUresult cuMemGetDefaultMemPool(CUpool *pool, int *location, int type) {
    return get_location_pool(F_cuMemGetDefaultMemPool, pool, location, type);
}

VIS CUresult cuMemGetMemPool(CUpool *pool, int *location, int type) {
    return get_location_pool(F_cuMemGetMemPool, pool, location, type);
}

static int pool_device_and_owner(CUpool pool, CUdevice *dev, int *is_explicit) {
    *is_explicit = 0;
    pthread_mutex_lock(&mu);
    struct ent *entry = find(t_pool, (uintptr_t)pool);
    int known = entry != NULL;
    if (known) {
        *dev = entry->dev;
        *is_explicit = (entry->aux != 0);
    }
    pthread_mutex_unlock(&mu);
    if (known) return 1;

    /* Newer drivers can identify pools obtained outside the interposed APIs. */
    int type = 0, id = 0;
    CUresult (*get_attr)(CUpool, int, void *) = real(F_cuMemPoolGetAttribute);
    if (!get_attr || get_attr(pool, POOL_ATTR_LOCATION_TYPE, &type) != CUDA_SUCCESS || is_host_loc_type(type))
        return 0;
    if (get_attr(pool, POOL_ATTR_LOCATION_ID, &id) != CUDA_SUCCESS) return 0;
    if (type == LOC_DEVICE && id >= 0 && id < MAXDEV) {
        *dev = id;
    } else {
        int loc[2] = {type, id};
        int is_host = 0;
        *dev = resolve_mem_location(loc, &is_host);
        if (is_host) return 0;
    }
    return 1;
}

static CUresult async_alloc_common(int idx, CUpool pool, CUstream s, size_t n, CUdeviceptr *p) {
    init(); NEED(idx);
    CUdevice device = 0;
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    int is_explicit_pool = 0;
    if (pool && pool_device_and_owner(pool, &device, &is_explicit_pool)) {
        if (is_explicit_pool) {
            kind = OWN_POOL;
            owner = (uintptr_t)pool;
        } else {
            cur_ctx_owner(&kind, &owner);
        }
    } else {
        CUresult sr = stream_device_and_owner(s, &device, &kind, &owner);
        if (sr != CUDA_SUCCESS) return sr;
    }
    /* cuCtxDestroy does not free stream-ordered allocations, so it must not refund them either. */
    if (kind == OWN_CTX) {
        kind = OWN_ASYNC;
        owner = 0;
    }
    uint64_t ch = charge_size((uint64_t)n);
    if (ch && !take_room(device, ch, F[idx].name)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = pool ? ((pool_fn)real(idx))(p, n, pool, s) : ((async_fn)real(idx))(p, n, s);
    if (r != CUDA_SUCCESS) {
        if (ch) give_room(device, ch);
        return r;
    }
    return record_ptr_or_rollback(p ? *p : 0, ch, device, kind, owner, 0, s, 1);
}

VIS CUresult cuMemAllocAsync(CUdeviceptr *p, size_t n, CUstream s) {
    return async_alloc_common(F_cuMemAllocAsync, NULL, s, n, p);
}
VIS CUresult cuMemAllocAsync_ptsz(CUdeviceptr *p, size_t n, CUstream s) {
    return async_alloc_common(F_cuMemAllocAsync_ptsz, NULL, s, n, p);
}
VIS CUresult cuMemAllocFromPoolAsync(CUdeviceptr *p, size_t n, CUpool pool, CUstream s) {
    return async_alloc_common(F_cuMemAllocFromPoolAsync, pool, s, n, p);
}
VIS CUresult cuMemAllocFromPoolAsync_ptsz(CUdeviceptr *p, size_t n, CUpool pool, CUstream s) {
    return async_alloc_common(F_cuMemAllocFromPoolAsync_ptsz, pool, s, n, p);
}

VIS CUresult cuMemAllocPitch(CUdeviceptr_v1 *p, unsigned int *pitch, unsigned int w, unsigned int h, unsigned int elem) {
    init(); NEED(F_cuMemAllocPitch);
    int dev = cur_dev();
    uint64_t w_padded = 0, guess = 0;
    if (!add_u64_checked((uint64_t)w, 511ULL, &w_padded)) return CUDA_ERROR_OUT_OF_MEMORY;
    uint64_t aligned_w = w_padded & ~511ULL;
    if (!mul_u64_checked(aligned_w, (uint64_t)h, &guess)) return CUDA_ERROR_OUT_OF_MEMORY;
    uint64_t guess_ch = charge_size(guess);
    if (guess_ch && !take_room(dev, guess_ch, "cuMemAllocPitch")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((pitch_v1_fn)real(F_cuMemAllocPitch))(p, pitch, w, h, elem);
    if (r != CUDA_SUCCESS) { if (guess_ch) give_room(dev, guess_ch); return r; }
    uint64_t raw_n = 0;
    if (!pitch || !mul_u64_checked((uint64_t)*pitch, (uint64_t)h, &raw_n)) {
        if (p && rollback_ptr_free((CUdeviceptr)(*p), 1, NULL, 0) && guess_ch) give_room(dev, guess_ch);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    uint64_t n = charge_size(raw_n);
    if (n > guess_ch && !take_room(dev, n - guess_ch, "cuMemAllocPitch")) {
        if (p && rollback_ptr_free((CUdeviceptr)(*p), 1, NULL, 0) && guess_ch) give_room(dev, guess_ch);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    if (n < guess_ch) give_room(dev, guess_ch - n);
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    cur_ctx_owner(&kind, &owner);
    return record_ptr_or_rollback(p ? (CUdeviceptr)(*p) : 0, n, dev, kind, owner, 1, NULL, 0);
}

VIS CUresult cuMemAllocPitch_v2(CUdeviceptr *p, size_t *pitch, size_t w, size_t h, unsigned int elem) {
    init(); NEED(F_cuMemAllocPitch_v2);
    int dev = cur_dev();
    uint64_t w_padded = 0, guess = 0;
    if (!add_u64_checked((uint64_t)w, 511ULL, &w_padded)) return CUDA_ERROR_OUT_OF_MEMORY;
    uint64_t aligned_w = w_padded & ~511ULL;
    if (!mul_u64_checked(aligned_w, (uint64_t)h, &guess)) return CUDA_ERROR_OUT_OF_MEMORY;
    uint64_t guess_ch = charge_size(guess);
    if (guess_ch && !take_room(dev, guess_ch, "cuMemAllocPitch_v2")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((pitch_fn)real(F_cuMemAllocPitch_v2))(p, pitch, w, h, elem);
    if (r != CUDA_SUCCESS) { if (guess_ch) give_room(dev, guess_ch); return r; }
    uint64_t raw_n = 0;
    if (!pitch || !mul_u64_checked((uint64_t)*pitch, (uint64_t)h, &raw_n)) {
        if (p && rollback_ptr_free(*p, 0, NULL, 0) && guess_ch) give_room(dev, guess_ch);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    uint64_t n = charge_size(raw_n);
    if (n > guess_ch && !take_room(dev, n - guess_ch, "cuMemAllocPitch_v2")) {
        if (p && rollback_ptr_free(*p, 0, NULL, 0) && guess_ch) give_room(dev, guess_ch);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    if (n < guess_ch) give_room(dev, guess_ch - n);
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    cur_ctx_owner(&kind, &owner);
    return record_ptr_or_rollback(p ? *p : 0, n, dev, kind, owner, 0, NULL, 0);
}

static CUresult free_common(int idx, CUdeviceptr p, CUstream s) {
    init(); NEED(idx);
    struct ent e;
    pthread_mutex_lock(&mu);
    int had = p && drop(t_ptr, p, &e);
    pthread_mutex_unlock(&mu);
    CUresult r;
    if (idx == F_cuMemFree) r = ((free_v1_fn)real(idx))((CUdeviceptr_v1)p);
    else if (idx == F_cuMemFree_v2) r = ((free_fn)real(idx))(p);
    else r = ((freeasync_fn)real(idx))(p, s);
    if (r != CUDA_SUCCESS && had) {
        pthread_mutex_lock(&mu);
        (void)put_owned(t_ptr, p, e.size, e.dev, e.aux, e.kind, e.owner);
        pthread_mutex_unlock(&mu);
    } else if (had && e.size) {
        give_room(e.dev, e.size);
    }
    return r;
}
VIS CUresult cuMemFree(CUdeviceptr_v1 p) { return free_common(F_cuMemFree, (CUdeviceptr)p, NULL); }
VIS CUresult cuMemFree_v2(CUdeviceptr p) { return free_common(F_cuMemFree_v2, p, NULL); }
VIS CUresult cuMemFreeAsync(CUdeviceptr p, CUstream s) { return free_common(F_cuMemFreeAsync, p, s); }
VIS CUresult cuMemFreeAsync_ptsz(CUdeviceptr p, CUstream s) { return free_common(F_cuMemFreeAsync_ptsz, p, s); }

/* CUDA VMM backing allocations, shareable OS handles, partial VA unmaps, and legacy IPC */
typedef CUresult (*create_fn)(CUmemHandle *, size_t, const void *, unsigned long long);
typedef CUresult (*release_fn)(CUmemHandle);
typedef CUresult (*map_fn)(CUdeviceptr, size_t, size_t, CUmemHandle, unsigned long long);
typedef CUresult (*unmap_fn)(CUdeviceptr, size_t);
typedef CUresult (*retain_fn)(CUmemHandle *, void *);
typedef CUresult (*export_sh_fn)(void *, CUmemHandle, int, unsigned long long);
typedef CUresult (*import_sh_fn)(CUmemHandle *, void *, int);
typedef CUresult (*get_alloc_prop_fn)(void *, CUmemHandle);
typedef CUresult (*ipc_open_fn)(CUdeviceptr *, CUipcMemHandle, unsigned int);
typedef CUresult (*ipc_close_fn)(CUdeviceptr);
typedef CUresult (*addr_range_v2_fn)(CUdeviceptr *, size_t *, CUdeviceptr);
typedef CUresult (*addr_range_v1_fn)(CUdeviceptr_v1 *, unsigned int *, CUdeviceptr_v1);

static void vmm_unref_locked(uint64_t bid) {
    if (!bid) return;
    struct ent *b = find(t_vmm, bid);
    if (b && --b->refs <= 0) {
        struct ent out;
        drop(t_vmm, bid, &out);
        if (out.size) give_room(out.dev, out.size);
    }
}

VIS CUresult cuMemCreate(CUmemHandle *h, size_t n, const void *prop, unsigned long long flags) {
    init(); NEED(F_cuMemCreate);
    const int *loc = prop ? (const int *)((const char *)prop + 8) : NULL;
    int is_host = 0;
    int dev = resolve_mem_location(loc, &is_host);
    if (is_host) return ((create_fn)real(F_cuMemCreate))(h, n, prop, flags);
    if (!take_room(dev, n, "cuMemCreate")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((create_fn)real(F_cuMemCreate))(h, n, prop, flags);
    if (r != CUDA_SUCCESS) { give_room(dev, n); return r; }
    if (!h) { give_room(dev, n); return CUDA_ERROR_OUT_OF_MEMORY; }
    pthread_mutex_lock(&mu);
    uint64_t bid = ++vmm_seq;
    struct ent *b = put(t_vmm, bid, n, dev, 0);
    struct ent *he = b ? put(t_handle, *h, 0, dev, bid) : NULL;
    if (!he && b) drop(t_vmm, bid, NULL);
    pthread_mutex_unlock(&mu);
    if (!he) {
        if (real(F_cuMemRelease) && ((release_fn)real(F_cuMemRelease))(*h) == CUDA_SUCCESS)
            give_room(dev, n);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    return r;
}

VIS CUresult cuMemRelease(CUmemHandle h) {
    init(); NEED(F_cuMemRelease);
    CUresult r = ((release_fn)real(F_cuMemRelease))(h);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        struct ent *he = find(t_handle, h);
        if (he) {
            uint64_t bid = he->aux;
            if (--he->refs <= 0) drop(t_handle, h, NULL);
            vmm_unref_locked(bid);
        }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuMemExportToShareableHandle(void *sh, CUmemHandle h, int htype, unsigned long long flags) {
    init(); NEED(F_cuMemExportToShareableHandle);
    CUresult r = ((export_sh_fn)real(F_cuMemExportToShareableHandle))(sh, h, htype, flags);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        struct ent *he = find(t_handle, h);
        if (he) {
            struct ent *b = find(t_vmm, he->aux);
            if (b && !(b->flags & VMM_EXPORTED)) {
                b->flags |= VMM_EXPORTED;
                /* Pin an irrevocable export reference while the OS descriptor can outlive cuMemRelease. */
                b->refs++;
            }
        }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuMemImportFromShareableHandle(CUmemHandle *h, void *os_handle, int htype) {
    init(); NEED(F_cuMemImportFromShareableHandle);
    CUresult r = ((import_sh_fn)real(F_cuMemImportFromShareableHandle))(h, os_handle, htype);
    if (r != CUDA_SUCCESS || !h) return r;

    int is_host = 0;
    int dev = cur_dev();
    get_alloc_prop_fn get_prop = real(F_cuMemGetAllocationPropertiesFromHandle);
    if (get_prop) {
        unsigned char prop_buf[128];
        memset(prop_buf, 0, sizeof prop_buf);
        if (get_prop(prop_buf, *h) == CUDA_SUCCESS) {
            int loc[2];
            memcpy(loc, prop_buf + 8, sizeof loc);
            dev = resolve_mem_location(loc, &is_host);
        }
    }
    if (is_host) return CUDA_SUCCESS;

    int fail_ent = 0;
    pthread_mutex_lock(&mu);
    struct ent *existing = find(t_handle, *h);
    if (existing) {
        struct ent *b = find(t_vmm, existing->aux);
        existing->refs++;
        if (b) b->refs++;
    } else {
        uint64_t bid = ++vmm_seq;
        struct ent *b = put(t_vmm, bid, 0, dev, 0);
        if (b) b->flags |= VMM_IMPORTED_UNCHARGED;
        struct ent *he = b ? put(t_handle, *h, 0, dev, bid) : NULL;
        if (!he) {
            if (b) drop(t_vmm, bid, NULL);
            fail_ent = 1;
        }
    }
    pthread_mutex_unlock(&mu);

    if (fail_ent) {
        if (real(F_cuMemRelease)) (void)((release_fn)real(F_cuMemRelease))(*h);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    return CUDA_SUCCESS;
}

VIS CUresult cuMemMap(CUdeviceptr p, size_t n, size_t off, CUmemHandle h, unsigned long long flags) {
    init(); NEED(F_cuMemMap);
    uint64_t span_end = 0;
    if (!add_u64_checked((uint64_t)off, (uint64_t)n, &span_end)) return CUDA_ERROR_OUT_OF_MEMORY;

    uint64_t bid = 0, pre_charge = 0;
    int b_dev = 0, is_imported = 0;
    pthread_mutex_lock(&mu);
    struct ent *he = find(t_handle, h);
    if (he) {
        bid = he->aux;
        struct ent *b = find(t_vmm, bid);
        if (b && (b->flags & VMM_IMPORTED_UNCHARGED)) {
            is_imported = 1;
            b_dev = b->dev;
            if (span_end > b->size) pre_charge = span_end - b->size;
        }
    }
    pthread_mutex_unlock(&mu);

    if (is_imported && pre_charge && !take_room(b_dev, pre_charge, "cuMemImportFromShareableHandle"))
        return CUDA_ERROR_OUT_OF_MEMORY;

    CUresult r = ((map_fn)real(F_cuMemMap))(p, n, off, h, flags);
    if (r != CUDA_SUCCESS) {
        if (pre_charge) give_room(b_dev, pre_charge);
        return r;
    }

    if (bid) {
        uint64_t refund = 0;
        int map_ent_failed = 0;
        pthread_mutex_lock(&mu);
        struct ent *b = find(t_vmm, bid);
        if (b) {
            if (pre_charge) {
                uint64_t needed = (span_end > b->size) ? (span_end - b->size) : 0;
                if (needed >= pre_charge) {
                    b->size += pre_charge;
                } else {
                    b->size += needed;
                    refund = pre_charge - needed;
                }
            }
            struct ent *me = put(t_map, p, n, b->dev, bid);
            if (me) {
                b->refs++;
            } else {
                map_ent_failed = 1;
            }
        } else {
            refund = pre_charge;
        }
        pthread_mutex_unlock(&mu);
        if (refund) give_room(b_dev, refund);
        if (map_ent_failed) {
            if (real(F_cuMemUnmap) && ((unmap_fn)real(F_cuMemUnmap))(p, n) == CUDA_SUCCESS) {
                pthread_mutex_lock(&mu);
                struct ent *b2 = find(t_vmm, bid);
                if (b2 && pre_charge && b2->size >= pre_charge) {
                    b2->size -= pre_charge;
                    give_room(b_dev, pre_charge);
                }
                pthread_mutex_unlock(&mu);
            } else {
                /* Keep backing pinned if rollback unmap is unavailable. */
                pthread_mutex_lock(&mu);
                struct ent *b2 = find(t_vmm, bid);
                if (b2) b2->refs++;
                pthread_mutex_unlock(&mu);
            }
            return CUDA_ERROR_OUT_OF_MEMORY;
        }
    }
    return r;
}

VIS CUresult cuMemUnmap(CUdeviceptr p, size_t n) {
    init(); NEED(F_cuMemUnmap);
    CUresult r = ((unmap_fn)real(F_cuMemUnmap))(p, n);
    if (r == CUDA_SUCCESS && n > 0) {
        uint64_t u0 = (uint64_t)p, n_u64 = (uint64_t)n;
        uint64_t u1 = (UINT64_MAX - u0 < n_u64) ? UINT64_MAX : u0 + n_u64;
        pthread_mutex_lock(&mu);
        /* Fast path: exact contiguous full-interval unmaps in O(k) hash lookups. */
        uint64_t a = u0;
        while (a < u1) {
            struct ent *cur = find(t_map, a);
            if (!cur || !cur->size || cur->size > u1 - a) break;
            struct ent m;
            drop(t_map, a, &m);
            vmm_unref_locked(m.aux);
            if (UINT64_MAX - a < m.size) { a = u1; break; }
            a += m.size;
        }
        /* General interval trim/split path for partial sub-range unmaps or address gaps. */
        if (a < u1) {
            struct ent *reinsert = NULL;
            for (int b = 0; b < NB; b++) {
                for (struct ent **pp = &t_map[b]; *pp;) {
                    struct ent *e = *pp;
                    uint64_t m0 = e->key;
                    uint64_t m1 = add_u64_sat(m0, e->size);
                    if (e->size == 0 || m1 <= a || m0 >= u1) {
                        pp = &e->next;
                        continue;
                    }
                    if (a <= m0 && u1 >= m1) {
                        /* Fully covered interval: unmap removes this mapping reference. */
                        *pp = e->next;
                        vmm_unref_locked(e->aux);
                        free_ent(e);
                    } else if (m0 < a && m1 <= u1) {
                        /* Right tail unmapped: [m0, a) remains mapped on the same key bucket. */
                        e->size = a - m0;
                        pp = &e->next;
                    } else if (a <= m0 && m1 > u1) {
                        /* Left prefix unmapped: move surviving [u1, m1) to bucket hsh(u1). */
                        *pp = e->next;
                        e->key = u1;
                        e->size = m1 - u1;
                        e->next = reinsert;
                        reinsert = e;
                    } else {
                        /* Middle hole punched: keep [m0, a) in place and split [u1, m1) with +1 backing ref. */
                        e->size = a - m0;
                        struct ent *vb = find(t_vmm, e->aux);
                        struct ent *right = alloc_ent();
                        if (right) {
                            *right = (struct ent){u1, m1 - u1, e->aux, 0, e->dev, 1, OWN_PRIMARY, 0, reinsert};
                            reinsert = right;
                            if (vb) vb->refs++;
                        } else if (vb) {
                            vb->refs++;
                        }
                        pp = &e->next;
                    }
                }
            }
            while (reinsert) {
                struct ent *e = reinsert;
                reinsert = e->next;
                unsigned bk = hsh(e->key);
                e->next = t_map[bk];
                t_map[bk] = e;
            }
        }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

static uint64_t find_bid_for_va_locked(uint64_t addr) {
    for (int b = 0; b < NB; b++) {
        for (struct ent *e = t_map[b]; e; e = e->next) {
            uint64_t end = add_u64_sat(e->key, e->size);
            if (addr >= e->key && addr < end) return e->aux;
        }
    }
    return 0;
}

VIS CUresult cuMemRetainAllocationHandle(CUmemHandle *h, void *addr) {
    init(); NEED(F_cuMemRetainAllocationHandle);
    CUresult r = ((retain_fn)real(F_cuMemRetainAllocationHandle))(h, addr);
    if (r == CUDA_SUCCESS && h) {
        pthread_mutex_lock(&mu);
        struct ent *he = find(t_handle, *h);
        if (he) {
            he->refs++;
            struct ent *b = find(t_vmm, he->aux);
            if (b) b->refs++;
        } else {
            uint64_t bid = find_bid_for_va_locked((uint64_t)(uintptr_t)addr);
            struct ent *b = bid ? find(t_vmm, bid) : NULL;
            if (b) {
                if (put(t_handle, *h, 0, b->dev, bid)) b->refs++;
                else b->refs++; /* Fail-closed pin if handle node allocation fails. */
            }
        }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

static uint64_t query_ipc_range_size(CUdeviceptr dptr) {
    addr_range_v2_fn range2 = real(F_cuMemGetAddressRange_v2);
    if (range2) {
        CUdeviceptr base = 0;
        size_t sz = 0;
        if (range2(&base, &sz, dptr) == CUDA_SUCCESS && sz > 0) return (uint64_t)sz;
    }
    addr_range_v1_fn range1 = real(F_cuMemGetAddressRange);
    if (range1 && dptr <= UINT32_MAX) {
        CUdeviceptr_v1 base = 0;
        unsigned int sz = 0;
        if (range1(&base, &sz, (CUdeviceptr_v1)dptr) == CUDA_SUCCESS && sz > 0) return (uint64_t)sz;
    }
    return 0;
}

static CUresult ipc_open_common(int idx, CUdeviceptr *pdptr, CUipcMemHandle handle, unsigned int flags) {
    init(); NEED(idx);
    CUresult r = ((ipc_open_fn)real(idx))(pdptr, handle, flags);
    if (r != CUDA_SUCCESS || !pdptr || !*pdptr) return r;

    pthread_mutex_lock(&mu);
    struct ent *existing = find(t_ipc, *pdptr);
    if (existing) {
        existing->refs++;
        pthread_mutex_unlock(&mu);
        return CUDA_SUCCESS;
    }
    pthread_mutex_unlock(&mu);

    int dev = cur_dev();
    uint64_t sz = query_ipc_range_size(*pdptr);
    uint64_t ch = sz ? charge_size(sz) : MIN_PTR_SLAB;
    if (!take_room(dev, ch, F[idx].name)) {
        if (real(F_cuIpcCloseMemHandle)) (void)((ipc_close_fn)real(F_cuIpcCloseMemHandle))(*pdptr);
        *pdptr = 0;
        return CUDA_ERROR_OUT_OF_MEMORY;
    }

    int ent_ok = 0;
    pthread_mutex_lock(&mu);
    struct ent *dup = find(t_ipc, *pdptr);
    if (dup) {
        dup->refs++;
        ent_ok = 2;
    } else if (put(t_ipc, *pdptr, ch, dev, 0)) {
        ent_ok = 1;
    }
    pthread_mutex_unlock(&mu);

    if (ent_ok == 2) {
        give_room(dev, ch);
    } else if (ent_ok == 0) {
        if (real(F_cuIpcCloseMemHandle) &&
            ((ipc_close_fn)real(F_cuIpcCloseMemHandle))(*pdptr) == CUDA_SUCCESS) {
            give_room(dev, ch);
        }
        *pdptr = 0;
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    return CUDA_SUCCESS;
}

VIS CUresult cuIpcOpenMemHandle(CUdeviceptr *pdptr, CUipcMemHandle handle, unsigned int flags) {
    return ipc_open_common(F_cuIpcOpenMemHandle, pdptr, handle, flags);
}

VIS CUresult cuIpcOpenMemHandle_v2(CUdeviceptr *pdptr, CUipcMemHandle handle, unsigned int flags) {
    return ipc_open_common(F_cuIpcOpenMemHandle_v2, pdptr, handle, flags);
}

VIS CUresult cuIpcCloseMemHandle(CUdeviceptr dptr) {
    init(); NEED(F_cuIpcCloseMemHandle);
    CUresult r = ((ipc_close_fn)real(F_cuIpcCloseMemHandle))(dptr);
    if (r == CUDA_SUCCESS && dptr) {
        uint64_t refund = 0;
        int dev = 0;
        pthread_mutex_lock(&mu);
        struct ent *e = find(t_ipc, dptr);
        if (e && --e->refs <= 0) {
            struct ent out;
            drop(t_ipc, dptr, &out);
            refund = out.size;
            dev = out.dev;
        }
        pthread_mutex_unlock(&mu);
        if (refund) give_room(dev, refund);
    }
    return r;
}

/* CUDA 2D/3D arrays, mipmapped arrays, and sparse array tile bindings */
#define ARRAY_LAYERED 0x01u
#define ARRAY_CUBEMAP 0x04u
#define ARRAY_SPARSE 0x40u
#define ARRAY_DEFERRED 0x80u
#define ARRAY_HUGE (1ULL << 62)

static int is_planar_420_fmt(unsigned fmt) {
    return fmt == 0xb0 || fmt == 0x9f || fmt == 0xa1 || fmt == 0x53 || fmt == 0x54 || fmt == 0x59 || fmt == 0x5a;
}

static uint64_t array_block_bytes(unsigned fmt, unsigned channels, unsigned *edge) {
    *edge = 1;
    uint64_t ch = channels ? (uint64_t)channels : 1ULL;
    switch (fmt) {
    case 0x01: case 0x08: case 0x0d: case 0x0e: return ch;                          /* int8 / uint8 / fp8 */
    case 0x02: case 0x09: case 0x10: case 0x11: return 2ULL * ch;                   /* int16 / uint16 / fp16 / bf16 */
    case 0x03: case 0x0a: case 0x20: return 4ULL * ch;                              /* int32 / uint32 / fp32 */
    case 0x04: case 0x0b: case 0x40: return 8ULL * ch;                              /* int64 / uint64 / fp64 */
    case 0xc0: case 0xc6: return ch;                                                /* (u|s)norm8x1 */
    case 0xc1: case 0xc7: return ch >= 2 ? ch : 2ULL;                               /* (u|s)norm8x2 */
    case 0xc2: case 0xc8: return ch >= 4 ? ch : 4ULL;                               /* (u|s)norm8x4 */
    case 0xc3: case 0xc9: return 2ULL * ch;                                         /* (u|s)norm16x1 */
    case 0xc4: case 0xca: return 2ULL * (ch >= 2 ? ch : 2ULL);                      /* (u|s)norm16x2 */
    case 0xc5: case 0xcb: return 2ULL * (ch >= 4 ? ch : 4ULL);                      /* (u|s)norm16x4 */
    case 0x50: case 0x52: case 0xa8: case 0xa9: return 4ULL;                        /* 101010_2 / packed444 / AYUV / Y410 */
    case 0x51: case 0x55: case 0x5b: case 0xa2: case 0xa5: return 2ULL;             /* 8-bit 4:2:2 packed/semiplanar/planar */
    case 0x56: case 0x5c: case 0xa3: case 0xa4: case 0xa6: case 0xa7: return 4ULL;  /* 10/16-bit 4:2:2 */
    case 0x57: case 0x5d: case 0xb2: case 0xb4: return 3ULL;                        /* 8-bit 4:4:4 planar/semiplanar */
    case 0x58: case 0x5e: case 0xb3: case 0xb5: return 6ULL;                        /* 10/16-bit 4:4:4 planar/semiplanar */
    case 0xb1: return 8ULL;                                                         /* Y416 4-ch 16-bit packed */
    case 0xb0: case 0x53: case 0x59: case 0xbc: return 1ULL;                        /* NV12 / 8-bit 4:2:0 luma + Y8 */
    case 0x9f: case 0xa1: case 0x54: case 0x5a: case 0xb6: case 0xbd: return 2ULL;  /* P010/P016/16-bit 4:2:0 luma + Y16 */
    case 0x91: case 0x92: case 0x97: case 0x98: *edge = 4; return 8ULL;             /* BC1, BC4 (4x4 -> 8B) */
    case 0x93: case 0x94: case 0x95: case 0x96: case 0x99: case 0x9a:
    case 0x9b: case 0x9c: case 0x9d: case 0x9e: *edge = 4; return 16ULL;            /* BC2/3/5/6H/7 (4x4 -> 16B) */
    default: return 16ULL * ch;                                                     /* Conservative fallback, never 0 */
    }
}

static uint64_t encode_array_meta(const arr3d_desc *d) {
    if (!d) return (1ULL << 32) | 16ULL;
    unsigned edge = 1;
    uint64_t unit = array_block_bytes(d->format, d->channels, &edge);
    return ((uint64_t)edge << 32) | (unit & 0xffffffffULL);
}

static uint64_t calc_array_bytes(const arr3d_desc *d, unsigned levels) {
    if (!d || !d->width || (d->flags & (ARRAY_SPARSE | ARRAY_DEFERRED))) return 0;
    unsigned edge = 1;
    uint64_t unit = array_block_bytes(d->format, d->channels, &edge);
    if (!unit) return 0;
    size_t w = d->width, h = d->height ? d->height : 1, z = d->depth ? d->depth : 1;
    int layered = (d->flags & (ARRAY_LAYERED | ARRAY_CUBEMAP)) != 0;
    size_t span = w > h ? w : h;
    if (!layered && z > span) span = z;
    unsigned max_lv = 1;
    while (span >>= 1) max_lv++;
    if (!levels) levels = 1;
    if (levels > max_lv) levels = max_lv;
    uint64_t total = 0;
    int planar_420 = is_planar_420_fmt(d->format);
    for (unsigned l = 0; l < levels; l++) {
        uint64_t lw = (w >> l) ? (w >> l) : 1;
        uint64_t lh = (h >> l) ? (h >> l) : 1;
        uint64_t lz = layered ? z : ((z >> l) ? (z >> l) : 1);
        lw = lw / edge + (lw % edge != 0);
        lh = lh / edge + (lh % edge != 0);
        uint64_t n = 0;
        if (__builtin_mul_overflow(lw, lh, &n) || __builtin_mul_overflow(n, lz, &n) ||
            __builtin_mul_overflow(n, unit, &n) || n > ARRAY_HUGE || total > ARRAY_HUGE - n)
            return ARRAY_HUGE;
        if (planar_420) {
            uint64_t chroma = (n + 1ULL) / 2ULL;
            if (total > ARRAY_HUGE - n - chroma) return ARRAY_HUGE;
            n += chroma;
        }
        total += n;
    }
    return total;
}

typedef CUresult (*arr_v1_fn)(CUarr *, const arr_desc_v1 *);
typedef CUresult (*arr_fn)(CUarr *, const arr_desc *);
typedef CUresult (*arr3d_v1_fn)(CUarr *, const arr3d_desc_v1 *);
typedef CUresult (*arr3d_fn)(CUarr *, const arr3d_desc *);
typedef CUresult (*mipmap_fn)(CUarr *, const arr3d_desc *, unsigned int);
typedef CUresult (*arr_free_fn)(CUarr);
typedef CUresult (*map_array_fn)(CUarrayMapInfo *, unsigned int, CUstream);

static CUresult record_array_or_rollback(struct ent **tbl, CUarr h, uint64_t bytes, int dev,
                                         uint64_t meta, int destroy_idx) {
    unsigned char kind = OWN_PRIMARY;
    uintptr_t owner = 0;
    cur_ctx_owner(&kind, &owner);
    pthread_mutex_lock(&mu);
    struct ent *e = put_owned(tbl, (uint64_t)(uintptr_t)h, bytes, dev, meta, kind, owner);
    pthread_mutex_unlock(&mu);
    if (e) return CUDA_SUCCESS;
    if (h && real(destroy_idx) && ((arr_free_fn)real(destroy_idx))(h) == CUDA_SUCCESS && bytes)
        give_room(dev, bytes);
    return CUDA_ERROR_OUT_OF_MEMORY;
}

VIS CUresult cuArrayCreate(CUarr *h, const arr_desc_v1 *d) {
    init(); NEED(F_cuArrayCreate);
    if (!h) return ((arr_v1_fn)real(F_cuArrayCreate))(h, d);
    arr3d_desc full = {0};
    if (d) full = (arr3d_desc){d->width, d->height, 0, d->format, d->channels, 0};
    int dev = cur_dev();
    uint64_t n = calc_array_bytes(&full, 1);
    if (n && !take_room(dev, n, "cuArrayCreate")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((arr_v1_fn)real(F_cuArrayCreate))(h, d);
    if (r != CUDA_SUCCESS) { if (n) give_room(dev, n); return r; }
    return record_array_or_rollback(t_array, *h, n, dev, encode_array_meta(&full), F_cuArrayDestroy);
}

VIS CUresult cuArrayCreate_v2(CUarr *h, const arr_desc *d) {
    init(); NEED(F_cuArrayCreate_v2);
    if (!h) return ((arr_fn)real(F_cuArrayCreate_v2))(h, d);
    arr3d_desc full = {0};
    if (d) full = (arr3d_desc){d->width, d->height, 0, d->format, d->channels, 0};
    int dev = cur_dev();
    uint64_t n = calc_array_bytes(&full, 1);
    if (n && !take_room(dev, n, "cuArrayCreate_v2")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((arr_fn)real(F_cuArrayCreate_v2))(h, d);
    if (r != CUDA_SUCCESS) { if (n) give_room(dev, n); return r; }
    return record_array_or_rollback(t_array, *h, n, dev, encode_array_meta(&full), F_cuArrayDestroy);
}

VIS CUresult cuArray3DCreate(CUarr *h, const arr3d_desc_v1 *d) {
    init(); NEED(F_cuArray3DCreate);
    if (!h) return ((arr3d_v1_fn)real(F_cuArray3DCreate))(h, d);
    arr3d_desc full = {0};
    if (d) full = (arr3d_desc){d->width, d->height, d->depth, d->format, d->channels, d->flags};
    int dev = cur_dev();
    uint64_t n = calc_array_bytes(&full, 1);
    if (n && !take_room(dev, n, "cuArray3DCreate")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((arr3d_v1_fn)real(F_cuArray3DCreate))(h, d);
    if (r != CUDA_SUCCESS) { if (n) give_room(dev, n); return r; }
    return record_array_or_rollback(t_array, *h, n, dev, encode_array_meta(&full), F_cuArrayDestroy);
}

VIS CUresult cuArray3DCreate_v2(CUarr *h, const arr3d_desc *d) {
    init(); NEED(F_cuArray3DCreate_v2);
    if (!h) return ((arr3d_fn)real(F_cuArray3DCreate_v2))(h, d);
    int dev = cur_dev();
    uint64_t n = calc_array_bytes(d, 1);
    if (n && !take_room(dev, n, "cuArray3DCreate_v2")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((arr3d_fn)real(F_cuArray3DCreate_v2))(h, d);
    if (r != CUDA_SUCCESS) { if (n) give_room(dev, n); return r; }
    return record_array_or_rollback(t_array, *h, n, dev, encode_array_meta(d), F_cuArrayDestroy);
}

VIS CUresult cuMipmappedArrayCreate(CUarr *h, const arr3d_desc *d, unsigned int levels) {
    init(); NEED(F_cuMipmappedArrayCreate);
    if (!h) return ((mipmap_fn)real(F_cuMipmappedArrayCreate))(h, d, levels);
    int dev = cur_dev();
    uint64_t n = calc_array_bytes(d, levels);
    if (n && !take_room(dev, n, "cuMipmappedArrayCreate")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((mipmap_fn)real(F_cuMipmappedArrayCreate))(h, d, levels);
    if (r != CUDA_SUCCESS) { if (n) give_room(dev, n); return r; }
    return record_array_or_rollback(t_mipmap, *h, n, dev, encode_array_meta(d), F_cuMipmappedArrayDestroy);
}

static uint64_t mix64(uint64_t h, uint64_t v) {
    h ^= v + 0x9e3779b97f4a7c15ULL + (h << 6) + (h >> 2);
    h ^= h >> 30;
    h *= 0xbf58476d1ce4e5b9ULL;
    h ^= h >> 27;
    return h;
}

static uint64_t sparse_subres_key(const CUarrayMapInfo *m) {
    uintptr_t res = (uintptr_t)m->resource.array;
    uint64_t h = mix64(0xcbf29ce484222325ULL, (uint64_t)res);
    h = mix64(h, (uint64_t)(unsigned int)m->resourceType);
    h = mix64(h, (uint64_t)(unsigned int)m->subresourceType);
    if (m->subresourceType == SUBRES_MIPTAIL) {
        h = mix64(h, m->subresource.miptail.layer);
        h = mix64(h, m->subresource.miptail.offset);
    } else {
        h = mix64(h, m->subresource.sparseLevel.level);
        h = mix64(h, m->subresource.sparseLevel.layer);
        h = mix64(h, m->subresource.sparseLevel.offsetX);
        h = mix64(h, m->subresource.sparseLevel.offsetY);
        h = mix64(h, m->subresource.sparseLevel.offsetZ);
    }
    return h ? h : 1ULL;
}

static uint64_t sparse_subres_bytes_locked(const CUarrayMapInfo *m) {
    if (m->subresourceType == SUBRES_MIPTAIL) {
        return m->subresource.miptail.size ? m->subresource.miptail.size : 1ULL;
    }
    uint64_t rk = (uint64_t)(uintptr_t)m->resource.array;
    struct ent *ae = find(t_array, rk);
    if (!ae) ae = find(t_mipmap, rk);
    uint64_t edge = ae ? (ae->aux >> 32) : 1ULL;
    uint64_t unit = ae ? (ae->aux & 0xffffffffULL) : 16ULL;
    if (!edge) edge = 1ULL;
    if (!unit) unit = 16ULL;
    uint64_t ew = m->subresource.sparseLevel.extentWidth ? m->subresource.sparseLevel.extentWidth : 1ULL;
    uint64_t eh = m->subresource.sparseLevel.extentHeight ? m->subresource.sparseLevel.extentHeight : 1ULL;
    uint64_t ed = m->subresource.sparseLevel.extentDepth ? m->subresource.sparseLevel.extentDepth : 1ULL;
    ew = ew / edge + (ew % edge != 0);
    eh = eh / edge + (eh % edge != 0);
    uint64_t out = 0;
    if (!mul_u64_checked(ew, eh, &out) || !mul_u64_checked(out, ed, &out) || !mul_u64_checked(out, unit, &out))
        return ARRAY_HUGE;
    return out ? out : 1ULL;
}

static void drop_array_bindings_locked(uintptr_t arr) {
    if (!arr) return;
    for (int b = 0; b < NB; b++) {
        for (struct ent **pp = &t_arr_bind[b]; *pp;) {
            struct ent *e = *pp;
            if (e->owner != arr) { pp = &e->next; continue; }
            *pp = e->next;
            vmm_unref_locked(e->aux);
            free_ent(e);
        }
    }
}

static CUresult map_array_common(int idx, CUarrayMapInfo *list, unsigned int count, CUstream stream) {
    init(); NEED(idx);
    if (!list || count == 0) return ((map_array_fn)real(idx))(list, count, stream);

    /* Pre-charge any uncharged imported VMM handles before invoking the driver. */
    uint64_t pre_charged[MAXDEV];
    memset(pre_charged, 0, sizeof pre_charged);
    for (unsigned int i = 0; i < count; i++) {
        if (list[i].memOperationType != MEM_OP_MAP) continue;
        uint64_t delta = 0;
        int b_dev = 0;
        int overflow = 0;
        pthread_mutex_lock(&mu);
        struct ent *he = find(t_handle, list[i].memHandle.memHandle);
        struct ent *b = he ? find(t_vmm, he->aux) : NULL;
        if (b && (b->flags & VMM_IMPORTED_UNCHARGED)) {
            uint64_t ext = sparse_subres_bytes_locked(&list[i]);
            uint64_t need_end = 0;
            if (!add_u64_checked((uint64_t)list[i].offset, ext, &need_end)) {
                overflow = 1;
            } else {
                uint64_t cur_promised = add_u64_sat(b->size, pre_charged[b->dev < MAXDEV && b->dev >= 0 ? b->dev : 0]);
                if (need_end > cur_promised) delta = need_end - cur_promised;
                b_dev = (b->dev >= 0 && b->dev < MAXDEV) ? b->dev : 0;
            }
        }
        pthread_mutex_unlock(&mu);
        if (overflow || (delta && !take_room(b_dev, delta, F[idx].name))) {
            for (int d = 0; d < MAXDEV; d++)
                if (pre_charged[d]) give_room(d, pre_charged[d]);
            return CUDA_ERROR_OUT_OF_MEMORY;
        }
        pre_charged[b_dev] += delta;
    }

    CUresult r = ((map_array_fn)real(idx))(list, count, stream);
    if (r != CUDA_SUCCESS) {
        for (int d = 0; d < MAXDEV; d++)
            if (pre_charged[d]) give_room(d, pre_charged[d]);
        return r;
    }

    uint64_t used_pre[MAXDEV];
    memset(used_pre, 0, sizeof used_pre);

    pthread_mutex_lock(&mu);
    for (unsigned int i = 0; i < count; i++) {
        uintptr_t arr = (uintptr_t)list[i].resource.array;
        if (!arr) continue;
        uint64_t sk = sparse_subres_key(&list[i]);
        uint64_t ext = sparse_subres_bytes_locked(&list[i]);
        if (list[i].memOperationType == MEM_OP_MAP) {
            struct ent *he = find(t_handle, list[i].memHandle.memHandle);
            struct ent *b = he ? find(t_vmm, he->aux) : NULL;
            if (!b) continue;
            if (b->flags & VMM_IMPORTED_UNCHARGED) {
                uint64_t need_end = add_u64_sat((uint64_t)list[i].offset, ext);
                int bd = (b->dev >= 0 && b->dev < MAXDEV) ? b->dev : 0;
                if (need_end > b->size) {
                    uint64_t grow = need_end - b->size;
                    uint64_t avail = pre_charged[bd] - used_pre[bd];
                    if (grow > avail) grow = avail;
                    b->size += grow;
                    used_pre[bd] += grow;
                }
            }
            /* Replace existing subresource binding if remapped, else add a new binding entry. */
            struct ent *be = NULL;
            for (struct ent *cur = t_arr_bind[hsh(sk)]; cur; cur = cur->next) {
                if (cur->key == sk && cur->owner == arr) { be = cur; break; }
            }
            if (be) {
                uint64_t old_bid = be->aux;
                be->aux = he->aux;
                be->size = ext;
                b->refs++;
                vmm_unref_locked(old_bid);
            } else {
                if (put_owned(t_arr_bind, sk, ext, b->dev, he->aux, OWN_PRIMARY, arr))
                    b->refs++;
                else
                    b->refs++; /* Fail-closed pin when binding table node cannot be allocated. */
            }
        } else if (list[i].memOperationType == MEM_OP_UNMAP) {
            unsigned bk = hsh(sk);
            for (struct ent **pp = &t_arr_bind[bk]; *pp; pp = &(*pp)->next) {
                struct ent *cur = *pp;
                if (cur->key == sk && cur->owner == arr) {
                    if (ext >= cur->size) {
                        uint64_t old_bid = cur->aux;
                        *pp = cur->next;
                        free_ent(cur);
                        vmm_unref_locked(old_bid);
                    } else {
                        cur->size -= ext;
                    }
                    break;
                }
            }
        }
    }
    pthread_mutex_unlock(&mu);

    for (int d = 0; d < MAXDEV; d++)
        if (pre_charged[d] > used_pre[d]) give_room(d, pre_charged[d] - used_pre[d]);
    return CUDA_SUCCESS;
}

VIS CUresult cuMemMapArrayAsync(CUarrayMapInfo *list, unsigned int count, CUstream stream) {
    return map_array_common(F_cuMemMapArrayAsync, list, count, stream);
}

VIS CUresult cuMemMapArrayAsync_ptsz(CUarrayMapInfo *list, unsigned int count, CUstream stream) {
    return map_array_common(F_cuMemMapArrayAsync_ptsz, list, count, stream);
}

static CUresult destroy_array_common(int idx, struct ent **tbl, CUarr h) {
    init(); NEED(idx);
    struct ent e;
    pthread_mutex_lock(&mu);
    int had = h && drop(tbl, (uint64_t)(uintptr_t)h, &e);
    pthread_mutex_unlock(&mu);
    CUresult r = ((arr_free_fn)real(idx))(h);
    if (r != CUDA_SUCCESS && had) {
        pthread_mutex_lock(&mu);
        (void)put_owned(tbl, (uint64_t)(uintptr_t)h, e.size, e.dev, e.aux, e.kind, e.owner);
        pthread_mutex_unlock(&mu);
    } else if (r == CUDA_SUCCESS) {
        if (had && e.size) give_room(e.dev, e.size);
        if (h) {
            pthread_mutex_lock(&mu);
            drop_array_bindings_locked((uintptr_t)h);
            pthread_mutex_unlock(&mu);
        }
    }
    return r;
}

VIS CUresult cuArrayDestroy(CUarr h) { return destroy_array_common(F_cuArrayDestroy, t_array, h); }
VIS CUresult cuMipmappedArrayDestroy(CUarr h) { return destroy_array_common(F_cuMipmappedArrayDestroy, t_mipmap, h); }

/* CUDA Graph memory. A graph's allocations back every executable graph instantiated from it, and those stay
 * launchable after cuGraphDestroy. So the allocations belong to a group, which the graph and each of its
 * executables hold a reference to, and are refunded when the last of them is destroyed. */
typedef CUresult (*graph_alloc_node_fn)(CUgraphNode *, CUgraph, const CUgraphNode *, size_t,
                                        CUDA_MEM_ALLOC_NODE_PARAMS *);
typedef CUresult (*graph_node_v1_fn)(CUgraphNode *, CUgraph, const CUgraphNode *, size_t, CUgraphNodeParams *);
typedef CUresult (*graph_node_fn)(CUgraphNode *, CUgraph, const CUgraphNode *, const void *, size_t,
                                  CUgraphNodeParams *);
typedef CUresult (*graph_inst_v1_fn)(CUgraphExec *, CUgraph, CUgraphNode *, char *, size_t);
typedef CUresult (*graph_inst_fn)(CUgraphExec *, CUgraph, unsigned long long);
typedef CUresult (*graph_inst_params_fn)(CUgraphExec *, CUgraph, void *);
typedef CUresult (*graph_destroy_fn)(CUgraph);
typedef CUresult (*graph_trim_fn)(CUdevice);

/* The group of a graph, created on first use. 0 if the tables are full. */
static uint64_t graph_group_locked(CUgraph graph) {
    struct ent *g = find(t_graph, (uintptr_t)graph);
    if (g) return g->aux;
    uint64_t id = ++vmm_seq;
    if (!put(t_group, id, 0, 0, 0)) return 0;
    if (!put(t_graph, (uintptr_t)graph, 0, 0, id)) {
        drop(t_group, id, NULL);
        return 0;
    }
    return id;
}

static void graph_group_unref_locked(uint64_t id) {
    struct ent *g = find(t_group, id);
    if (!g || --g->refs > 0) return;
    drop(t_group, id, NULL);
    drop_owned_entries_locked(t_ptr, 0, 0, OWN_GRAPH, (uintptr_t)id, 0);
}

/* A child graph with allocations is moved into its parent, which then destroys it. */
static void graph_adopt_child_locked(CUgraph parent, CUgraph child) {
    struct ent *c = find(t_graph, (uintptr_t)child);
    if (!c) return;
    uint64_t from = c->aux, to = graph_group_locked(parent);
    if (!to) return; /* the child's allocations stay charged */
    for (int b = 0; b < NB; b++)
        for (struct ent *e = t_ptr[b]; e; e = e->next)
            if (e->kind == OWN_GRAPH && e->owner == (uintptr_t)from) e->owner = (uintptr_t)to;
    drop(t_graph, (uintptr_t)child, NULL);
    graph_group_unref_locked(from);
}

static CUresult graph_node_call(int idx, CUgraphNode *node, CUgraph graph, const CUgraphNode *deps,
                                const void *dep_data, size_t ndeps, void *params) {
    if (idx == F_cuGraphAddMemAllocNode) return ((graph_alloc_node_fn)real(idx))(node, graph, deps, ndeps, params);
    if (idx == F_cuGraphAddNode) return ((graph_node_v1_fn)real(idx))(node, graph, deps, ndeps, params);
    return ((graph_node_fn)real(idx))(node, graph, deps, dep_data, ndeps, params);
}

/* params is what the driver gets, alloc the allocation described inside it. */
static CUresult graph_add_alloc(int idx, CUgraphNode *node, CUgraph graph, const CUgraphNode *deps,
                                const void *dep_data, size_t ndeps, void *params,
                                CUDA_MEM_ALLOC_NODE_PARAMS *alloc) {
    int loc[2] = {alloc->poolProps.locType, alloc->poolProps.locId};
    int is_host = 0;
    int dev = resolve_mem_location(loc, &is_host);
    if (is_host) return graph_node_call(idx, node, graph, deps, dep_data, ndeps, params);

    uint64_t ch = charge_size((uint64_t)alloc->bytesize);
    if (ch && !take_room(dev, ch, F[idx].name)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = graph_node_call(idx, node, graph, deps, dep_data, ndeps, params);
    if (r != CUDA_SUCCESS) {
        if (ch) give_room(dev, ch);
        return r;
    }
    pthread_mutex_lock(&mu);
    uint64_t group = graph_group_locked(graph);
    struct ent *e = group ? put_owned(t_ptr, (uint64_t)alloc->dptr, ch, dev, 0, OWN_GRAPH, (uintptr_t)group) : NULL;
    pthread_mutex_unlock(&mu);
    if (!e) {
        if (rollback_ptr_free(alloc->dptr, 0, NULL, 0) && ch) give_room(dev, ch);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    return CUDA_SUCCESS;
}

VIS CUresult cuGraphAddMemAllocNode(CUgraphNode *node, CUgraph graph, const CUgraphNode *deps,
                                    size_t ndeps, CUDA_MEM_ALLOC_NODE_PARAMS *params) {
    const int idx = F_cuGraphAddMemAllocNode;
    init(); NEED(idx);
    if (!params) return graph_node_call(idx, node, graph, deps, NULL, ndeps, params);
    return graph_add_alloc(idx, node, graph, deps, NULL, ndeps, params, params);
}

static CUresult graph_add_node(int idx, CUgraphNode *node, CUgraph graph, const CUgraphNode *deps,
                               const void *dep_data, size_t ndeps, CUgraphNodeParams *params) {
    init(); NEED(idx);
    if (params && params->type == GRAPH_NODE_MEM_ALLOC)
        return graph_add_alloc(idx, node, graph, deps, dep_data, ndeps, params, &params->u.alloc);
    /* Read before the call: the driver may write to params. */
    CUgraph moved = NULL;
    if (params && params->type == GRAPH_NODE_CHILD && params->u.child.ownership == GRAPH_CHILD_MOVED)
        moved = params->u.child.graph;
    CUresult r = graph_node_call(idx, node, graph, deps, dep_data, ndeps, params);
    if (r == CUDA_SUCCESS && moved) {
        pthread_mutex_lock(&mu);
        graph_adopt_child_locked(graph, moved);
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuGraphAddNode(CUgraphNode *node, CUgraph graph, const CUgraphNode *deps, size_t ndeps,
                            CUgraphNodeParams *params) {
    return graph_add_node(F_cuGraphAddNode, node, graph, deps, NULL, ndeps, params);
}
VIS CUresult cuGraphAddNode_v2(CUgraphNode *node, CUgraph graph, const CUgraphNode *deps, const void *dep_data,
                               size_t ndeps, CUgraphNodeParams *params) {
    return graph_add_node(F_cuGraphAddNode_v2, node, graph, deps, dep_data, ndeps, params);
}
VIS CUresult cuGraphAddNode_v3(CUgraphNode *node, CUgraph graph, const CUgraphNode *deps, const void *dep_data,
                               size_t ndeps, CUgraphNodeParams *params) {
    return graph_add_node(F_cuGraphAddNode_v3, node, graph, deps, dep_data, ndeps, params);
}

static CUresult graph_instantiated(CUresult r, CUgraphExec *exec, CUgraph graph) {
    if (r != CUDA_SUCCESS || !exec) return r;
    pthread_mutex_lock(&mu);
    struct ent *g = find(t_graph, (uintptr_t)graph);
    struct ent *group = g ? find(t_group, g->aux) : NULL;
    if (group) {
        group->refs++; /* kept even if the next line fails: the memory then stays charged */
        (void)put(t_exec, (uintptr_t)*exec, 0, 0, group->key);
    }
    pthread_mutex_unlock(&mu);
    return r;
}

VIS CUresult cuGraphInstantiate(CUgraphExec *exec, CUgraph graph, CUgraphNode *err, char *log, size_t len) {
    init(); NEED(F_cuGraphInstantiate);
    return graph_instantiated(((graph_inst_v1_fn)real(F_cuGraphInstantiate))(exec, graph, err, log, len), exec, graph);
}
VIS CUresult cuGraphInstantiate_v2(CUgraphExec *exec, CUgraph graph, CUgraphNode *err, char *log, size_t len) {
    init(); NEED(F_cuGraphInstantiate_v2);
    return graph_instantiated(((graph_inst_v1_fn)real(F_cuGraphInstantiate_v2))(exec, graph, err, log, len), exec, graph);
}
VIS CUresult cuGraphInstantiateWithFlags(CUgraphExec *exec, CUgraph graph, unsigned long long flags) {
    init(); NEED(F_cuGraphInstantiateWithFlags);
    return graph_instantiated(((graph_inst_fn)real(F_cuGraphInstantiateWithFlags))(exec, graph, flags), exec, graph);
}
VIS CUresult cuGraphInstantiateWithParams(CUgraphExec *exec, CUgraph graph, void *params) {
    init(); NEED(F_cuGraphInstantiateWithParams);
    return graph_instantiated(((graph_inst_params_fn)real(F_cuGraphInstantiateWithParams))(exec, graph, params), exec, graph);
}
VIS CUresult cuGraphInstantiateWithParams_ptsz(CUgraphExec *exec, CUgraph graph, void *params) {
    init(); NEED(F_cuGraphInstantiateWithParams_ptsz);
    return graph_instantiated(((graph_inst_params_fn)real(F_cuGraphInstantiateWithParams_ptsz))(exec, graph, params), exec, graph);
}

static CUresult graph_handle_destroy(int idx, struct ent **tbl, void *handle) {
    init(); NEED(idx);
    /* Forget the handle first: once the driver has destroyed it, another thread can be given it again. */
    struct ent old;
    pthread_mutex_lock(&mu);
    int had = handle && drop(tbl, (uintptr_t)handle, &old);
    pthread_mutex_unlock(&mu);
    CUresult r = ((graph_destroy_fn)real(idx))(handle);
    if (!had) return r;
    pthread_mutex_lock(&mu);
    if (r == CUDA_SUCCESS) graph_group_unref_locked(old.aux);
    else (void)put(tbl, (uintptr_t)handle, 0, 0, old.aux);
    pthread_mutex_unlock(&mu);
    return r;
}

VIS CUresult cuGraphDestroy(CUgraph graph) { return graph_handle_destroy(F_cuGraphDestroy, t_graph, graph); }
VIS CUresult cuGraphExecDestroy(CUgraphExec exec) { return graph_handle_destroy(F_cuGraphExecDestroy, t_exec, exec); }

/* Trimming returns cached blocks no graph is using. Allocations still charged here are ones the graph
 * can still use, so there is nothing to refund: cuMemFree and cuGraphDestroy do that. */
VIS CUresult cuDeviceGraphMemTrim(CUdevice dev) {
    init(); NEED(F_cuDeviceGraphMemTrim);
    return ((graph_trim_fn)real(F_cuDeviceGraphMemTrim))(dev);
}

/* Explicit context lifecycle and primary context reset isolation */
typedef CUresult (*ctx_create_fn)(CUcontext *, unsigned int, CUdevice);
typedef CUresult (*ctx_create3_fn)(CUcontext *, void *, int, unsigned int, CUdevice);
typedef CUresult (*ctx_create4_fn)(CUcontext *, void *, unsigned int, CUdevice);
typedef CUresult (*ctx_destroy_fn)(CUcontext);
typedef CUresult (*ctx_set_fn)(CUcontext);
typedef CUresult (*ctx_push_fn)(CUcontext);
typedef CUresult (*ctx_pop_fn)(CUcontext *);
typedef CUresult (*reset_fn)(CUdevice);

static void tls_push_ctx(uintptr_t c) {
    if (tls_ctx_sp < 16) tls_ctx_stack[tls_ctx_sp++] = tls_cur_ctx;
    tls_cur_ctx = c;
}

static void tls_pop_ctx(void) {
    tls_cur_ctx = (tls_ctx_sp > 0) ? tls_ctx_stack[--tls_ctx_sp] : 0;
}

static CUresult register_explicit_ctx(CUcontext *pctx, CUdevice dev) {
    if (!pctx || !*pctx) return CUDA_SUCCESS;
    uintptr_t cval = (uintptr_t)(*pctx);
    pthread_mutex_lock(&mu);
    struct ent *existing = find(t_ctx, (uint64_t)cval);
    struct ent *ce = existing ? existing : put(t_ctx, (uint64_t)cval, 0, dev, 0);
    pthread_mutex_unlock(&mu);
    if (!ce) {
        if (real(F_cuCtxDestroy_v2)) (void)((ctx_destroy_fn)real(F_cuCtxDestroy_v2))(*pctx);
        else if (real(F_cuCtxDestroy)) (void)((ctx_destroy_fn)real(F_cuCtxDestroy))(*pctx);
        *pctx = NULL;
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    tls_push_ctx(cval);
    return CUDA_SUCCESS;
}

VIS CUresult cuCtxCreate(CUcontext *pctx, unsigned int flags, CUdevice dev) {
    init(); NEED(F_cuCtxCreate);
    CUresult r = ((ctx_create_fn)real(F_cuCtxCreate))(pctx, flags, dev);
    return r == CUDA_SUCCESS ? register_explicit_ctx(pctx, dev) : r;
}

VIS CUresult cuCtxCreate_v2(CUcontext *pctx, unsigned int flags, CUdevice dev) {
    init(); NEED(F_cuCtxCreate_v2);
    CUresult r = ((ctx_create_fn)real(F_cuCtxCreate_v2))(pctx, flags, dev);
    return r == CUDA_SUCCESS ? register_explicit_ctx(pctx, dev) : r;
}

VIS CUresult cuCtxCreate_v3(CUcontext *pctx, void *params, int nparams, unsigned int flags, CUdevice dev) {
    init(); NEED(F_cuCtxCreate_v3);
    CUresult r = ((ctx_create3_fn)real(F_cuCtxCreate_v3))(pctx, params, nparams, flags, dev);
    return r == CUDA_SUCCESS ? register_explicit_ctx(pctx, dev) : r;
}

VIS CUresult cuCtxCreate_v4(CUcontext *pctx, void *params, unsigned int flags, CUdevice dev) {
    init(); NEED(F_cuCtxCreate_v4);
    CUresult r = ((ctx_create4_fn)real(F_cuCtxCreate_v4))(pctx, params, flags, dev);
    return r == CUDA_SUCCESS ? register_explicit_ctx(pctx, dev) : r;
}

VIS CUresult cuCtxSetCurrent(CUcontext ctx) {
    init(); NEED(F_cuCtxSetCurrent);
    CUresult r = ((ctx_set_fn)real(F_cuCtxSetCurrent))(ctx);
    if (r == CUDA_SUCCESS) tls_cur_ctx = (uintptr_t)ctx;
    return r;
}

VIS CUresult cuCtxPushCurrent(CUcontext ctx) {
    init(); NEED(F_cuCtxPushCurrent);
    CUresult r = ((ctx_push_fn)real(F_cuCtxPushCurrent))(ctx);
    if (r == CUDA_SUCCESS) tls_push_ctx((uintptr_t)ctx);
    return r;
}

VIS CUresult cuCtxPushCurrent_v2(CUcontext ctx) {
    init(); NEED(F_cuCtxPushCurrent_v2);
    CUresult r = ((ctx_push_fn)real(F_cuCtxPushCurrent_v2))(ctx);
    if (r == CUDA_SUCCESS) tls_push_ctx((uintptr_t)ctx);
    return r;
}

VIS CUresult cuCtxPopCurrent(CUcontext *pctx) {
    init(); NEED(F_cuCtxPopCurrent);
    CUresult r = ((ctx_pop_fn)real(F_cuCtxPopCurrent))(pctx);
    if (r == CUDA_SUCCESS) tls_pop_ctx();
    return r;
}

VIS CUresult cuCtxPopCurrent_v2(CUcontext *pctx) {
    init(); NEED(F_cuCtxPopCurrent_v2);
    CUresult r = ((ctx_pop_fn)real(F_cuCtxPopCurrent_v2))(pctx);
    if (r == CUDA_SUCCESS) tls_pop_ctx();
    return r;
}

static void drop_owned_entries_locked(struct ent **tbl, int match_dev, CUdevice dev,
                                      unsigned char kind, uintptr_t owner, int is_array_tbl) {
    for (int b = 0; b < NB; b++) {
        for (struct ent **pp = &tbl[b]; *pp;) {
            struct ent *e = *pp;
            int matches = (e->kind == kind) && (match_dev ? (e->dev == dev) : (e->owner == owner));
            if (!matches) { pp = &e->next; continue; }
            *pp = e->next;
            if (is_array_tbl) drop_array_bindings_locked((uintptr_t)e->key);
            if (e->size) give_room(e->dev, e->size);
            free_ent(e);
        }
    }
}

static CUresult ctx_destroy_common(int idx, CUcontext ctx) {
    init(); NEED(idx);
    CUresult r = ((ctx_destroy_fn)real(idx))(ctx);
    if (r == CUDA_SUCCESS && ctx) {
        uintptr_t cval = (uintptr_t)ctx;
        if (tls_cur_ctx == cval) tls_pop_ctx();
        for (int i = 0; i < tls_ctx_sp; i++)
            if (tls_ctx_stack[i] == cval) tls_ctx_stack[i] = 0;
        pthread_mutex_lock(&mu);
        if (drop(t_ctx, (uint64_t)cval, NULL)) {
            drop_owned_entries_locked(t_ptr, 0, 0, OWN_CTX, cval, 0);
            drop_owned_entries_locked(t_array, 0, 0, OWN_CTX, cval, 1);
            drop_owned_entries_locked(t_mipmap, 0, 0, OWN_CTX, cval, 1);
        }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuCtxDestroy(CUcontext ctx) { return ctx_destroy_common(F_cuCtxDestroy, ctx); }
VIS CUresult cuCtxDestroy_v2(CUcontext ctx) { return ctx_destroy_common(F_cuCtxDestroy_v2, ctx); }

/* Primary context reset frees only primary-context allocations on dev, never explicit contexts, pools, or VMM. */
static CUresult primary_ctx_reset_common(int idx, CUdevice dev) {
    init(); NEED(idx);
    CUresult r = ((reset_fn)real(idx))(dev);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        drop_owned_entries_locked(t_ptr, 1, dev, OWN_PRIMARY, 0, 0);
        drop_owned_entries_locked(t_array, 1, dev, OWN_PRIMARY, 0, 1);
        drop_owned_entries_locked(t_mipmap, 1, dev, OWN_PRIMARY, 0, 1);
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuDevicePrimaryCtxReset(CUdevice dev) {
    return primary_ctx_reset_common(F_cuDevicePrimaryCtxReset, dev);
}
VIS CUresult cuDevicePrimaryCtxReset_v2(CUdevice dev) {
    return primary_ctx_reset_common(F_cuDevicePrimaryCtxReset_v2, dev);
}

/* Virtualized memory reporting (cuMemGetInfo, cuDeviceTotalMem, NVML) */
static void clamp_mem(int dev, uint64_t *tot, uint64_t *fre, uint64_t *use) {
    uint64_t lim = limit_for(dev);
    if (!lim) return;
    uint64_t u = vused(dev);
    uint64_t t = lim < *tot ? lim : *tot;
    uint64_t f = u < t ? t - u : 0;
    if (f > *fre) f = *fre;
    *tot = t;
    *fre = f;
    if (use) *use = t - f;
}

typedef CUresult (*meminfo_v1_fn)(unsigned int *, unsigned int *);
typedef CUresult (*meminfo_fn)(size_t *, size_t *);
typedef CUresult (*totmem_v1_fn)(unsigned int *, CUdevice);
typedef CUresult (*totmem_fn)(size_t *, CUdevice);
typedef nvmlReturn_t (*nvml_mem_fn)(nvmlDevice_t, nvmlMemory_t *);
typedef nvmlReturn_t (*nvml_mem2_fn)(nvmlDevice_t, nvmlMemory_v2_t *);
typedef nvmlReturn_t (*nvml_idx_fn)(nvmlDevice_t, unsigned int *);

VIS CUresult cuMemGetInfo(unsigned int *fre, unsigned int *tot) {
    init(); NEED(F_cuMemGetInfo);
    CUresult r = ((meminfo_v1_fn)real(F_cuMemGetInfo))(fre, tot);
    if (r == CUDA_SUCCESS && fre && tot) {
        uint64_t t = *tot, f = *fre;
        clamp_mem(cur_dev(), &t, &f, NULL);
        *tot = (t > UINT32_MAX) ? UINT32_MAX : (unsigned int)t;
        *fre = (f > UINT32_MAX) ? UINT32_MAX : (unsigned int)f;
    }
    return r;
}

VIS CUresult cuMemGetInfo_v2(size_t *fre, size_t *tot) {
    init(); NEED(F_cuMemGetInfo_v2);
    CUresult r = ((meminfo_fn)real(F_cuMemGetInfo_v2))(fre, tot);
    if (r == CUDA_SUCCESS && fre && tot) {
        uint64_t t = *tot, f = *fre;
        clamp_mem(cur_dev(), &t, &f, NULL);
        *tot = (size_t)t;
        *fre = (size_t)f;
    }
    return r;
}

VIS CUresult cuDeviceTotalMem(unsigned int *bytes, CUdevice dev) {
    init(); NEED(F_cuDeviceTotalMem);
    CUresult r = ((totmem_v1_fn)real(F_cuDeviceTotalMem))(bytes, dev);
    uint64_t lim = limit_for(dev);
    if (r == CUDA_SUCCESS && bytes && lim && lim < (uint64_t)(*bytes))
        *bytes = (lim > UINT32_MAX) ? UINT32_MAX : (unsigned int)lim;
    return r;
}

VIS CUresult cuDeviceTotalMem_v2(size_t *bytes, CUdevice dev) {
    init(); NEED(F_cuDeviceTotalMem_v2);
    CUresult r = ((totmem_fn)real(F_cuDeviceTotalMem_v2))(bytes, dev);
    uint64_t lim = limit_for(dev);
    if (r == CUDA_SUCCESS && bytes && lim && lim < *bytes) *bytes = (size_t)lim;
    return r;
}

static int nvml_dev(nvmlDevice_t d) {
    unsigned int idx = 0;
    nvml_idx_fn f = real(F_nvmlDeviceGetIndex);
    return f && f(d, &idx) == 0 ? (int)idx : 0;
}

VIS nvmlReturn_t nvmlDeviceGetMemoryInfo(nvmlDevice_t d, nvmlMemory_t *m) {
    init();
    nvml_mem_fn f = real(F_nvmlDeviceGetMemoryInfo);
    if (!f) return 12;
    nvmlReturn_t r = f(d, m);
    if (r == 0 && m) {
        int dev = nvml_dev(d);
        if (limit_for(dev)) {
            uint64_t t = m->total, fr = m->free, u = m->used;
            clamp_mem(dev, &t, &fr, &u);
            m->total = t;
            m->free = fr;
            m->used = u;
        }
    }
    return r;
}

VIS nvmlReturn_t nvmlDeviceGetMemoryInfo_v2(nvmlDevice_t d, nvmlMemory_v2_t *m) {
    init();
    nvml_mem2_fn f = real(F_nvmlDeviceGetMemoryInfo_v2);
    if (!f) return 12;
    nvmlReturn_t r = f(d, m);
    if (r == 0 && m) {
        int dev = nvml_dev(d);
        if (limit_for(dev)) {
            uint64_t t = m->total, fr = m->free, u = m->used;
            clamp_mem(dev, &t, &fr, &u);
            m->total = t;
            m->free = fr;
            m->used = u;
            m->reserved = 0;
        }
    }
    return r;
}

/* SM compute duty-cycle limiter (VGPU_SM_LIMIT / VGPU_COMPUTE_PCT / CUDA_DEVICE_SM_LIMIT) */
typedef CUresult (*launch_kernel_fn)(CUfunction, unsigned int, unsigned int, unsigned int,
                                     unsigned int, unsigned int, unsigned int,
                                     unsigned int, CUstream, void **, void **);
typedef CUresult (*launch_coop_fn)(CUfunction, unsigned int, unsigned int, unsigned int,
                                   unsigned int, unsigned int, unsigned int,
                                   unsigned int, CUstream, void **);
typedef CUresult (*stream_sync_fn)(CUstream);

static uint64_t monotonic_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static void sleep_ns_bounded(uint64_t ns) {
    if (ns == 0) return;
    struct timespec req, rem;
    req.tv_sec = (time_t)(ns / 1000000000ULL);
    req.tv_nsec = (long)(ns % 1000000000ULL);
    while (nanosleep(&req, &rem) == -1 && errno == EINTR) {
        req = rem;
    }
}

static void sm_throttle_account(CUstream stream, int is_ptsz, uint64_t t0, int pct) {
    int sync_idx = is_ptsz ? F_cuStreamSynchronize_ptsz : F_cuStreamSynchronize;
    stream_sync_fn sync_fn = (stream_sync_fn)real(sync_idx);
    if (!sync_fn && is_ptsz) sync_fn = (stream_sync_fn)real(F_cuStreamSynchronize);

    uint64_t now = monotonic_ns();
    int do_sync = 0;
    if (sync_fn) {
        pthread_mutex_lock(&sm_mu);
        if (sm_window_start_ns == 0) sm_window_start_ns = t0;
        uint32_t launches = ++sm_launches;
        uint64_t win_ns = (now > sm_window_start_ns) ? (now - sm_window_start_ns) : 0;
        if (launches >= 8 || win_ns >= 500000ULL) {
            do_sync = 1;
            sm_launches = 0;
            sm_window_start_ns = 0;
        }
        pthread_mutex_unlock(&sm_mu);
    }

    uint64_t t1 = now;
    if (do_sync) {
        (void)sync_fn(stream);
        t1 = monotonic_ns();
    }

    uint64_t dt = (t1 > t0) ? (t1 - t0) : 0;
    uint64_t sleep_ns = 0;
    pthread_mutex_lock(&sm_mu);
    sm_active_ns = add_u64_sat(sm_active_ns, dt);
    if (sm_active_ns >= 200000ULL) {
        uint64_t active = sm_active_ns > (UINT64_MAX / 100ULL) ? (UINT64_MAX / 100ULL) : sm_active_ns;
        sleep_ns = (active * (uint64_t)(100 - pct)) / (uint64_t)pct;
        if (sleep_ns > 25000000ULL) sleep_ns = 25000000ULL;
        sm_active_ns = 0;
        sm_launches = 0;
        sm_window_start_ns = 0;
    }
    pthread_mutex_unlock(&sm_mu);

    if (sleep_ns > 0) sleep_ns_bounded(sleep_ns);
}

static CUresult launch_kernel_common(int idx, int is_ptsz, CUfunction fn,
                                     unsigned int gx, unsigned int gy, unsigned int gz,
                                     unsigned int bx, unsigned int by, unsigned int bz,
                                     unsigned int shmem, CUstream stream,
                                     void **params, void **extra) {
    init();
    launch_kernel_fn f = (launch_kernel_fn)real(idx);
    if (!f) return CUDA_ERROR_NOT_INITIALIZED;
    int pct = sm_limit_pct;
    if (__builtin_expect(pct <= 0 || pct >= 100, 1))
        return f(fn, gx, gy, gz, bx, by, bz, shmem, stream, params, extra);
    uint64_t t0 = monotonic_ns();
    CUresult r = f(fn, gx, gy, gz, bx, by, bz, shmem, stream, params, extra);
    if (r != CUDA_SUCCESS) return r;
    sm_throttle_account(stream, is_ptsz, t0, pct);
    return r;
}

static CUresult launch_coop_common(int idx, int is_ptsz, CUfunction fn,
                                   unsigned int gx, unsigned int gy, unsigned int gz,
                                   unsigned int bx, unsigned int by, unsigned int bz,
                                   unsigned int shmem, CUstream stream,
                                   void **params) {
    init();
    launch_coop_fn f = (launch_coop_fn)real(idx);
    if (!f) return CUDA_ERROR_NOT_INITIALIZED;
    int pct = sm_limit_pct;
    if (__builtin_expect(pct <= 0 || pct >= 100, 1))
        return f(fn, gx, gy, gz, bx, by, bz, shmem, stream, params);
    uint64_t t0 = monotonic_ns();
    CUresult r = f(fn, gx, gy, gz, bx, by, bz, shmem, stream, params);
    if (r != CUDA_SUCCESS) return r;
    sm_throttle_account(stream, is_ptsz, t0, pct);
    return r;
}

VIS CUresult cuLaunchKernel(CUfunction fn, unsigned int gx, unsigned int gy, unsigned int gz,
                            unsigned int bx, unsigned int by, unsigned int bz,
                            unsigned int shmem, CUstream stream, void **params, void **extra) {
    return launch_kernel_common(F_cuLaunchKernel, 0, fn, gx, gy, gz, bx, by, bz, shmem, stream, params, extra);
}

VIS CUresult cuLaunchKernel_ptsz(CUfunction fn, unsigned int gx, unsigned int gy, unsigned int gz,
                                 unsigned int bx, unsigned int by, unsigned int bz,
                                 unsigned int shmem, CUstream stream, void **params, void **extra) {
    return launch_kernel_common(F_cuLaunchKernel_ptsz, 1, fn, gx, gy, gz, bx, by, bz, shmem, stream, params, extra);
}

VIS CUresult cuLaunchCooperativeKernel(CUfunction fn, unsigned int gx, unsigned int gy, unsigned int gz,
                                       unsigned int bx, unsigned int by, unsigned int bz,
                                       unsigned int shmem, CUstream stream, void **params) {
    return launch_coop_common(F_cuLaunchCooperativeKernel, 0, fn, gx, gy, gz, bx, by, bz, shmem, stream, params);
}

VIS CUresult cuLaunchCooperativeKernel_ptsz(CUfunction fn, unsigned int gx, unsigned int gy, unsigned int gz,
                                            unsigned int bx, unsigned int by, unsigned int bz,
                                            unsigned int shmem, CUstream stream, void **params) {
    return launch_coop_common(F_cuLaunchCooperativeKernel_ptsz, 1, fn, gx, gy, gz, bx, by, bz, shmem, stream, params);
}

/* 3-Door Interposition: cuGetProcAddress + RTLD_NEXT-hardened dlsym & dlvsym */
static CUresult swap_proc(const char *sym, void **pfn, int ver, cuuint64_t flags, CUresult r) {
    if (r != CUDA_SUCCESS || !pfn || !*pfn || is_hook(*pfn)) return r;
    void *p = *pfn;
    int ptsz = (flags & PTDS_FLAG) != 0;
    if (sym) {
        int best = -1;
        for (int i = 0; i < F_N; i++) {
            if (!F[i].hook || !F[i].base[0]) continue;
            if (!strcmp(F[i].base, sym) &&
                (F[i].ptsz == ANY_STREAM_MODE || F[i].ptsz == ptsz) &&
                ver >= F[i].minver) {
                if (best < 0 || F[i].minver > F[best].minver) best = i;
            }
        }
        if (best < 0) {
            for (int i = 0; i < F_N; i++) {
                if (F[i].hook && !strcmp(F[i].name, sym)) { best = i; break; }
            }
        }
        /* The versions of a graph call take different arguments. If the driver handed out another version
         * than the one guessed from ver, hook that one. */
        if (best >= 0 && !strncmp(F[best].base, "cuGraph", 7) && real(best) != p) {
            for (int i = 0; i < F_N; i++) {
                if (i == best || !F[i].hook || strcmp(F[i].base, F[best].base) || real(i) != p) continue;
                best = i;
                break;
            }
        }
        if (best >= 0) {
            set_real(best, p);
            *pfn = F[best].hook;
            return r;
        }
    }
    for (int i = 0; i < F_N; i++) {
        if (!F[i].hook || !F[i].base[0]) continue;
        if (real(i) == p) {
            *pfn = F[i].hook;
            return r;
        }
    }
    return r;
}

typedef CUresult (*getproc_fn)(const char *, void **, int, cuuint64_t);
typedef CUresult (*getproc2_fn)(const char *, void **, int, cuuint64_t, void *);

VIS CUresult cuGetProcAddress(const char *sym, void **pfn, int ver, cuuint64_t flags) {
    init();
    getproc_fn f = real(F_cuGetProcAddress);
    return swap_proc(sym, pfn, ver, flags, f ? f(sym, pfn, ver, flags) : 500);
}

VIS CUresult cuGetProcAddress_v2(const char *sym, void **pfn, int ver, cuuint64_t flags, void *status) {
    init();
    getproc2_fn f = real(F_cuGetProcAddress_v2);
    return swap_proc(sym, pfn, ver, flags, f ? f(sym, pfn, ver, flags, status) : 500);
}

#if !defined(__APPLE__)
static inline int has_cuda_or_nvml_prefix(const char *sym) {
    if (!sym) return 0;
    return (sym[0] == 'c' && sym[1] == 'u') ||
           (sym[0] == 'n' && sym[1] == 'v' && sym[2] == 'm' && sym[3] == 'l');
}

HID __attribute__((used)) void *vgpu_rtld_next_hook(const char *sym) {
    if (!has_cuda_or_nvml_prefix(sym)) return NULL;
    for (int i = 0; i < F_N; i++) {
        if (F[i].hook && !strcmp(F[i].name, sym)) {
            init();
            if (!LOAD(F[i].real)) {
                dlsym_t ds = real_dlsym();
                void *p = ds ? ds(RTLD_NEXT, sym) : NULL;
                if (p && !is_hook(p)) set_real(i, p);
                else (void)real(i);
            }
            return F[i].hook;
        }
    }
    return NULL;
}

HID __attribute__((used)) void *vgpu_dlsym_dispatch(void *h, const char *sym) {
    /* Prefix check executes before init() so non-CUDA dlsym inside pthread_once cannot deadlock. */
    if (!has_cuda_or_nvml_prefix(sym)) {
        dlsym_t ds = real_dlsym();
        return ds ? ds(h, sym) : NULL;
    }
    if (h == RTLD_NEXT) {
        void *hk = vgpu_rtld_next_hook(sym);
        if (hk) return hk;
        dlsym_t ds = real_dlsym();
        return ds ? ds(h, sym) : NULL;
    }
    init();
    dlsym_t ds = real_dlsym();
    void *p = ds ? ds(h, sym) : NULL;
    if (!p || is_hook(p)) return p;
    for (int i = 0; i < F_N; i++)
        if (F[i].hook && !strcmp(F[i].name, sym)) {
            set_real(i, p);
            return F[i].hook;
        }
    return p;
}

#if defined(__x86_64__) && defined(__linux__)
__asm__(".pushsection .text\n"
        ".globl dlsym\n"
        ".type dlsym, @function\n"
        "dlsym:\n"
        "  endbr64\n"
        "  cmpq $-1, %rdi\n"
        "  jne vgpu_dlsym_dispatch\n"
        "  testq %rsi, %rsi\n"
        "  jz .Ldlsym_tail\n"
        "  movzbl (%rsi), %eax\n"
        "  cmpb $0x63, %al\n"
        "  je .Ldlsym_chk_u\n"
        "  cmpb $0x6e, %al\n"
        "  jne .Ldlsym_tail\n"
        "  cmpb $0x76, 1(%rsi)\n"
        "  je .Ldlsym_try_hook\n"
        "  jmp .Ldlsym_tail\n"
        ".Ldlsym_chk_u:\n"
        "  cmpb $0x75, 1(%rsi)\n"
        "  jne .Ldlsym_tail\n"
        ".Ldlsym_try_hook:\n"
        "  pushq %rdi\n"
        "  pushq %rsi\n"
        "  subq $8, %rsp\n"
        "  movq %rsi, %rdi\n"
        "  call vgpu_rtld_next_hook\n"
        "  addq $8, %rsp\n"
        "  popq %rsi\n"
        "  popq %rdi\n"
        "  testq %rax, %rax\n"
        "  jz .Ldlsym_tail\n"
        "  ret\n"
        ".Ldlsym_tail:\n"
        "  movq vgpu_real_dlsym(%rip), %rax\n"
        "  testq %rax, %rax\n"
        "  je vgpu_dlsym_dispatch\n"
        "  jmp *%rax\n"
        ".size dlsym, .-dlsym\n"
        ".popsection\n");
#else
VIS void *dlsym(void *h, const char *sym) {
    if (h == RTLD_NEXT) {
        void *hk = vgpu_rtld_next_hook(sym);
        if (hk) return hk;
        dlsym_t ds = real_dlsym();
        if (ds) return ds(h, sym);
    }
    return vgpu_dlsym_dispatch(h, sym);
}
#endif

#if defined(__linux__) && defined(__GLIBC__)
HID __attribute__((used)) void *vgpu_dlvsym_dispatch(void *h, const char *sym, const char *ver) {
    if (!has_cuda_or_nvml_prefix(sym)) {
        dlvsym_t dvs = real_dlvsym();
        return dvs ? dvs(h, sym, ver) : NULL;
    }
    if (h == RTLD_NEXT) {
        void *hk = vgpu_rtld_next_hook(sym);
        if (hk) return hk;
        dlvsym_t dvs = real_dlvsym();
        return dvs ? dvs(h, sym, ver) : NULL;
    }
    init();
    dlvsym_t dvs = real_dlvsym();
    void *p = dvs ? dvs(h, sym, ver) : NULL;
    if (!p || is_hook(p)) return p;
    for (int i = 0; i < F_N; i++)
        if (F[i].hook && !strcmp(F[i].name, sym)) {
            set_real(i, p);
            return F[i].hook;
        }
    return p;
}

#if defined(__x86_64__)
__asm__(".pushsection .text\n"
        ".globl dlvsym\n"
        ".type dlvsym, @function\n"
        "dlvsym:\n"
        "  endbr64\n"
        "  cmpq $-1, %rdi\n"
        "  jne vgpu_dlvsym_dispatch\n"
        "  testq %rsi, %rsi\n"
        "  jz .Ldlvsym_tail\n"
        "  movzbl (%rsi), %eax\n"
        "  cmpb $0x63, %al\n"
        "  je .Ldlvsym_chk_u\n"
        "  cmpb $0x6e, %al\n"
        "  jne .Ldlvsym_tail\n"
        "  cmpb $0x76, 1(%rsi)\n"
        "  je .Ldlvsym_try_hook\n"
        "  jmp .Ldlvsym_tail\n"
        ".Ldlvsym_chk_u:\n"
        "  cmpb $0x75, 1(%rsi)\n"
        "  jne .Ldlvsym_tail\n"
        ".Ldlvsym_try_hook:\n"
        "  pushq %rdi\n"
        "  pushq %rsi\n"
        "  pushq %rdx\n"
        "  movq %rsi, %rdi\n"
        "  call vgpu_rtld_next_hook\n"
        "  popq %rdx\n"
        "  popq %rsi\n"
        "  popq %rdi\n"
        "  testq %rax, %rax\n"
        "  jz .Ldlvsym_tail\n"
        "  ret\n"
        ".Ldlvsym_tail:\n"
        "  movq vgpu_real_dlvsym(%rip), %rax\n"
        "  testq %rax, %rax\n"
        "  je vgpu_dlvsym_dispatch\n"
        "  jmp *%rax\n"
        ".size dlvsym, .-dlvsym\n"
        ".popsection\n");
#else
VIS void *dlvsym(void *h, const char *sym, const char *ver) {
    if (h == RTLD_NEXT) {
        void *hk = vgpu_rtld_next_hook(sym);
        if (hk) return hk;
        dlvsym_t dvs = real_dlvsym();
        if (dvs) return dvs(h, sym, ver);
    }
    return vgpu_dlvsym_dispatch(h, sym, ver);
}
#endif
#endif
#endif

static void free_heap_table_nodes(struct ent **tbl) {
    for (int b = 0; b < NB; b++) {
        for (struct ent *e = tbl[b], *next; e; e = next) {
            next = e->next;
            if (!(e >= ent_pool && e < ent_pool + 8192)) free(e);
        }
    }
}

static void atfork_prepare(void) {
    pthread_mutex_lock(&shr_mu);
    pthread_mutex_lock(&mu);
    pthread_mutex_lock(&sm_mu);
}

static void atfork_parent(void) {
    pthread_mutex_unlock(&sm_mu);
    pthread_mutex_unlock(&mu);
    pthread_mutex_unlock(&shr_mu);
}

static void atfork_child(void) {
    __atomic_store_n(&shr_me, -1, __ATOMIC_RELEASE);
    for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&used_b[d], 0, __ATOMIC_RELEASE);

    if (heap_ents > 0) {
        free_heap_table_nodes(t_ptr);
        free_heap_table_nodes(t_vmm);
        free_heap_table_nodes(t_handle);
        free_heap_table_nodes(t_map);
        free_heap_table_nodes(t_pool);
        free_heap_table_nodes(t_array);
        free_heap_table_nodes(t_mipmap);
        free_heap_table_nodes(t_arr_bind);
        free_heap_table_nodes(t_ctx);
        free_heap_table_nodes(t_ipc);
        free_heap_table_nodes(t_graph);
        free_heap_table_nodes(t_exec);
        free_heap_table_nodes(t_group);
        for (struct ent *e = ent_free, *next; e; e = next) {
            next = e->next;
            if (!(e >= ent_pool && e < ent_pool + 8192)) free(e);
        }
    }
    memset(t_ptr, 0, sizeof t_ptr);
    memset(t_vmm, 0, sizeof t_vmm);
    memset(t_handle, 0, sizeof t_handle);
    memset(t_map, 0, sizeof t_map);
    memset(t_pool, 0, sizeof t_pool);
    memset(t_array, 0, sizeof t_array);
    memset(t_mipmap, 0, sizeof t_mipmap);
    memset(t_arr_bind, 0, sizeof t_arr_bind);
    memset(t_ctx, 0, sizeof t_ctx);
    memset(t_ipc, 0, sizeof t_ipc);
    memset(t_graph, 0, sizeof t_graph);
    memset(t_exec, 0, sizeof t_exec);
    memset(t_group, 0, sizeof t_group);
    ent_free = NULL;
    ent_pool_used = 0;
    heap_ents = 0;
    vmm_seq = 0;
    tls_cur_ctx = 0;
    tls_ctx_sp = 0;
    sm_active_ns = 0;
    sm_window_start_ns = 0;
    sm_launches = 0;

    pthread_mutex_unlock(&sm_mu);
    pthread_mutex_unlock(&mu);
    pthread_mutex_unlock(&shr_mu);

    /* flock locks belong to the open file description, which fork shares, so reopen in child. */
    if (shr_fd >= 0) {
        char me[32];
        snprintf(me, sizeof me, "/proc/self/fd/%d", shr_fd);
        int fd = open(me, O_RDWR | O_CLOEXEC);
        if (fd < 0 && shr_saved_path[0] == '/') {
            int flags = O_RDWR | O_CLOEXEC;
#ifdef O_NOFOLLOW
            flags |= O_NOFOLLOW;
#endif
            int cand = open(shr_saved_path, flags);
            if (cand >= 0) {
                struct stat st_old, st_new;
                if (fstat(shr_fd, &st_old) == 0 && fstat(cand, &st_new) == 0 &&
                    st_old.st_dev == st_new.st_dev && st_old.st_ino == st_new.st_ino) {
                    fd = cand;
                } else {
                    close(cand);
                }
            }
        }
        if (fd >= 0) {
            close(shr_fd);
            shr_fd = fd;
        }
    }
}

#define ROW(n, b, v, p) {#n, b, v, p, (void *)n, 0},
static struct fn F[F_N] = {
    HOOKS(ROW)
    [F_cuCtxGetDevice] = {"cuCtxGetDevice", "", 0, 0, NULL, NULL},
    [F_cuCtxGetCurrent] = {"cuCtxGetCurrent", "", 0, 0, NULL, NULL},
    [F_cuCtxFromGreenCtx] = {"cuCtxFromGreenCtx", "", 0, 0, NULL, NULL},
    [F_cuStreamGetDevice] = {"cuStreamGetDevice", "", 0, 0, NULL, NULL},
    [F_cuStreamGetCtx] = {"cuStreamGetCtx", "", 0, 0, NULL, NULL},
    [F_cuStreamGetCtx_v2] = {"cuStreamGetCtx_v2", "", 0, 0, NULL, NULL},
    [F_cuMemPoolGetAttribute] = {"cuMemPoolGetAttribute", "", 0, 0, NULL, NULL},
    [F_cuMemGetAllocationPropertiesFromHandle] = {"cuMemGetAllocationPropertiesFromHandle", "", 0, 0, NULL, NULL},
    [F_cuMemGetAddressRange_v2] = {"cuMemGetAddressRange_v2", "", 0, 0, NULL, NULL},
    [F_cuMemGetAddressRange] = {"cuMemGetAddressRange", "", 0, 0, NULL, NULL},
    [F_cuStreamSynchronize] = {"cuStreamSynchronize", "", 0, 0, NULL, NULL},
    [F_cuStreamSynchronize_ptsz] = {"cuStreamSynchronize_ptsz", "", 0, 0, NULL, NULL},
    [F_nvmlDeviceGetIndex] = {"nvmlDeviceGetIndex", "", 0, 0, NULL, NULL},
};

static void real_init(void) {
    const char *e;
    log_lvl = (e = getenv("VGPU_LOG")) ? atoi(e) : 0;
    limit_b = parse_mb(getenv("VGPU_MEM_LIMIT_MB"));
    if (!limit_b) limit_b = parse_size(getenv("VGPU_MEM_LIMIT"));
    /* Drop-in HAMi-core env compatibility: global + per-GPU ordinal limits (0..15). */
    if (!limit_b) limit_b = parse_size(getenv("CUDA_DEVICE_MEMORY_LIMIT"));
    for (int d = 0; d < MAXDEV; d++) {
        char k[40];
        snprintf(k, sizeof k, "CUDA_DEVICE_MEMORY_LIMIT_%d", d);
        uint64_t dl = parse_size(getenv(k));
        if (dl) dev_limit_b[d] = dl;
    }
    reserve_b = parse_size(getenv("VGPU_RESERVE"));
    sm_limit_pct = parse_pct_1_100(getenv("VGPU_SM_LIMIT"));
    if (!sm_limit_pct) sm_limit_pct = parse_pct_1_100(getenv("VGPU_COMPUTE_PCT"));
    if (!sm_limit_pct) sm_limit_pct = parse_pct_1_100(getenv("CUDA_DEVICE_SM_LIMIT"));
    const char *sh = getenv("VGPU_SHARED");
    if (!sh || !*sh) sh = getenv("CUDA_DEVICE_MEMORY_SHARED_CACHE");
    if (sh && *sh && strcmp(sh, "none") && strcmp(sh, "0")) {
        shr_required = 1;
        shared_open(sh);
    }
    pthread_atfork(atfork_prepare, atfork_parent, atfork_child);
    vlog(1, "open-vgpu cap %llu MiB", (unsigned long long)(limit_b >> 20));
    for (int d = 0; d < MAXDEV; d++)
        if (dev_limit_b[d])
            vlog(1, "open-vgpu device %d cap %llu MiB", d, (unsigned long long)(dev_limit_b[d] >> 20));
    if (sm_limit_pct > 0 && sm_limit_pct < 100)
        vlog(1, "open-vgpu sm duty-cycle cap %d%%", sm_limit_pct);
}

VIS uint64_t openvgpu_limit_for_device(int dev) {
    init();
    return limit_for(dev);
}

VIS int openvgpu_sm_limit_pct(void) {
    init();
    return sm_limit_pct;
}

VIS int openvgpu_bind_real_for_test(const char *sym, void *fn) {
    if (!sym || !fn) return 0;
    init();
    for (int i = 0; i < F_N; i++)
        if (!strcmp(F[i].name, sym)) {
            set_real(i, fn);
            return 1;
        }
    return 0;
}

VIS int openvgpu_shared_is_mapped(void) {
    init();
    return shr != NULL && shr_fd >= 0;
}

static void init(void) { pthread_once(&once, real_init); }
__attribute__((constructor(101))) static void vgpu_start(void) {
#if defined(__linux__) && defined(__GLIBC__)
    (void)real_dlvsym();
#endif
    (void)real_dlsym();
    init();
}

/* Preserve shr->limit across clean process exit so slice-wide OOM denial totals persist. */
__attribute__((destructor)) static void vgpu_stop(void) {
    int slot = __atomic_load_n(&shr_me, __ATOMIC_ACQUIRE);
    if (shr && slot >= 0 && LOAD(shr->s[slot].pid) == getpid()) {
        for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&shr->s[slot].used[d], 0, __ATOMIC_RELEASE);
        __atomic_store_n(&shr->s[slot].pad, 0, __ATOMIC_RELEASE);
        __atomic_store_n(&shr->s[slot].pid, 0, __ATOMIC_RELEASE);
    }
}
