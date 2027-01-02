#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

typedef int CUresult;
typedef int CUdevice;
typedef unsigned int CUdeviceptr_v1;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemHandle;
typedef unsigned long long cuuint64_t;
typedef void *CUstream;
typedef void *CUcontext;
typedef void *CUpool;
typedef void *CUarr;
typedef void *CUgraph;
typedef void *CUgraphNode;
typedef int nvmlReturn_t;
typedef void *nvmlDevice_t;
typedef struct {
    unsigned long long total;
    unsigned long long free;
    unsigned long long used;
} nvmlMemory_t;
typedef struct {
    unsigned int version;
    unsigned long long total;
    unsigned long long reserved;
    unsigned long long free;
    unsigned long long used;
} nvmlMemory_v2_t;

typedef struct CUipcMemHandle_st {
    char reserved[64];
} CUipcMemHandle;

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

typedef struct CUDA_MEM_ALLOC_NODE_PARAMS_st {
    CUmemPoolProps poolProps;
    const void *accessDescs;
    size_t accessDescCount;
    size_t bytesize;
    CUdeviceptr dptr;
} CUDA_MEM_ALLOC_NODE_PARAMS;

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
#define PTDS_FLAG (1ULL << 1)
#define MEM_OP_MAP 1
#define MEM_OP_UNMAP 2
#define ARRAY_SPARSE 0x40u
#define MAXDEV 16
#define NSLOT 128
#define SHMAGIC 0x6f766770u
#define MIB (1024ULL * 1024ULL)

struct shslot_mirror {
    int pid;
    int pad;
    uint64_t used[MAXDEV];
};
_Static_assert(sizeof(struct shslot_mirror) == 136, "shslot_mirror ABI size");
_Static_assert(__builtin_offsetof(struct shslot_mirror, pad) == 4, "shslot_mirror pad offset");

struct shreg_mirror {
    uint32_t magic;
    uint32_t nslot;
    uint64_t limit;
    struct shslot_mirror s[NSLOT];
};
_Static_assert(sizeof(struct shreg_mirror) == 17424, "shreg_mirror ABI size");
_Static_assert(__builtin_offsetof(struct shreg_mirror, limit) == 8, "shreg_mirror limit offset");

typedef int (*bind_real_fn_t)(const char *, void *);
typedef int (*shared_mapped_fn_t)(void);
typedef CUresult (*alloc_v1_fn_t)(CUdeviceptr_v1 *, unsigned int);
typedef CUresult (*alloc_fn_t)(CUdeviceptr *, size_t);
typedef CUresult (*free_v1_fn_t)(CUdeviceptr_v1);
typedef CUresult (*free_fn_t)(CUdeviceptr);
typedef CUresult (*pitch_v1_fn_t)(CUdeviceptr_v1 *, unsigned int *, unsigned int, unsigned int, unsigned int);
typedef CUresult (*pitch_fn_t)(CUdeviceptr *, size_t *, size_t, size_t, unsigned int);
typedef CUresult (*async_fn_t)(CUdeviceptr *, size_t, CUstream);
typedef CUresult (*freeasync_fn_t)(CUdeviceptr, CUstream);
typedef CUresult (*pool_alloc_fn_t)(CUdeviceptr *, size_t, CUpool, CUstream);
typedef CUresult (*pool_create_fn_t)(CUpool *, const void *);
typedef CUresult (*pool_destroy_fn_t)(CUpool);
typedef CUresult (*vmm_create_fn_t)(CUmemHandle *, size_t, const void *, unsigned long long);
typedef CUresult (*vmm_release_fn_t)(CUmemHandle);
typedef CUresult (*vmm_map_fn_t)(CUdeviceptr, size_t, size_t, CUmemHandle, unsigned long long);
typedef CUresult (*unmap_fn_t)(CUdeviceptr, size_t);
typedef CUresult (*vmm_export_fn_t)(void *, CUmemHandle, int, unsigned long long);
typedef CUresult (*vmm_import_fn_t)(CUmemHandle *, void *, int);
typedef CUresult (*ipc_open_fn_t)(CUdeviceptr *, CUipcMemHandle, unsigned int);
typedef CUresult (*ipc_close_fn_t)(CUdeviceptr);
typedef CUresult (*arr_v1_fn_t)(CUarr *, const arr_desc_v1 *);
typedef CUresult (*arr_fn_t)(CUarr *, const arr_desc *);
typedef CUresult (*arr3d_v1_fn_t)(CUarr *, const arr3d_desc_v1 *);
typedef CUresult (*arr3d_fn_t)(CUarr *, const arr3d_desc *);
typedef CUresult (*arr_destroy_fn_t)(CUarr);
typedef CUresult (*map_array_fn_t)(CUarrayMapInfo *, unsigned int, CUstream);
typedef CUresult (*graph_alloc_node_fn_t)(CUgraphNode *, CUgraph, const CUgraphNode *, size_t,
                                          CUDA_MEM_ALLOC_NODE_PARAMS *);
typedef CUresult (*graph_destroy_fn_t)(CUgraph);
typedef CUresult (*graph_trim_fn_t)(CUdevice);
typedef CUresult (*ctx_create_fn_t)(CUcontext *, unsigned int, CUdevice);
typedef CUresult (*ctx_create3_fn_t)(CUcontext *, void *, int, unsigned int, CUdevice);
typedef CUresult (*ctx_create4_fn_t)(CUcontext *, void *, unsigned int, CUdevice);
typedef CUresult (*ctx_destroy_fn_t)(CUcontext);
typedef CUresult (*ctx_set_fn_t)(CUcontext);
typedef CUresult (*reset_fn_t)(CUdevice);
typedef CUresult (*meminfo_v1_fn_t)(unsigned int *, unsigned int *);
typedef CUresult (*meminfo_fn_t)(size_t *, size_t *);
typedef CUresult (*totmem_v1_fn_t)(unsigned int *, CUdevice);
typedef CUresult (*getproc_fn_t)(const char *, void **, int, cuuint64_t);
typedef CUresult (*getproc2_fn_t)(const char *, void **, int, cuuint64_t, void *);
typedef nvmlReturn_t (*nvml_mem_fn_t)(nvmlDevice_t, nvmlMemory_t *);
typedef nvmlReturn_t (*nvml_mem2_fn_t)(nvmlDevice_t, nvmlMemory_v2_t *);

struct shim_api {
    void *handle;
    bind_real_fn_t bind_real;
    shared_mapped_fn_t shared_mapped;
    alloc_v1_fn_t mem_alloc_v1;
    alloc_fn_t mem_alloc;
    free_v1_fn_t mem_free_v1;
    free_fn_t mem_free;
    pitch_v1_fn_t mem_alloc_pitch_v1;
    pitch_fn_t mem_alloc_pitch;
    async_fn_t mem_alloc_async;
    freeasync_fn_t mem_free_async;
    pool_alloc_fn_t mem_alloc_from_pool;
    pool_create_fn_t mem_pool_create;
    pool_destroy_fn_t mem_pool_destroy;
    vmm_create_fn_t mem_create;
    vmm_release_fn_t mem_release;
    vmm_map_fn_t mem_map;
    unmap_fn_t mem_unmap;
    vmm_export_fn_t mem_export;
    vmm_import_fn_t mem_import;
    ipc_open_fn_t ipc_open_v1;
    ipc_open_fn_t ipc_open_v2;
    ipc_close_fn_t ipc_close;
    arr_v1_fn_t array_create_v1;
    arr_fn_t array_create_v2;
    arr3d_v1_fn_t array3d_create_v1;
    arr3d_fn_t array3d_create_v2;
    arr_destroy_fn_t array_destroy;
    map_array_fn_t map_array_async;
    map_array_fn_t map_array_async_ptsz;
    graph_alloc_node_fn_t graph_add_alloc_node;
    graph_destroy_fn_t graph_destroy;
    graph_trim_fn_t graph_mem_trim;
    ctx_create_fn_t ctx_create_v1;
    ctx_create_fn_t ctx_create_v2;
    ctx_create3_fn_t ctx_create_v3;
    ctx_create4_fn_t ctx_create_v4;
    ctx_destroy_fn_t ctx_destroy_v1;
    ctx_destroy_fn_t ctx_destroy_v2;
    ctx_set_fn_t ctx_set_current;
    reset_fn_t primary_ctx_reset_v1;
    reset_fn_t primary_ctx_reset_v2;
    meminfo_v1_fn_t mem_get_info_v1;
    meminfo_fn_t mem_get_info;
    totmem_v1_fn_t dev_total_mem_v1;
    getproc_fn_t get_proc_address;
    getproc2_fn_t get_proc_address_v2;
    nvml_mem_fn_t nvml_mem_get_info;
    nvml_mem2_fn_t nvml_mem_get_info_v2;
};

struct kv {
    const char *key;
    const char *val;
};

typedef int (*sec_case_fn)(const struct shim_api *api, void *ctx);

static const char *g_so_path = "shim/build/libopenvgpu.so";
static int g_pass = 0;
static int g_fail = 0;

static unsigned int g_fake_next_ptr_v1 = 0x10000000u;
static unsigned long long g_fake_next_ptr = (1ULL << 32);
static unsigned long long g_fake_next_handle = 0x5000ULL;
static uintptr_t g_fake_next_obj = 0x90000ULL;
static size_t g_fake_alloc_calls = 0;
static size_t g_fake_forced_pitch = 0;
static CUcontext g_fake_cur_ctx = NULL;
static CUcontext g_fake_green_target_ctx = NULL;
static CUmemHandle g_fake_forced_import_handle = 0;
static int g_fake_import_loc_type = 1;
static int g_fake_import_loc_id = 0;
static size_t g_fake_ipc_range_size = 16 * MIB;
static size_t g_fake_ipc_close_calls = 0;
static CUdevice g_fake_cur_dev = 0;

static CUresult fake_cuCtxGetDevice(CUdevice *d) {
    if (d) *d = g_fake_cur_dev;
    return CUDA_SUCCESS;
}

static CUresult fake_cuCtxGetCurrent(CUcontext *pctx) {
    if (pctx) *pctx = g_fake_cur_ctx;
    return CUDA_SUCCESS;
}

static CUresult fake_cuCtxFromGreenCtx(CUcontext *pctx, void *green) {
    if (pctx) *pctx = (green == (void *)(uintptr_t)0x7777ULL) ? g_fake_green_target_ctx : NULL;
    return CUDA_SUCCESS;
}

static CUresult fake_cuStreamGetDevice(CUstream s, CUdevice *dev) {
    (void)s;
    if (dev) *dev = 0;
    return CUDA_SUCCESS;
}

static CUresult fake_cuStreamGetCtx_v2(CUstream s, CUcontext *pctx, void **pgreen) {
    if (s == (CUstream)(uintptr_t)0x5555ULL) {
        if (pctx) *pctx = NULL;
        if (pgreen) *pgreen = (void *)(uintptr_t)0x7777ULL;
        return CUDA_SUCCESS;
    }
    if (pctx) *pctx = g_fake_cur_ctx;
    if (pgreen) *pgreen = NULL;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemAlloc(CUdeviceptr_v1 *p, unsigned int n) {
    (void)n;
    g_fake_alloc_calls++;
    if (p) *p = __atomic_fetch_add(&g_fake_next_ptr_v1, 0x10000u, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemAlloc_v2(CUdeviceptr *p, size_t n) {
    (void)n;
    g_fake_alloc_calls++;
    if (p) *p = __atomic_fetch_add(&g_fake_next_ptr, 0x10000ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemFree(CUdeviceptr_v1 p) {
    (void)p;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemFree_v2(CUdeviceptr p) {
    (void)p;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemAllocPitch(CUdeviceptr_v1 *p, unsigned int *pitch, unsigned int w,
                                     unsigned int h, unsigned int elem) {
    (void)h;
    (void)elem;
    g_fake_alloc_calls++;
    if (p) *p = __atomic_fetch_add(&g_fake_next_ptr_v1, 0x10000u, __ATOMIC_RELAXED);
    if (pitch) *pitch = (w + 511u) & ~511u;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemAllocPitch_v2(CUdeviceptr *p, size_t *pitch, size_t w, size_t h, unsigned int elem) {
    (void)h;
    (void)elem;
    g_fake_alloc_calls++;
    if (p) *p = __atomic_fetch_add(&g_fake_next_ptr, 0x10000ULL, __ATOMIC_RELAXED);
    if (pitch) {
        if (g_fake_forced_pitch != 0) {
            *pitch = g_fake_forced_pitch;
        } else {
            *pitch = (w + 511U) & ~(size_t)511U;
        }
    }
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemAllocAsync(CUdeviceptr *p, size_t n, CUstream s) {
    (void)n;
    (void)s;
    if (p) *p = __atomic_fetch_add(&g_fake_next_ptr, 0x10000ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemFreeAsync(CUdeviceptr p, CUstream s) {
    (void)p;
    (void)s;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemAllocFromPoolAsync(CUdeviceptr *p, size_t n, CUpool pool, CUstream s) {
    (void)n;
    (void)pool;
    (void)s;
    if (p) *p = __atomic_fetch_add(&g_fake_next_ptr, 0x10000ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemPoolCreate(CUpool *pool, const void *props) {
    (void)props;
    if (pool) *pool = (CUpool)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemPoolDestroy(CUpool pool) {
    (void)pool;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemCreate(CUmemHandle *h, size_t n, const void *prop, unsigned long long flags) {
    (void)n;
    (void)prop;
    (void)flags;
    if (h) *h = __atomic_fetch_add(&g_fake_next_handle, 1ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemRelease(CUmemHandle h) {
    (void)h;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemMap(CUdeviceptr p, size_t n, size_t off, CUmemHandle h, unsigned long long flags) {
    (void)p;
    (void)n;
    (void)off;
    (void)h;
    (void)flags;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemUnmap(CUdeviceptr p, size_t n) {
    (void)p;
    (void)n;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemExportToShareableHandle(void *sh, CUmemHandle h, int htype, unsigned long long flags) {
    (void)htype;
    (void)flags;
    if (sh) *(int *)sh = (int)(h & 0x7fffULL) + 100;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemImportFromShareableHandle(CUmemHandle *h, void *os_handle, int htype) {
    (void)os_handle;
    (void)htype;
    if (h) {
        if (g_fake_forced_import_handle) *h = g_fake_forced_import_handle;
        else *h = __atomic_fetch_add(&g_fake_next_handle, 1ULL, __ATOMIC_RELAXED);
    }
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemGetAllocationPropertiesFromHandle(void *prop, CUmemHandle h) {
    (void)h;
    if (prop) {
        int loc[2] = {g_fake_import_loc_type, g_fake_import_loc_id};
        memcpy((char *)prop + 8, loc, sizeof loc);
    }
    return CUDA_SUCCESS;
}

static CUresult fake_cuIpcOpenMemHandle(CUdeviceptr *pdptr, CUipcMemHandle handle, unsigned int flags) {
    (void)handle;
    (void)flags;
    if (pdptr) *pdptr = __atomic_fetch_add(&g_fake_next_ptr, 0x100000ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuIpcCloseMemHandle(CUdeviceptr dptr) {
    (void)dptr;
    g_fake_ipc_close_calls++;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemGetAddressRange_v2(CUdeviceptr *pbase, size_t *psize, CUdeviceptr dptr) {
    if (pbase) *pbase = dptr;
    if (psize) *psize = g_fake_ipc_range_size;
    return CUDA_SUCCESS;
}

static CUresult fake_cuArrayCreate(CUarr *h, const arr_desc_v1 *d) {
    (void)d;
    if (h) *h = (CUarr)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuArrayCreate_v2(CUarr *h, const arr_desc *d) {
    (void)d;
    if (h) *h = (CUarr)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuArray3DCreate(CUarr *h, const arr3d_desc_v1 *d) {
    (void)d;
    if (h) *h = (CUarr)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuArray3DCreate_v2(CUarr *h, const arr3d_desc *d) {
    (void)d;
    if (h) *h = (CUarr)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuArrayDestroy(CUarr h) {
    (void)h;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemMapArrayAsync(CUarrayMapInfo *list, unsigned int count, CUstream stream) {
    (void)list;
    (void)count;
    (void)stream;
    return CUDA_SUCCESS;
}

static CUresult fake_cuGraphAddMemAllocNode(CUgraphNode *node, CUgraph graph, const CUgraphNode *deps,
                                            size_t ndeps, CUDA_MEM_ALLOC_NODE_PARAMS *params) {
    (void)graph;
    (void)deps;
    (void)ndeps;
    if (node) *node = (CUgraphNode)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    if (params) params->dptr = __atomic_fetch_add(&g_fake_next_ptr, 0x10000ULL, __ATOMIC_RELAXED);
    return CUDA_SUCCESS;
}

static CUresult fake_cuGraphDestroy(CUgraph graph) {
    (void)graph;
    return CUDA_SUCCESS;
}

static CUresult fake_cuDeviceGraphMemTrim(CUdevice dev) {
    (void)dev;
    return CUDA_SUCCESS;
}

static CUresult fake_cuCtxCreate(CUcontext *pctx, unsigned int flags, CUdevice dev) {
    (void)flags;
    (void)dev;
    CUcontext c = (CUcontext)__atomic_fetch_add(&g_fake_next_obj, 0x100ULL, __ATOMIC_RELAXED);
    g_fake_cur_ctx = c;
    if (pctx) *pctx = c;
    return CUDA_SUCCESS;
}

static CUresult fake_cuCtxCreate_v3(CUcontext *pctx, void *params, int nparams, unsigned int flags, CUdevice dev) {
    (void)params;
    (void)nparams;
    return fake_cuCtxCreate(pctx, flags, dev);
}

static CUresult fake_cuCtxCreate_v4(CUcontext *pctx, void *params, unsigned int flags, CUdevice dev) {
    (void)params;
    return fake_cuCtxCreate(pctx, flags, dev);
}

static CUresult fake_cuCtxDestroy(CUcontext ctx) {
    if (g_fake_cur_ctx == ctx) g_fake_cur_ctx = NULL;
    return CUDA_SUCCESS;
}

static CUresult fake_cuCtxSetCurrent(CUcontext ctx) {
    g_fake_cur_ctx = ctx;
    return CUDA_SUCCESS;
}

static CUresult fake_cuDevicePrimaryCtxReset(CUdevice dev) {
    (void)dev;
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemGetInfo(unsigned int *fre, unsigned int *tot) {
    if (fre) *fre = (unsigned int)(2048u * 1024u * 1024u);
    if (tot) *tot = (unsigned int)(3072u * 1024u * 1024u);
    return CUDA_SUCCESS;
}

static CUresult fake_cuMemGetInfo_v2(size_t *fre, size_t *tot) {
    if (fre) *fre = (size_t)(64ULL << 30);
    if (tot) *tot = (size_t)(80ULL << 30);
    return CUDA_SUCCESS;
}

static CUresult fake_cuDeviceTotalMem(unsigned int *bytes, CUdevice dev) {
    (void)dev;
    if (bytes) *bytes = (unsigned int)(3072u * 1024u * 1024u);
    return CUDA_SUCCESS;
}

static CUresult fake_cuGetProcAddress(const char *sym, void **pfn, int ver, cuuint64_t flags) {
    (void)flags;
    if (!pfn) return CUDA_SUCCESS;
    void *out = NULL;
    if (sym && !strcmp(sym, "cuMemAlloc")) {
        if (ver >= 3020) { alloc_fn_t f = fake_cuMemAlloc_v2; memcpy(&out, &f, sizeof out); }
        else { alloc_v1_fn_t f = fake_cuMemAlloc; memcpy(&out, &f, sizeof out); }
    } else if (sym && !strcmp(sym, "cuGetProcAddress")) {
        getproc_fn_t f = fake_cuGetProcAddress;
        memcpy(&out, &f, sizeof out);
    } else if (sym && !strcmp(sym, "cuCtxCreate")) {
        if (ver >= 13000) { ctx_create4_fn_t f = fake_cuCtxCreate_v4; memcpy(&out, &f, sizeof out); }
        else { ctx_create_fn_t f = fake_cuCtxCreate; memcpy(&out, &f, sizeof out); }
    } else if (sym && !strcmp(sym, "cuMemMapArrayAsync")) {
        map_array_fn_t f = fake_cuMemMapArrayAsync;
        memcpy(&out, &f, sizeof out);
    } else {
        alloc_fn_t f = fake_cuMemAlloc_v2;
        memcpy(&out, &f, sizeof out);
    }
    *pfn = out;
    return CUDA_SUCCESS;
}

static CUresult fake_cuGetProcAddress_v2(const char *sym, void **pfn, int ver, cuuint64_t flags, void *status) {
    (void)status;
    return fake_cuGetProcAddress(sym, pfn, ver, flags);
}

static nvmlReturn_t fake_nvmlDeviceGetIndex(nvmlDevice_t d, unsigned int *idx) {
    if (idx) *idx = (unsigned int)(uintptr_t)d;
    return 0;
}

static nvmlReturn_t fake_nvmlDeviceGetMemoryInfo(nvmlDevice_t d, nvmlMemory_t *m) {
    (void)d;
    if (m) {
        m->total = 80ULL << 30;
        m->free = 64ULL << 30;
        m->used = 16ULL << 30;
    }
    return 0;
}

static nvmlReturn_t fake_nvmlDeviceGetMemoryInfo_v2(nvmlDevice_t d, nvmlMemory_v2_t *m) {
    (void)d;
    if (m) {
        m->total = 80ULL << 30;
        m->reserved = 2ULL << 30;
        m->free = 64ULL << 30;
        m->used = 14ULL << 30;
    }
    return 0;
}

static void clear_vgpu_env(void) {
    unsetenv("VGPU_MEM_LIMIT_MB");
    unsetenv("VGPU_MEM_LIMIT");
    unsetenv("CUDA_DEVICE_MEMORY_LIMIT");
    unsetenv("VGPU_RESERVE");
    unsetenv("VGPU_SHARED");
    unsetenv("VGPU_SHARED_GROUP");
    unsetenv("CUDA_DEVICE_MEMORY_SHARED_CACHE");
    unsetenv("VGPU_LOG");
    for (int d = 0; d <= MAXDEV; d++) {
        char k[40];
        snprintf(k, sizeof k, "CUDA_DEVICE_MEMORY_LIMIT_%d", d);
        unsetenv(k);
    }
}

static int load_sym(void *h, const char *name, void *out_fn_ptr, size_t ptr_sz) {
    dlerror();
    void *sym = dlsym(h, name);
    const char *err = dlerror();
    if (!sym || err) {
        fprintf(stderr, "  dlsym(%s) failed: %s\n", name, err ? err : "NULL");
        return -1;
    }
    memcpy(out_fn_ptr, &sym, ptr_sz);
    return 0;
}

#define BIND_FAKE(API, SYM, FN) do {                 \
    void *fp_raw = NULL;                             \
    __typeof__(&(FN)) fp_typed = &(FN);              \
    memcpy(&fp_raw, &fp_typed, sizeof fp_raw);       \
    if (!(API)->bind_real((SYM), fp_raw)) {          \
        fprintf(stderr, "  bind_real(%s) failed\n", (SYM)); \
        return -1;                                   \
    }                                                \
} while (0)

static int init_shim_api(struct shim_api *api) {
    memset(api, 0, sizeof *api);
    api->handle = dlopen(g_so_path, RTLD_NOW | RTLD_LOCAL);
    if (!api->handle) {
        fprintf(stderr, "  dlopen(%s) failed: %s\n", g_so_path, dlerror());
        return -1;
    }
    if (load_sym(api->handle, "openvgpu_bind_real_for_test", &api->bind_real, sizeof api->bind_real) != 0 ||
        load_sym(api->handle, "openvgpu_shared_is_mapped", &api->shared_mapped, sizeof api->shared_mapped) != 0 ||
        load_sym(api->handle, "cuMemAlloc", &api->mem_alloc_v1, sizeof api->mem_alloc_v1) != 0 ||
        load_sym(api->handle, "cuMemAlloc_v2", &api->mem_alloc, sizeof api->mem_alloc) != 0 ||
        load_sym(api->handle, "cuMemFree", &api->mem_free_v1, sizeof api->mem_free_v1) != 0 ||
        load_sym(api->handle, "cuMemFree_v2", &api->mem_free, sizeof api->mem_free) != 0 ||
        load_sym(api->handle, "cuMemAllocPitch", &api->mem_alloc_pitch_v1, sizeof api->mem_alloc_pitch_v1) != 0 ||
        load_sym(api->handle, "cuMemAllocPitch_v2", &api->mem_alloc_pitch, sizeof api->mem_alloc_pitch) != 0 ||
        load_sym(api->handle, "cuMemAllocAsync", &api->mem_alloc_async, sizeof api->mem_alloc_async) != 0 ||
        load_sym(api->handle, "cuMemFreeAsync", &api->mem_free_async, sizeof api->mem_free_async) != 0 ||
        load_sym(api->handle, "cuMemAllocFromPoolAsync", &api->mem_alloc_from_pool, sizeof api->mem_alloc_from_pool) != 0 ||
        load_sym(api->handle, "cuMemPoolCreate", &api->mem_pool_create, sizeof api->mem_pool_create) != 0 ||
        load_sym(api->handle, "cuMemPoolDestroy", &api->mem_pool_destroy, sizeof api->mem_pool_destroy) != 0 ||
        load_sym(api->handle, "cuMemCreate", &api->mem_create, sizeof api->mem_create) != 0 ||
        load_sym(api->handle, "cuMemRelease", &api->mem_release, sizeof api->mem_release) != 0 ||
        load_sym(api->handle, "cuMemMap", &api->mem_map, sizeof api->mem_map) != 0 ||
        load_sym(api->handle, "cuMemUnmap", &api->mem_unmap, sizeof api->mem_unmap) != 0 ||
        load_sym(api->handle, "cuMemExportToShareableHandle", &api->mem_export, sizeof api->mem_export) != 0 ||
        load_sym(api->handle, "cuMemImportFromShareableHandle", &api->mem_import, sizeof api->mem_import) != 0 ||
        load_sym(api->handle, "cuIpcOpenMemHandle", &api->ipc_open_v1, sizeof api->ipc_open_v1) != 0 ||
        load_sym(api->handle, "cuIpcOpenMemHandle_v2", &api->ipc_open_v2, sizeof api->ipc_open_v2) != 0 ||
        load_sym(api->handle, "cuIpcCloseMemHandle", &api->ipc_close, sizeof api->ipc_close) != 0 ||
        load_sym(api->handle, "cuArrayCreate", &api->array_create_v1, sizeof api->array_create_v1) != 0 ||
        load_sym(api->handle, "cuArrayCreate_v2", &api->array_create_v2, sizeof api->array_create_v2) != 0 ||
        load_sym(api->handle, "cuArray3DCreate", &api->array3d_create_v1, sizeof api->array3d_create_v1) != 0 ||
        load_sym(api->handle, "cuArray3DCreate_v2", &api->array3d_create_v2, sizeof api->array3d_create_v2) != 0 ||
        load_sym(api->handle, "cuArrayDestroy", &api->array_destroy, sizeof api->array_destroy) != 0 ||
        load_sym(api->handle, "cuMemMapArrayAsync", &api->map_array_async, sizeof api->map_array_async) != 0 ||
        load_sym(api->handle, "cuMemMapArrayAsync_ptsz", &api->map_array_async_ptsz, sizeof api->map_array_async_ptsz) != 0 ||
        load_sym(api->handle, "cuGraphAddMemAllocNode", &api->graph_add_alloc_node, sizeof api->graph_add_alloc_node) != 0 ||
        load_sym(api->handle, "cuGraphDestroy", &api->graph_destroy, sizeof api->graph_destroy) != 0 ||
        load_sym(api->handle, "cuDeviceGraphMemTrim", &api->graph_mem_trim, sizeof api->graph_mem_trim) != 0 ||
        load_sym(api->handle, "cuCtxCreate", &api->ctx_create_v1, sizeof api->ctx_create_v1) != 0 ||
        load_sym(api->handle, "cuCtxCreate_v2", &api->ctx_create_v2, sizeof api->ctx_create_v2) != 0 ||
        load_sym(api->handle, "cuCtxCreate_v3", &api->ctx_create_v3, sizeof api->ctx_create_v3) != 0 ||
        load_sym(api->handle, "cuCtxCreate_v4", &api->ctx_create_v4, sizeof api->ctx_create_v4) != 0 ||
        load_sym(api->handle, "cuCtxDestroy", &api->ctx_destroy_v1, sizeof api->ctx_destroy_v1) != 0 ||
        load_sym(api->handle, "cuCtxDestroy_v2", &api->ctx_destroy_v2, sizeof api->ctx_destroy_v2) != 0 ||
        load_sym(api->handle, "cuCtxSetCurrent", &api->ctx_set_current, sizeof api->ctx_set_current) != 0 ||
        load_sym(api->handle, "cuDevicePrimaryCtxReset", &api->primary_ctx_reset_v1, sizeof api->primary_ctx_reset_v1) != 0 ||
        load_sym(api->handle, "cuDevicePrimaryCtxReset_v2", &api->primary_ctx_reset_v2, sizeof api->primary_ctx_reset_v2) != 0 ||
        load_sym(api->handle, "cuMemGetInfo", &api->mem_get_info_v1, sizeof api->mem_get_info_v1) != 0 ||
        load_sym(api->handle, "cuMemGetInfo_v2", &api->mem_get_info, sizeof api->mem_get_info) != 0 ||
        load_sym(api->handle, "cuDeviceTotalMem", &api->dev_total_mem_v1, sizeof api->dev_total_mem_v1) != 0 ||
        load_sym(api->handle, "cuGetProcAddress", &api->get_proc_address, sizeof api->get_proc_address) != 0 ||
        load_sym(api->handle, "cuGetProcAddress_v2", &api->get_proc_address_v2, sizeof api->get_proc_address_v2) != 0 ||
        load_sym(api->handle, "nvmlDeviceGetMemoryInfo", &api->nvml_mem_get_info, sizeof api->nvml_mem_get_info) != 0 ||
        load_sym(api->handle, "nvmlDeviceGetMemoryInfo_v2", &api->nvml_mem_get_info_v2,
                 sizeof api->nvml_mem_get_info_v2) != 0) {
        return -1;
    }

    BIND_FAKE(api, "cuCtxGetDevice", fake_cuCtxGetDevice);
    BIND_FAKE(api, "cuCtxGetCurrent", fake_cuCtxGetCurrent);
    BIND_FAKE(api, "cuCtxFromGreenCtx", fake_cuCtxFromGreenCtx);
    BIND_FAKE(api, "cuStreamGetDevice", fake_cuStreamGetDevice);
    BIND_FAKE(api, "cuStreamGetCtx_v2", fake_cuStreamGetCtx_v2);
    BIND_FAKE(api, "cuMemAlloc", fake_cuMemAlloc);
    BIND_FAKE(api, "cuMemAlloc_v2", fake_cuMemAlloc_v2);
    BIND_FAKE(api, "cuMemFree", fake_cuMemFree);
    BIND_FAKE(api, "cuMemFree_v2", fake_cuMemFree_v2);
    BIND_FAKE(api, "cuMemAllocPitch", fake_cuMemAllocPitch);
    BIND_FAKE(api, "cuMemAllocPitch_v2", fake_cuMemAllocPitch_v2);
    BIND_FAKE(api, "cuMemAllocAsync", fake_cuMemAllocAsync);
    BIND_FAKE(api, "cuMemFreeAsync", fake_cuMemFreeAsync);
    BIND_FAKE(api, "cuMemAllocFromPoolAsync", fake_cuMemAllocFromPoolAsync);
    BIND_FAKE(api, "cuMemPoolCreate", fake_cuMemPoolCreate);
    BIND_FAKE(api, "cuMemPoolDestroy", fake_cuMemPoolDestroy);
    BIND_FAKE(api, "cuMemCreate", fake_cuMemCreate);
    BIND_FAKE(api, "cuMemRelease", fake_cuMemRelease);
    BIND_FAKE(api, "cuMemMap", fake_cuMemMap);
    BIND_FAKE(api, "cuMemUnmap", fake_cuMemUnmap);
    BIND_FAKE(api, "cuMemExportToShareableHandle", fake_cuMemExportToShareableHandle);
    BIND_FAKE(api, "cuMemImportFromShareableHandle", fake_cuMemImportFromShareableHandle);
    BIND_FAKE(api, "cuMemGetAllocationPropertiesFromHandle", fake_cuMemGetAllocationPropertiesFromHandle);
    BIND_FAKE(api, "cuIpcOpenMemHandle", fake_cuIpcOpenMemHandle);
    BIND_FAKE(api, "cuIpcOpenMemHandle_v2", fake_cuIpcOpenMemHandle);
    BIND_FAKE(api, "cuIpcCloseMemHandle", fake_cuIpcCloseMemHandle);
    BIND_FAKE(api, "cuMemGetAddressRange_v2", fake_cuMemGetAddressRange_v2);
    BIND_FAKE(api, "cuArrayCreate", fake_cuArrayCreate);
    BIND_FAKE(api, "cuArrayCreate_v2", fake_cuArrayCreate_v2);
    BIND_FAKE(api, "cuArray3DCreate", fake_cuArray3DCreate);
    BIND_FAKE(api, "cuArray3DCreate_v2", fake_cuArray3DCreate_v2);
    BIND_FAKE(api, "cuArrayDestroy", fake_cuArrayDestroy);
    BIND_FAKE(api, "cuMemMapArrayAsync", fake_cuMemMapArrayAsync);
    BIND_FAKE(api, "cuMemMapArrayAsync_ptsz", fake_cuMemMapArrayAsync);
    BIND_FAKE(api, "cuGraphAddMemAllocNode", fake_cuGraphAddMemAllocNode);
    BIND_FAKE(api, "cuGraphDestroy", fake_cuGraphDestroy);
    BIND_FAKE(api, "cuDeviceGraphMemTrim", fake_cuDeviceGraphMemTrim);
    BIND_FAKE(api, "cuCtxCreate", fake_cuCtxCreate);
    BIND_FAKE(api, "cuCtxCreate_v2", fake_cuCtxCreate);
    BIND_FAKE(api, "cuCtxCreate_v3", fake_cuCtxCreate_v3);
    BIND_FAKE(api, "cuCtxCreate_v4", fake_cuCtxCreate_v4);
    BIND_FAKE(api, "cuCtxDestroy", fake_cuCtxDestroy);
    BIND_FAKE(api, "cuCtxDestroy_v2", fake_cuCtxDestroy);
    BIND_FAKE(api, "cuCtxSetCurrent", fake_cuCtxSetCurrent);
    BIND_FAKE(api, "cuDevicePrimaryCtxReset", fake_cuDevicePrimaryCtxReset);
    BIND_FAKE(api, "cuDevicePrimaryCtxReset_v2", fake_cuDevicePrimaryCtxReset);
    BIND_FAKE(api, "cuMemGetInfo", fake_cuMemGetInfo);
    BIND_FAKE(api, "cuMemGetInfo_v2", fake_cuMemGetInfo_v2);
    BIND_FAKE(api, "cuDeviceTotalMem", fake_cuDeviceTotalMem);
    BIND_FAKE(api, "cuGetProcAddress", fake_cuGetProcAddress);
    BIND_FAKE(api, "cuGetProcAddress_v2", fake_cuGetProcAddress_v2);
    BIND_FAKE(api, "nvmlDeviceGetIndex", fake_nvmlDeviceGetIndex);
    BIND_FAKE(api, "nvmlDeviceGetMemoryInfo", fake_nvmlDeviceGetMemoryInfo);
    BIND_FAKE(api, "nvmlDeviceGetMemoryInfo_v2", fake_nvmlDeviceGetMemoryInfo_v2);
    return 0;
}

static int run_forked(const char *name, mode_t child_umask, const struct kv *envs, sec_case_fn fn, void *ctx) {
    fflush(stdout);
    fflush(stderr);
    pid_t pid = fork();
    if (pid < 0) {
        fprintf(stderr, "FAIL [%s]: fork() failed: %s\n", name, strerror(errno));
        g_fail++;
        return 0;
    }
    if (pid == 0) {
        alarm(15);
        umask(child_umask);
        clear_vgpu_env();
        if (envs) {
            for (size_t i = 0; envs[i].key != NULL; i++) {
                if (setenv(envs[i].key, envs[i].val, 1) != 0) {
                    fprintf(stderr, "FAIL [%s]: setenv(%s) failed\n", name, envs[i].key);
                    fflush(stderr);
                    _exit(2);
                }
            }
        }
        struct shim_api api;
        if (init_shim_api(&api) != 0) {
            fflush(stderr);
            _exit(2);
        }
        int rc = fn(&api, ctx);
        fflush(stdout);
        fflush(stderr);
        _exit(rc == 0 ? 0 : 1);
    }

    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) {
            fprintf(stderr, "FAIL [%s]: waitpid() failed: %s\n", name, strerror(errno));
            g_fail++;
            return 0;
        }
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        fprintf(stderr, "FAIL [%s]: child status=%d (exited=%d code=%d sig=%d)\n",
                name, status, WIFEXITED(status),
                WIFEXITED(status) ? WEXITSTATUS(status) : -1,
                WIFSIGNALED(status) ? WTERMSIG(status) : -1);
        g_fail++;
        return 0;
    }
    g_pass++;
    return 1;
}

static int assert_free_mb(const struct shim_api *api, size_t expected_free_bytes, const char *step) {
    size_t fre = 0, tot = 0;
    if (api->mem_get_info(&fre, &tot) != CUDA_SUCCESS) {
        fprintf(stderr, "  [%s] cuMemGetInfo_v2 failed\n", step);
        return 0;
    }
    if (fre != expected_free_bytes) {
        fprintf(stderr, "  [%s] free bytes mismatch: got %zu expected %zu (tot=%zu)\n",
                step, fre, expected_free_bytes, tot);
        return 0;
    }
    return 1;
}

/* 1. Rejected VGPU_SHARED must refuse mapping and fail closed without per-process fallback. */
static int case_shared_not_mapped(const struct shim_api *api, void *ctx) {
    (void)ctx;
    if (api->shared_mapped() != 0) {
        fprintf(stderr, "  expected VGPU_SHARED mapping to be refused\n");
        return 1;
    }
    unsigned long long ptr = 0;
    if (api->mem_alloc(&ptr, 1 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) {
        fprintf(stderr, "  expected fail-closed OOM when required VGPU_SHARED is unavailable\n");
        return 1;
    }
    if (!assert_free_mb(api, 0, "shared_fail_closed_free_zero")) return 1;
    return 0;
}

/* 2 & 3. Newly created VGPU_SHARED file mode must match expected strict mode (0600 or 0660). */
struct mode_expect {
    const char *path;
    mode_t expected_mode;
};

static int case_shared_mode_check(const struct shim_api *api, void *ctx) {
    const struct mode_expect *me = (const struct mode_expect *)ctx;
    if (api->shared_mapped() != 1) {
        fprintf(stderr, "  expected VGPU_SHARED (%s) to map cleanly\n", me->path);
        return 1;
    }
    struct stat st;
    if (lstat(me->path, &st) != 0) {
        fprintf(stderr, "  lstat(%s) failed: %s\n", me->path, strerror(errno));
        return 1;
    }
    if (!S_ISREG(st.st_mode)) {
        fprintf(stderr, "  expected regular file at %s\n", me->path);
        return 1;
    }
    mode_t actual = st.st_mode & 0777;
    if (actual != me->expected_mode) {
        fprintf(stderr, "  mode mismatch on %s: got 0%03o expected 0%03o\n",
                me->path, (unsigned)actual, (unsigned)me->expected_mode);
        return 1;
    }
    if ((actual & 0007) != 0) {
        fprintf(stderr, "  world permission bits leaked on %s: 0%03o\n", me->path, (unsigned)actual);
        return 1;
    }
    unsigned long long ptr = 0;
    if (api->mem_alloc(&ptr, 8 * MIB) != CUDA_SUCCESS) {
        fprintf(stderr, "  expected 8 MiB alloc on valid VGPU_SHARED to succeed\n");
        return 1;
    }
    return 0;
}

/* 5. Integer overflow and underflow attacks across cuMemAlloc_v2, cuMemAllocPitch_v2, cuMemUnmap, give_room. */
static int case_integer_overflow_defenses(const struct shim_api *api, void *ctx) {
    (void)ctx;
    unsigned long long legit = 0;
    if (api->mem_alloc(&legit, 16 * MIB) != CUDA_SUCCESS) {
        fprintf(stderr, "  initial 16 MiB alloc failed\n");
        return 1;
    }
    size_t calls_before = g_fake_alloc_calls;
    unsigned long long bogus = 0;

    if (api->mem_alloc(&bogus, SIZE_MAX) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    if (api->mem_alloc(&bogus, (size_t)(UINT64_MAX - 64ULL)) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    size_t wrap_n = (size_t)(UINT64_MAX - (24 * MIB) + (4 * MIB) + 1ULL);
    if (api->mem_alloc(&bogus, wrap_n) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    if (g_fake_alloc_calls != calls_before) return 1;

    size_t pitch = 0;
    if (api->mem_alloc_pitch(&bogus, &pitch, SIZE_MAX - 16U, 4U, 4U) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    if (api->mem_alloc_pitch(&bogus, &pitch, (size_t)(1ULL << 34), (size_t)(1ULL << 32), 4U) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    if (g_fake_alloc_calls != calls_before) return 1;

    g_fake_forced_pitch = (size_t)(1ULL << 40);
    if (api->mem_alloc_pitch(&bogus, &pitch, 512U, (size_t)(1ULL << 25), 4U) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    g_fake_forced_pitch = (size_t)(1ULL << 54);
    if (api->mem_alloc_pitch(&bogus, &pitch, 512U, 4096U, 4U) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    g_fake_forced_pitch = 0;

    if (api->mem_unmap(UINT64_MAX - 2047ULL, 8192U) != CUDA_SUCCESS) return 1;

    if (!assert_free_mb(api, 40 * MIB, "overflow_accounting_intact")) return 1;

    if (api->mem_free(legit) != CUDA_SUCCESS) return 1;
    if (api->mem_free(0xdeadbeefULL) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 56 * MIB, "free_accounting_intact")) return 1;
    return 0;
}

/* 6. Corrupted shared memory slot with UINT64_MAX saturates shared_sum instead of wrapping to 0. */
static int case_corrupted_shared_slot_saturation(const struct shim_api *api, void *ctx) {
    const char *shm_path = (const char *)ctx;
    if (api->shared_mapped() != 1) return 1;
    unsigned long long p0 = 0;
    if (api->mem_alloc(&p0, 4 * MIB) != CUDA_SUCCESS) return 1;

    int fd = open(shm_path, O_RDWR);
    if (fd < 0) return 1;
    struct shreg_mirror *reg = mmap(NULL, sizeof *reg, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (reg == MAP_FAILED || reg->magic != SHMAGIC) return 1;

    int peer_pid = (int)getppid();
    int poisoned = 0;
    for (int i = 0; i < NSLOT && poisoned < 2; i++) {
        if (reg->s[i].pid == 0) {
            reg->s[i].pid = peer_pid;
            reg->s[i].used[0] = (poisoned == 0) ? UINT64_MAX : (32 * MIB);
            poisoned++;
        }
    }
    munmap(reg, sizeof *reg);
    if (poisoned < 2) return 1;

    unsigned long long p1 = 0;
    if (api->mem_alloc(&p1, 1 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) return 1;
    if (!assert_free_mb(api, 0, "corrupted_slot_saturated")) return 1;
    return 0;
}

/* 8. Finding 1 exploit regression: cuDevicePrimaryCtxReset must not wipe explicit contexts or pools. */
static int case_ctx_and_pool_ownership_isolation(const struct shim_api *api, void *ctx) {
    (void)ctx;
    g_fake_cur_ctx = NULL;

    /* 16 MiB on primary context */
    CUdeviceptr p_prim = 0;
    if (api->mem_alloc(&p_prim, 16 * MIB) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 48 * MIB, "after_prim_alloc")) return 1;

    /* Explicit context ctx1 allocates 16 MiB ptr + 16 MiB 2D array (2048 x 2048 x 4B) */
    CUcontext ctx1 = NULL;
    if (api->ctx_create_v2(&ctx1, 0, 0) != CUDA_SUCCESS || !ctx1) return 1;
    CUdeviceptr p_ctx1 = 0;
    if (api->mem_alloc(&p_ctx1, 16 * MIB) != CUDA_SUCCESS) return 1;
    arr_desc ad = {2048, 2048, 0x0a, 1};
    CUarr arr_ctx1 = NULL;
    if (api->array_create_v2(&arr_ctx1, &ad) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 16 * MIB, "after_ctx1_allocs")) return 1;

    /* Explicit memory pool allocates 12 MiB */
    if (api->ctx_set_current(NULL) != CUDA_SUCCESS) return 1;
    CUmemPoolProps props;
    memset(&props, 0, sizeof props);
    props.allocType = 1;
    props.locType = 1;
    props.locId = 0;
    CUpool pool1 = NULL;
    if (api->mem_pool_create(&pool1, &props) != CUDA_SUCCESS || !pool1) return 1;
    CUdeviceptr p_pool1 = 0;
    if (api->mem_alloc_from_pool(&p_pool1, 12 * MIB, pool1, NULL) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 4 * MIB, "after_pool1_alloc")) return 1;

    /* Exploit attempt: reset primary context via both v2 and v1 symbols */
    if (api->primary_ctx_reset_v2(0) != CUDA_SUCCESS) return 1;
    if (api->primary_ctx_reset_v1(0) != CUDA_SUCCESS) return 1;
    /* Only the 16 MiB primary allocation may be refunded: 44 MiB remains charged, 20 MiB free */
    if (!assert_free_mb(api, 20 * MIB, "after_primary_reset_isolation")) return 1;

    if (api->ctx_set_current(ctx1) != CUDA_SUCCESS) return 1;
    CUdeviceptr p_over = 0;
    if (api->mem_alloc(&p_over, 24 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) {
        fprintf(stderr, "  primary reset allowed explicit context to exceed cap!\n");
        return 1;
    }

    /* Destroying ctx1 refunds its 32 MiB (16 MiB ptr + 16 MiB array) */
    if (api->ctx_destroy_v2(ctx1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 52 * MIB, "after_ctx1_destroy")) return 1;

    /* The driver keeps a destroyed pool's memory until its allocations are freed, so 12 MiB stay charged */
    if (api->mem_pool_destroy(pool1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 52 * MIB, "after_pool1_destroy")) return 1;
    if (api->mem_alloc(&p_over, 60 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) {
        fprintf(stderr, "  destroying a pool in use allowed the cap to be exceeded!\n");
        return 1;
    }
    if (api->mem_free(p_pool1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "after_pool1_allocation_freed")) return 1;

    /* Verify cuCtxCreate_v3 and cuCtxCreate_v4 + ABI v1 cuCtxDestroy ownership */
    CUcontext ctx3 = NULL, ctx4 = NULL;
    if (api->ctx_create_v3(&ctx3, NULL, 0, 0, 0) != CUDA_SUCCESS) return 1;
    CUdeviceptr p3 = 0;
    if (api->mem_alloc(&p3, 8 * MIB) != CUDA_SUCCESS) return 1;
    if (api->ctx_create_v4(&ctx4, NULL, 0, 0) != CUDA_SUCCESS) return 1;
    CUdeviceptr p4 = 0;
    if (api->mem_alloc(&p4, 8 * MIB) != CUDA_SUCCESS) return 1;
    if (api->primary_ctx_reset_v2(0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 48 * MIB, "ctx3_ctx4_survive_primary_reset")) return 1;
    if (api->ctx_destroy_v1(ctx3) != CUDA_SUCCESS) return 1;
    if (api->ctx_destroy_v1(ctx4) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "ctx3_ctx4_destroyed")) return 1;
    return 0;
}

/* 9. Finding 2 & 7d exploit regression: VMM export/import, handle reuse, partial unmap, and legacy IPC. */
static int case_vmm_export_import_partial_unmap_and_ipc(const struct shim_api *api, void *ctx) {
    (void)ctx;

    /* 2a. Exported VMM handle stays pinned after cuMemRelease */
    int prop_dev[6] = {1, 2, 1, 0, 0, 0};
    CUmemHandle h_exp = 0;
    if (api->mem_create(&h_exp, 20 * MIB, prop_dev, 0) != CUDA_SUCCESS) return 1;
    int os_fd = -1;
    if (api->mem_export(&os_fd, h_exp, 1, 0) != CUDA_SUCCESS || os_fd < 0) return 1;
    if (api->mem_release(h_exp) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 44 * MIB, "exported_vmm_pinned_after_release")) return 1;

    /* 2b. Imported VMM handle reusing the exact freed handle ID h_exp must not collide and must charge at map */
    g_fake_forced_import_handle = h_exp;
    g_fake_import_loc_type = 1;
    g_fake_import_loc_id = 0;
    CUmemHandle h_imp = 0;
    if (api->mem_import(&h_imp, (void *)(uintptr_t)os_fd, 1) != CUDA_SUCCESS || h_imp != h_exp) return 1;
    g_fake_forced_import_handle = 0;

    CUdeviceptr va_base = 0x200000000ULL;
    if (api->mem_map(va_base, 48 * MIB, 0, h_imp, 0) != CUDA_ERROR_OUT_OF_MEMORY) {
        fprintf(stderr, "  over-cap imported VMM map was not blocked!\n");
        return 1;
    }
    if (!assert_free_mb(api, 44 * MIB, "after_rejected_import_map")) return 1;

    if (api->mem_map(va_base, 16 * MIB, 0, h_imp, 0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 28 * MIB, "after_imported_16mb_map")) return 1;
    if (api->mem_release(h_imp) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 28 * MIB, "imported_still_mapped_after_release")) return 1;

    /* 7d. Partial sub-range cuMemUnmap: left trim, middle hole split, right trim, final unmap */
    if (api->mem_unmap(va_base, 4 * MIB) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 28 * MIB, "partial_unmap_left_trim")) return 1;

    if (api->mem_unmap(va_base + 8 * MIB, 4 * MIB) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 28 * MIB, "partial_unmap_middle_hole")) return 1;

    if (api->mem_unmap(va_base + 12 * MIB, 4 * MIB) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 28 * MIB, "partial_unmap_right_piece")) return 1;

    if (api->mem_unmap(va_base + 4 * MIB, 4 * MIB) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 44 * MIB, "partial_unmap_complete_refund")) return 1;

    /* 2c. Legacy CUDA IPC open/close enforcement */
    CUipcMemHandle ipc_h;
    memset(&ipc_h, 0x42, sizeof ipc_h);
    g_fake_ipc_range_size = 48 * MIB;
    size_t closes_before = g_fake_ipc_close_calls;
    CUdeviceptr ipc_over = 0;
    if (api->ipc_open_v2(&ipc_over, ipc_h, 1) != CUDA_ERROR_OUT_OF_MEMORY || ipc_over != 0) {
        fprintf(stderr, "  over-cap cuIpcOpenMemHandle_v2 was not blocked!\n");
        return 1;
    }
    if (g_fake_ipc_close_calls != closes_before + 1) {
        fprintf(stderr, "  expected rollback cuIpcCloseMemHandle on over-cap IPC open\n");
        return 1;
    }

    g_fake_ipc_range_size = 16 * MIB;
    CUdeviceptr ipc_p2 = 0, ipc_p1 = 0;
    if (api->ipc_open_v2(&ipc_p2, ipc_h, 1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 28 * MIB, "after_ipc_open_v2")) return 1;

    g_fake_ipc_range_size = 8 * MIB;
    if (api->ipc_open_v1(&ipc_p1, ipc_h, 1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 20 * MIB, "after_ipc_open_v1")) return 1;

    if (api->ipc_close(ipc_p2) != CUDA_SUCCESS) return 1;
    if (api->ipc_close(ipc_p1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 44 * MIB, "after_ipc_close_both")) return 1;
    return 0;
}

/* 10. Finding 3 exploit regression: sparse CUDA arrays + cuMemMapArrayAsync / _ptsz VMM refcounting. */
static int case_sparse_array_vmm_binding(const struct shim_api *api, void *ctx) {
    (void)ctx;

    /* Sparse 3D FP32x4 array has 0 initial HBM charge */
    arr3d_desc sd = {4096, 4096, 1, 0x20, 4, ARRAY_SPARSE};
    CUarr sarr = NULL;
    if (api->array3d_create_v2(&sarr, &sd) != CUDA_SUCCESS || !sarr) return 1;
    if (!assert_free_mb(api, 64 * MIB, "sparse_array_zero_initial_charge")) return 1;

    int prop_dev[6] = {1, 0, 1, 0, 0, 0};
    CUmemHandle h_tile = 0;
    if (api->mem_create(&h_tile, 32 * MIB, prop_dev, 0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 32 * MIB, "after_tile_vmm_create")) return 1;

    /* Bind 1024 x 1024 x 16B = 16 MiB tile via cuMemMapArrayAsync, then immediately release h_tile */
    CUarrayMapInfo mi;
    memset(&mi, 0, sizeof mi);
    mi.resourceType = 0;
    mi.resource.array = sarr;
    mi.subresourceType = 0;
    mi.subresource.sparseLevel.extentWidth = 1024;
    mi.subresource.sparseLevel.extentHeight = 1024;
    mi.subresource.sparseLevel.extentDepth = 1;
    mi.memOperationType = MEM_OP_MAP;
    mi.memHandle.memHandle = h_tile;
    if (api->map_array_async(&mi, 1, NULL) != CUDA_SUCCESS) return 1;

    if (api->mem_release(h_tile) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 32 * MIB, "sparse_tile_pinned_after_handle_release")) return 1;

    /* Unmapping an unmapped tile coordinate must NOT spoof-refund h_tile */
    CUarrayMapInfo spoof = mi;
    spoof.memOperationType = MEM_OP_UNMAP;
    spoof.memHandle.memHandle = 0;
    spoof.subresource.sparseLevel.offsetX = 1024;
    if (api->map_array_async(&spoof, 1, NULL) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 32 * MIB, "spoofed_tile_unmap_ignored")) return 1;

    /* Unmapping only a partial sub-extent (512 x 512 = 4 MiB < 16 MiB) keeps backing alive */
    CUarrayMapInfo part = mi;
    part.memOperationType = MEM_OP_UNMAP;
    part.memHandle.memHandle = 0;
    part.subresource.sparseLevel.extentWidth = 512;
    part.subresource.sparseLevel.extentHeight = 512;
    if (api->map_array_async_ptsz(&part, 1, NULL) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 32 * MIB, "partial_tile_unmap_keeps_backing")) return 1;

    /* Unmapping remaining tile extent releases the final VMM backing reference */
    CUarrayMapInfo full_unmap = mi;
    full_unmap.memOperationType = MEM_OP_UNMAP;
    full_unmap.memHandle.memHandle = 0;
    if (api->map_array_async_ptsz(&full_unmap, 1, NULL) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "full_tile_unmap_refunds_backing")) return 1;

    /* Also verify cuArrayDestroy sweeps remaining bound VMM handles automatically */
    CUmemHandle h_tile2 = 0;
    if (api->mem_create(&h_tile2, 16 * MIB, prop_dev, 0) != CUDA_SUCCESS) return 1;
    mi.memOperationType = MEM_OP_MAP;
    mi.memHandle.memHandle = h_tile2;
    if (api->map_array_async(&mi, 1, NULL) != CUDA_SUCCESS) return 1;
    if (api->mem_release(h_tile2) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 48 * MIB, "second_tile_pinned")) return 1;

    if (api->array_destroy(sarr) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "array_destroy_swept_bound_tiles")) return 1;
    return 0;
}

/* 11. Finding 4 regression: ABI v1 symbols, swap_proc flags/minver, RTLD_NEXT, and cuGraphAddMemAllocNode. */
static int case_three_door_abi_v1_getproc_and_graph_alloc(const struct shim_api *api, void *ctx) {
    (void)ctx;

    /* 4a. ABI v1 32-bit CUDA entrypoints */
    unsigned int tot_v1 = 0, fre_v1 = 0;
    if (api->dev_total_mem_v1(&tot_v1, 0) != CUDA_SUCCESS || tot_v1 != 64u * (unsigned int)MIB) return 1;

    CUdeviceptr_v1 p1 = 0, p_pitch1 = 0;
    unsigned int pitch1 = 0;
    if (api->mem_alloc_v1(&p1, 8u * (unsigned int)MIB) != CUDA_SUCCESS) return 1;
    if (api->mem_alloc_pitch_v1(&p_pitch1, &pitch1, 1024u, 4096u, 4u) != CUDA_SUCCESS) return 1;
    arr_desc_v1 ad1 = {1024u, 1024u, 0x0au, 1u};
    CUarr a1 = NULL;
    if (api->array_create_v1(&a1, &ad1) != CUDA_SUCCESS) return 1;
    arr3d_desc_v1 a3d1 = {512u, 512u, 4u, 0x0au, 1u, 0u};
    CUarr a2 = NULL;
    if (api->array3d_create_v1(&a2, &a3d1) != CUDA_SUCCESS) return 1;

    if (api->mem_get_info_v1(&fre_v1, &tot_v1) != CUDA_SUCCESS) return 1;
    if (tot_v1 != 64u * (unsigned int)MIB || fre_v1 != 44u * (unsigned int)MIB) return 1;

    if (api->mem_free_v1(p1) != CUDA_SUCCESS) return 1;
    if (api->mem_free_v1(p_pitch1) != CUDA_SUCCESS) return 1;
    if (api->primary_ctx_reset_v1(0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "abi_v1_cleanup_complete")) return 1;

    /* 4b. swap_proc via cuGetProcAddress and cuGetProcAddress_v2 */
    void *fn_out = NULL;
    void *exp_alloc_v2 = NULL, *exp_alloc_v1 = NULL, *exp_getproc_v2 = NULL, *exp_getproc_v1 = NULL;
    void *exp_ctx_v4 = NULL, *exp_ctx_v2 = NULL, *exp_map_arr_ptsz = NULL;
    memcpy(&exp_alloc_v2, &api->mem_alloc, sizeof exp_alloc_v2);
    memcpy(&exp_alloc_v1, &api->mem_alloc_v1, sizeof exp_alloc_v1);
    memcpy(&exp_getproc_v2, &api->get_proc_address_v2, sizeof exp_getproc_v2);
    memcpy(&exp_getproc_v1, &api->get_proc_address, sizeof exp_getproc_v1);
    memcpy(&exp_ctx_v4, &api->ctx_create_v4, sizeof exp_ctx_v4);
    memcpy(&exp_ctx_v2, &api->ctx_create_v2, sizeof exp_ctx_v2);
    memcpy(&exp_map_arr_ptsz, &api->map_array_async_ptsz, sizeof exp_map_arr_ptsz);

    /* PTDS_FLAG on stream-independent cuMemAlloc must still return cuMemAlloc_v2 hook */
    if (api->get_proc_address("cuMemAlloc", &fn_out, 12000, PTDS_FLAG) != CUDA_SUCCESS || fn_out != exp_alloc_v2) {
        fprintf(stderr, "  swap_proc bypassed cuMemAlloc under PTDS_FLAG!\n");
        return 1;
    }
    /* ver < 3020 must select ABI v1 cuMemAlloc hook */
    if (api->get_proc_address("cuMemAlloc", &fn_out, 2000, 0) != CUDA_SUCCESS || fn_out != exp_alloc_v1) return 1;
    /* ver >= 11030 on cuGetProcAddress must select cuGetProcAddress_v2 (5-arg ABI), ver < 11030 selects v1 */
    if (api->get_proc_address("cuGetProcAddress", &fn_out, 12000, 0) != CUDA_SUCCESS || fn_out != exp_getproc_v2) return 1;
    if (api->get_proc_address("cuGetProcAddress", &fn_out, 11020, 0) != CUDA_SUCCESS || fn_out != exp_getproc_v1) return 1;
    /* Highest minver <= ver selection on cuCtxCreate (v2 at 12000, v4 at 13000) */
    if (api->get_proc_address_v2("cuCtxCreate", &fn_out, 13000, 0, NULL) != CUDA_SUCCESS || fn_out != exp_ctx_v4) return 1;
    if (api->get_proc_address_v2("cuCtxCreate", &fn_out, 12000, 0, NULL) != CUDA_SUCCESS || fn_out != exp_ctx_v2) return 1;
    /* Stream-mode specific _ptsz selection on cuMemMapArrayAsync */
    if (api->get_proc_address_v2("cuMemMapArrayAsync", &fn_out, 12000, PTDS_FLAG, NULL) != CUDA_SUCCESS ||
        fn_out != exp_map_arr_ptsz) return 1;

#if !defined(__APPLE__)
    /* On ELF platforms where dlsym is exported by libopenvgpu.so, verify RTLD_NEXT returns hook */
    typedef void *(*shim_dlsym_fn_t)(void *, const char *);
    shim_dlsym_fn_t shim_dlsym = NULL;
    if (load_sym(api->handle, "dlsym", &shim_dlsym, sizeof shim_dlsym) == 0 && shim_dlsym) {
        if (shim_dlsym(RTLD_NEXT, "cuMemAlloc_v2") != exp_alloc_v2) {
            fprintf(stderr, "  dlsym(RTLD_NEXT, cuMemAlloc_v2) bypassed shim hook!\n");
            return 1;
        }
    }
#endif

    /* 4c. cuGraphAddMemAllocNode + cuGraphDestroy + cuDeviceGraphMemTrim */
    CUDA_MEM_ALLOC_NODE_PARAMS gp;
    memset(&gp, 0, sizeof gp);
    gp.poolProps.allocType = 1;
    gp.poolProps.locType = 1;
    gp.poolProps.locId = 0;
    gp.bytesize = 80 * MIB;
    CUgraph g1 = (CUgraph)(uintptr_t)0xa001ULL, g2 = (CUgraph)(uintptr_t)0xa002ULL;
    CUgraphNode gn = NULL;
    if (api->graph_add_alloc_node(&gn, g1, NULL, 0, &gp) != CUDA_ERROR_OUT_OF_MEMORY) return 1;

    gp.bytesize = 20 * MIB;
    if (api->graph_add_alloc_node(&gn, g1, NULL, 0, &gp) != CUDA_SUCCESS) return 1;
    CUdeviceptr g1_ptr = gp.dptr;
    if (api->graph_add_alloc_node(&gn, g2, NULL, 0, &gp) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 24 * MIB, "after_two_graph_alloc_nodes")) return 1;

    /* Free g1_ptr via cuMemFree_v2, then destroy g1: must not double-refund */
    if (api->mem_free(g1_ptr) != CUDA_SUCCESS) return 1;
    if (api->graph_destroy(g1) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 44 * MIB, "after_g1_free_and_destroy")) return 1;

    /* A trim only returns blocks no graph uses, so g2's 20 MiB stay charged until g2 is destroyed */
    if (api->graph_mem_trim(0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 44 * MIB, "after_trim_with_g2_in_use")) return 1;
    if (api->graph_destroy(g2) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "after_g2_trim_and_destroy")) return 1;
    return 0;
}

/* 12. Findings 7 & 8: array formats, locality domain, green context stream, 256B slab floor, fork reset. */
static int case_formats_locations_green_ctx_slab_and_fork(const struct shim_api *api, void *ctx) {
    (void)ctx;

    /* 7a. Unknown format 0xdead charges conservative 16 * channels bytes (1024 x 1024 x 32B = 32 MiB) */
    arr_desc unk = {1024, 1024, 0xdeadu, 2};
    CUarr a_unk = NULL;
    if (api->array_create_v2(&a_unk, &unk) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 32 * MIB, "unknown_array_format_32mb")) return 1;

    /* Planar P010 (0x9f, 1024 x 1024 -> 2 MiB luma + 1 MiB chroma = 3 MiB) + Packed Y416 (0xb1, 1024 x 512 x 8B = 4 MiB) */
    arr_desc p010 = {1024, 1024, 0x9fu, 1};
    arr_desc y416 = {1024, 512, 0xb1u, 1};
    CUarr a_p010 = NULL, a_y416 = NULL;
    if (api->array_create_v2(&a_p010, &p010) != CUDA_SUCCESS) return 1;
    if (api->array_create_v2(&a_y416, &y416) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 25 * MIB, "video_planar_and_packed_formats")) return 1;

    if (api->array_destroy(a_unk) != CUDA_SUCCESS ||
        api->array_destroy(a_p010) != CUDA_SUCCESS ||
        api->array_destroy(a_y416) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "formats_destroyed")) return 1;

    /* 7b. LOC_DEVICE_LOCALITY_DOMAIN (6) charges GPU quota, while HOST/HOST_NUMA/HOST_NUMA_CURRENT (2, 3, 4) do not */
    int prop_loc_dom[6] = {1, 0, 6, 0, 0, 0};
    CUmemHandle h_dom = 0;
    if (api->mem_create(&h_dom, 16 * MIB, prop_loc_dom, 0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 48 * MIB, "locality_domain_charged")) return 1;

    for (int htype = 2; htype <= 4; htype++) {
        int prop_host[6] = {1, 0, htype, 0, 0, 0};
        CUmemHandle h_host = 0;
        if (api->mem_create(&h_host, 32 * MIB, prop_host, 0) != CUDA_SUCCESS) return 1;
    }
    if (!assert_free_mb(api, 48 * MIB, "host_locations_uncharged")) return 1;
    if (api->mem_release(h_dom) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "locality_domain_released")) return 1;

    /* 8d. Green context stream resolves underlying explicit CUcontext via cuCtxFromGreenCtx */
    CUcontext ctx_green_owner = NULL;
    if (api->ctx_create_v2(&ctx_green_owner, 0, 0) != CUDA_SUCCESS) return 1;
    g_fake_green_target_ctx = ctx_green_owner;
    if (api->ctx_set_current(NULL) != CUDA_SUCCESS) return 1;
    CUdeviceptr p_green = 0;
    if (api->mem_alloc_async(&p_green, 8 * MIB, (CUstream)(uintptr_t)0x5555ULL) != CUDA_SUCCESS) return 1;
    if (api->primary_ctx_reset_v2(0) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 56 * MIB, "green_ctx_stream_survives_primary_reset")) return 1;
    if (api->ctx_destroy_v2(ctx_green_owner) != CUDA_SUCCESS) return 1;
    g_fake_green_target_ctx = NULL;
    /* cuCtxDestroy does not free cuMemAllocAsync memory: it stays charged until it is freed */
    if (!assert_free_mb(api, 56 * MIB, "green_ctx_owner_destroyed")) return 1;
    if (api->mem_free_async(p_green, NULL) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "green_ctx_allocation_freed")) return 1;

    /* 8e. Tiny 1-byte pointer allocations charge at least MIN_PTR_SLAB (256B): 1024 * 256B = 256 KiB */
    CUdeviceptr tiny[1024];
    for (int i = 0; i < 1024; i++) {
        if (api->mem_alloc(&tiny[i], 1) != CUDA_SUCCESS) return 1;
    }
    if (!assert_free_mb(api, 64 * MIB - 262144ULL, "tiny_slab_floor_256k")) return 1;
    for (int i = 0; i < 1024; i++) {
        if (api->mem_free(tiny[i]) != CUDA_SUCCESS) return 1;
    }
    if (!assert_free_mb(api, 64 * MIB, "tiny_slab_freed")) return 1;

    /* 8b. pthread_atfork child state reset when libopenvgpu.so is already loaded before fork() */
    CUdeviceptr parent_ptr = 0;
    if (api->mem_alloc(&parent_ptr, 16 * MIB) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 48 * MIB, "before_inner_fork")) return 1;
    fflush(stdout);
    fflush(stderr);
    pid_t cpid = fork();
    if (cpid < 0) return 1;
    if (cpid == 0) {
        int ok = assert_free_mb(api, 64 * MIB, "child_atfork_reset_clean");
        if (ok && api->mem_free(parent_ptr) != CUDA_SUCCESS) ok = 0;
        if (ok && !assert_free_mb(api, 64 * MIB, "child_parent_ptr_not_inherited")) ok = 0;
        _exit(ok ? 0 : 1);
    }
    int cstatus = 0;
    while (waitpid(cpid, &cstatus, 0) < 0) {
        if (errno != EINTR) return 1;
    }
    if (!WIFEXITED(cstatus) || WEXITSTATUS(cstatus) != 0) return 1;
    if (api->mem_free(parent_ptr) != CUDA_SUCCESS) return 1;
    if (!assert_free_mb(api, 64 * MIB, "parent_after_inner_fork")) return 1;
    return 0;
}

/* 13. OOM denial counters at shreg offset 8 and shslot.pad across threads, processes, and vgpu_stop. */
struct oom_mt_arg {
    const struct shim_api *api;
    int denials_per_thread;
    int failed;
};

static void *oom_mt_worker(void *p) {
    struct oom_mt_arg *arg = (struct oom_mt_arg *)p;
    CUdeviceptr ok_ptr = 0;
    if (arg->api->mem_alloc(&ok_ptr, 1 * MIB) != CUDA_SUCCESS) {
        arg->failed = 1;
        return NULL;
    }
    if (arg->api->mem_free(ok_ptr) != CUDA_SUCCESS) {
        arg->failed = 1;
        return NULL;
    }
    for (int i = 0; i < arg->denials_per_thread; i++) {
        CUdeviceptr denied = 0;
        if (arg->api->mem_alloc(&denied, 80 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) {
            arg->failed = 1;
            return NULL;
        }
    }
    return NULL;
}

static int find_pid_slot(const struct shreg_mirror *reg, int target_pid) {
    for (int i = 0; i < NSLOT; i++) {
        if (__atomic_load_n(&reg->s[i].pid, __ATOMIC_ACQUIRE) == target_pid) return i;
    }
    return -1;
}

static int read_raw_offset8_u64(int fd, uint64_t *out) {
    uint64_t val = 0;
    ssize_t nr = pread(fd, &val, sizeof val, 8);
    if (nr != (ssize_t)sizeof val) return -1;
    *out = val;
    return 0;
}

static int run_oom_counter_and_vgpu_stop_suite(const char *tmpdir) {
    if (sizeof(struct shreg_mirror) != 17424 || sizeof(struct shslot_mirror) != 136) {
        fprintf(stderr, "  unexpected shreg_mirror/shslot_mirror ABI size\n");
        return 1;
    }

    char shm_path[PATH_MAX];
    snprintf(shm_path, sizeof shm_path, "%s/oom_denial_counters.shm", tmpdir);
    unlink(shm_path);

    enum { NPROC = 4, NTHREADS = 4, DENIALS_EACH = 25 };
    int rdy_pipe[2] = {-1, -1}, go_pipe[2] = {-1, -1};
    if (pipe(rdy_pipe) != 0 || pipe(go_pipe) != 0) return 1;

    pid_t pids[NPROC];
    fflush(stdout);
    fflush(stderr);
    for (int p = 0; p < NPROC; p++) {
        pid_t pid = fork();
        if (pid < 0) return 1;
        if (pid == 0) {
            alarm(15);
            if (p == 0) {
                close(rdy_pipe[0]);
                close(go_pipe[1]);
            } else {
                close(rdy_pipe[0]);
                close(rdy_pipe[1]);
                close(go_pipe[0]);
                close(go_pipe[1]);
            }
            clear_vgpu_env();
            if (setenv("VGPU_MEM_LIMIT_MB", "64", 1) != 0 ||
                setenv("VGPU_SHARED", shm_path, 1) != 0) {
                _exit(2);
            }
            struct shim_api api;
            if (init_shim_api(&api) != 0 || api.shared_mapped() != 1) _exit(2);

            CUdeviceptr held = 0;
            if (p == 0 && api.mem_alloc(&held, 4 * MIB) != CUDA_SUCCESS) _exit(1);

            pthread_t th[NTHREADS];
            struct oom_mt_arg args[NTHREADS];
            for (int t = 0; t < NTHREADS; t++) {
                args[t] = (struct oom_mt_arg){&api, DENIALS_EACH, 0};
                if (pthread_create(&th[t], NULL, oom_mt_worker, &args[t]) != 0) _exit(2);
            }
            int bad = 0;
            for (int t = 0; t < NTHREADS; t++) {
                pthread_join(th[t], NULL);
                if (args[t].failed) bad = 1;
            }
            if (bad) _exit(1);

            if (p == 0) {
                char tok = 'R';
                if (write(rdy_pipe[1], &tok, 1) != 1) _exit(1);
                if (read(go_pipe[0], &tok, 1) != 1) _exit(1);
                /* Two extra denials verify INT32_MAX per-slot saturation without signed overflow. */
                CUdeviceptr over = 0;
                if (api.mem_alloc(&over, 80 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) _exit(1);
                if (api.mem_alloc(&over, 80 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) _exit(1);
                tok = 'S';
                if (write(rdy_pipe[1], &tok, 1) != 1) _exit(1);
                if (read(go_pipe[0], &tok, 1) != 1) _exit(1);
                close(rdy_pipe[1]);
                close(go_pipe[0]);
            }
            /* Standard exit(0) runs libopenvgpu.so destructor vgpu_stop. */
            exit(0);
        }
        pids[p] = pid;
    }

    close(rdy_pipe[1]);
    close(go_pipe[0]);

    char sig_ch = 0;
    if (read(rdy_pipe[0], &sig_ch, 1) != 1 || sig_ch != 'R') {
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }

    int shm_fd = open(shm_path, O_RDWR | O_NOFOLLOW);
    if (shm_fd < 0) {
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }
    struct stat st;
    if (fstat(shm_fd, &st) != 0 || st.st_size != 17424) {
        fprintf(stderr, "  expected shared.shm size 17424, got %lld\n", (long long)st.st_size);
        close(shm_fd);
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }
    struct shreg_mirror *reg = mmap(NULL, sizeof *reg, PROT_READ | PROT_WRITE, MAP_SHARED, shm_fd, 0);
    if (reg == MAP_FAILED || reg->magic != SHMAGIC) {
        if (reg != MAP_FAILED) munmap(reg, sizeof *reg);
        close(shm_fd);
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }

    int p0_slot = find_pid_slot(reg, (int)pids[0]);
    if (p0_slot < 0 ||
        __atomic_load_n(&reg->s[p0_slot].used[0], __ATOMIC_ACQUIRE) != 4 * MIB ||
        __atomic_load_n(&reg->s[p0_slot].pad, __ATOMIC_ACQUIRE) != NTHREADS * DENIALS_EACH) {
        fprintf(stderr, "  live slot0 mismatch: slot=%d pad=%d\n",
                p0_slot, p0_slot >= 0 ? reg->s[p0_slot].pad : -1);
        munmap(reg, sizeof *reg);
        close(shm_fd);
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }

    /* Seed INT32_MAX - 1 to verify per-slot counter saturates cleanly at INT32_MAX. */
    __atomic_store_n(&reg->s[p0_slot].pad, INT32_MAX - 1, __ATOMIC_RELEASE);
    char go_ch = 'G';
    if (write(go_pipe[1], &go_ch, 1) != 1 ||
        read(rdy_pipe[0], &sig_ch, 1) != 1 || sig_ch != 'S') {
        munmap(reg, sizeof *reg);
        close(shm_fd);
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }
    int sat_pad = __atomic_load_n(&reg->s[p0_slot].pad, __ATOMIC_ACQUIRE);
    if (sat_pad != INT32_MAX) {
        fprintf(stderr, "  expected saturated pad INT32_MAX, got %d\n", sat_pad);
        munmap(reg, sizeof *reg);
        close(shm_fd);
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }
    if (write(go_pipe[1], &go_ch, 1) != 1) {
        munmap(reg, sizeof *reg);
        close(shm_fd);
        close(rdy_pipe[0]);
        close(go_pipe[1]);
        return 1;
    }
    close(rdy_pipe[0]);
    close(go_pipe[1]);

    for (int p = 0; p < NPROC; p++) {
        int status = 0;
        while (waitpid(pids[p], &status, 0) < 0) {
            if (errno != EINTR) {
                munmap(reg, sizeof *reg);
                close(shm_fd);
                return 1;
            }
        }
        if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
            munmap(reg, sizeof *reg);
            close(shm_fd);
            return 1;
        }
    }

    /* Verify vgpu_stop cleared every slot while preserving cumulative OOM denials at offset 8. */
    for (int i = 0; i < NSLOT; i++) {
        if (__atomic_load_n(&reg->s[i].pid, __ATOMIC_ACQUIRE) != 0 ||
            __atomic_load_n(&reg->s[i].pad, __ATOMIC_ACQUIRE) != 0 ||
            __atomic_load_n(&reg->s[i].used[0], __ATOMIC_ACQUIRE) != 0) {
            fprintf(stderr, "  slot %d not cleaned by vgpu_stop (pid=%d pad=%d)\n",
                    i, reg->s[i].pid, reg->s[i].pad);
            munmap(reg, sizeof *reg);
            close(shm_fd);
            return 1;
        }
    }

    uint64_t expected_total = (uint64_t)(NPROC * NTHREADS * DENIALS_EACH + 2);
    uint64_t mmap_cnt = __atomic_load_n(&reg->limit, __ATOMIC_ACQUIRE);
    uint64_t raw_cnt = 0;
    if (read_raw_offset8_u64(shm_fd, &raw_cnt) != 0 ||
        mmap_cnt != expected_total || raw_cnt != expected_total) {
        fprintf(stderr, "  offset-8 OOM counter mismatch after vgpu_stop: mmap=%llu raw=%llu expected=%llu\n",
                (unsigned long long)mmap_cnt, (unsigned long long)raw_cnt,
                (unsigned long long)expected_total);
        munmap(reg, sizeof *reg);
        close(shm_fd);
        return 1;
    }

    /* Verify per-device limit denials (CUDA_DEVICE_MEMORY_LIMIT_1) also increment offset 8 and persist. */
    pid_t dev_pid = fork();
    if (dev_pid < 0) {
        munmap(reg, sizeof *reg);
        close(shm_fd);
        return 1;
    }
    if (dev_pid == 0) {
        alarm(15);
        clear_vgpu_env();
        if (setenv("CUDA_DEVICE_MEMORY_LIMIT_1", "32m", 1) != 0 ||
            setenv("VGPU_SHARED", shm_path, 1) != 0) {
            _exit(2);
        }
        g_fake_cur_dev = 1;
        struct shim_api api;
        if (init_shim_api(&api) != 0 || api.shared_mapped() != 1) _exit(2);

        CUdeviceptr p_ok = 0, p_bad = 0;
        if (api.mem_alloc(&p_ok, 16 * MIB) != CUDA_SUCCESS) _exit(1);
        if (api.mem_alloc(&p_bad, 24 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) _exit(1);

        int prop_dev1[6] = {1, 0, 1, 1, 0, 0};
        CUmemHandle h_bad = 0;
        if (api.mem_create(&h_bad, 20 * MIB, prop_dev1, 0) != CUDA_ERROR_OUT_OF_MEMORY) _exit(1);

        CUDA_MEM_ALLOC_NODE_PARAMS gp;
        memset(&gp, 0, sizeof gp);
        gp.poolProps.allocType = 1;
        gp.poolProps.locType = 1;
        gp.poolProps.locId = 1;
        gp.bytesize = 24 * MIB;
        CUgraphNode gn = NULL;
        if (api.graph_add_alloc_node(&gn, (CUgraph)(uintptr_t)0xb001ULL, NULL, 0, &gp) !=
            CUDA_ERROR_OUT_OF_MEMORY) {
            _exit(1);
        }

        int my_idx = find_pid_slot(reg, (int)getpid());
        if (my_idx < 0 || __atomic_load_n(&reg->s[my_idx].pad, __ATOMIC_ACQUIRE) != 3) _exit(1);
        exit(0);
    }

    int dev_st = 0;
    while (waitpid(dev_pid, &dev_st, 0) < 0) {
        if (errno != EINTR) {
            munmap(reg, sizeof *reg);
            close(shm_fd);
            return 1;
        }
    }
    if (!WIFEXITED(dev_st) || WEXITSTATUS(dev_st) != 0) {
        munmap(reg, sizeof *reg);
        close(shm_fd);
        return 1;
    }

    expected_total += 3;
    mmap_cnt = __atomic_load_n(&reg->limit, __ATOMIC_ACQUIRE);
    if (read_raw_offset8_u64(shm_fd, &raw_cnt) != 0 ||
        mmap_cnt != expected_total || raw_cnt != expected_total) {
        fprintf(stderr, "  per-device OOM counter mismatch: mmap=%llu raw=%llu expected=%llu\n",
                (unsigned long long)mmap_cnt, (unsigned long long)raw_cnt,
                (unsigned long long)expected_total);
        munmap(reg, sizeof *reg);
        close(shm_fd);
        return 1;
    }

    munmap(reg, sizeof *reg);
    close(shm_fd);
    unlink(shm_path);
    return 0;
}

/* 14. Dead-PID reaping immediately on read (cuMemGetInfo_v2 & NVML) with concurrent lock-order stress. */
struct reap_stress_ctx {
    const struct shim_api *api;
    struct shreg_mirror *reg;
    int dead_pid;
    int failed;
};

static void *reap_query_worker(void *p) {
    struct reap_stress_ctx *sc = (struct reap_stress_ctx *)p;
    for (int i = 0; i < 300; i++) {
        size_t fre = 0, tot = 0;
        if (sc->api->mem_get_info(&fre, &tot) != CUDA_SUCCESS || tot != 64 * MIB) {
            sc->failed = 1;
            return NULL;
        }
        nvmlMemory_v2_t nm;
        memset(&nm, 0, sizeof nm);
        if (sc->api->nvml_mem_get_info_v2((nvmlDevice_t)(uintptr_t)0, &nm) != 0 || nm.total != 64 * MIB) {
            sc->failed = 1;
            return NULL;
        }
    }
    return NULL;
}

static void *reap_alloc_worker(void *p) {
    struct reap_stress_ctx *sc = (struct reap_stress_ctx *)p;
    for (int i = 0; i < 300; i++) {
        CUdeviceptr ptr = 0;
        if (sc->api->mem_alloc(&ptr, 256 * 1024) == CUDA_SUCCESS) {
            if (sc->api->mem_free(ptr) != CUDA_SUCCESS) {
                sc->failed = 1;
                return NULL;
            }
        }
        CUdeviceptr denied = 0;
        if (sc->api->mem_alloc(&denied, 96 * MIB) != CUDA_ERROR_OUT_OF_MEMORY) {
            sc->failed = 1;
            return NULL;
        }
    }
    return NULL;
}

static void *reap_inject_dead_worker(void *p) {
    struct reap_stress_ctx *sc = (struct reap_stress_ctx *)p;
    for (int i = 0; i < 200; i++) {
        int idx = NSLOT - 1 - (i & 1);
        int zero = 0;
        if (__atomic_compare_exchange_n(&sc->reg->s[idx].pid, &zero, sc->dead_pid, 0,
                                        __ATOMIC_ACQ_REL, __ATOMIC_RELAXED)) {
            __atomic_store_n(&sc->reg->s[idx].used[0], 12 * MIB, __ATOMIC_RELEASE);
        }
    }
    return NULL;
}

static pid_t spawn_sigkill_victim(const struct shim_api *api, size_t alloc_bytes) {
    int pfd[2] = {-1, -1};
    if (pipe(pfd) != 0) return -1;
    fflush(stdout);
    fflush(stderr);
    pid_t vpid = fork();
    if (vpid < 0) {
        close(pfd[0]);
        close(pfd[1]);
        return -1;
    }
    if (vpid == 0) {
        close(pfd[0]);
        CUdeviceptr vp = 0;
        if (api->mem_alloc(&vp, alloc_bytes) != CUDA_SUCCESS) _exit(1);
        char c = 'A';
        if (write(pfd[1], &c, 1) != 1) _exit(1);
        close(pfd[1]);
        for (;;) pause();
    }
    close(pfd[1]);
    char ready = 0;
    ssize_t nr = read(pfd[0], &ready, 1);
    close(pfd[0]);
    if (nr != 1 || ready != 'A') {
        kill(vpid, SIGKILL);
        int st = 0;
        (void)waitpid(vpid, &st, 0);
        return -1;
    }
    return vpid;
}

static int kill_and_reap_os_pid(pid_t vpid) {
    if (kill(vpid, SIGKILL) != 0) return -1;
    int st = 0;
    while (waitpid(vpid, &st, 0) < 0) {
        if (errno != EINTR) return -1;
    }
    return (WIFSIGNALED(st) && WTERMSIG(st) == SIGKILL) ? 0 : -1;
}

static int case_dead_pid_reaped_on_read_and_mt_stress(const struct shim_api *api, void *ctx) {
    const char *shm_path = (const char *)ctx;
    if (api->shared_mapped() != 1) return 1;

    int fd = open(shm_path, O_RDWR);
    if (fd < 0) return 1;
    struct shreg_mirror *reg = mmap(NULL, sizeof *reg, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (reg == MAP_FAILED || reg->magic != SHMAGIC) return 1;

    CUdeviceptr obs_ptr = 0;
    if (api->mem_alloc(&obs_ptr, 8 * MIB) != CUDA_SUCCESS) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (!assert_free_mb(api, 56 * MIB, "observer_initial_8mb")) {
        munmap(reg, sizeof *reg);
        return 1;
    }

    /* 14a. SIGKILL victim holding 40 MiB must be reaped immediately on cuMemGetInfo_v2 without take_room. */
    pid_t v1 = spawn_sigkill_victim(api, 40 * MIB);
    if (v1 <= 0) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (!assert_free_mb(api, 16 * MIB, "while_victim1_alive")) {
        (void)kill_and_reap_os_pid(v1);
        munmap(reg, sizeof *reg);
        return 1;
    }
    int v1_slot = find_pid_slot(reg, (int)v1);
    if (v1_slot < 0 || __atomic_load_n(&reg->s[v1_slot].used[0], __ATOMIC_ACQUIRE) != 40 * MIB) {
        (void)kill_and_reap_os_pid(v1);
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (kill_and_reap_os_pid(v1) != 0) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    /* Confirm SIGKILL skipped vgpu_stop so dead bytes are still present in shared.shm prior to read. */
    if (__atomic_load_n(&reg->s[v1_slot].pid, __ATOMIC_ACQUIRE) != (int)v1 ||
        __atomic_load_n(&reg->s[v1_slot].used[0], __ATOMIC_ACQUIRE) != 40 * MIB) {
        fprintf(stderr, "  expected SIGKILL victim1 slot to remain dirty before read query\n");
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (!assert_free_mb(api, 56 * MIB, "after_victim1_sigkill_cumemgetinfo_reap")) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (__atomic_load_n(&reg->s[v1_slot].pid, __ATOMIC_ACQUIRE) != 0 ||
        __atomic_load_n(&reg->s[v1_slot].pad, __ATOMIC_ACQUIRE) != 0 ||
        __atomic_load_n(&reg->s[v1_slot].used[0], __ATOMIC_ACQUIRE) != 0) {
        fprintf(stderr, "  cuMemGetInfo_v2 did not clear dead victim1 slot in shared.shm\n");
        munmap(reg, sizeof *reg);
        return 1;
    }

    /* 14b. SIGKILL victim holding 32 MiB must also be reaped immediately by nvmlDeviceGetMemoryInfo. */
    pid_t v2 = spawn_sigkill_victim(api, 32 * MIB);
    if (v2 <= 0) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    nvmlMemory_t nm1;
    memset(&nm1, 0, sizeof nm1);
    if (api->nvml_mem_get_info((nvmlDevice_t)(uintptr_t)0, &nm1) != 0 ||
        nm1.total != 64 * MIB || nm1.used != 40 * MIB || nm1.free != 24 * MIB) {
        (void)kill_and_reap_os_pid(v2);
        munmap(reg, sizeof *reg);
        return 1;
    }
    int v2_slot = find_pid_slot(reg, (int)v2);
    if (v2_slot < 0 || kill_and_reap_os_pid(v2) != 0) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (__atomic_load_n(&reg->s[v2_slot].pid, __ATOMIC_ACQUIRE) != (int)v2) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (api->nvml_mem_get_info((nvmlDevice_t)(uintptr_t)0, &nm1) != 0 ||
        nm1.total != 64 * MIB || nm1.used != 8 * MIB || nm1.free != 56 * MIB) {
        fprintf(stderr, "  NVML did not reclaim SIGKILL victim2 memory: used=%llu free=%llu\n",
                nm1.used, nm1.free);
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (__atomic_load_n(&reg->s[v2_slot].pid, __ATOMIC_ACQUIRE) != 0 ||
        __atomic_load_n(&reg->s[v2_slot].used[0], __ATOMIC_ACQUIRE) != 0) {
        fprintf(stderr, "  NVML read did not clear dead victim2 slot in shared.shm\n");
        munmap(reg, sizeof *reg);
        return 1;
    }

    /* 14c. Multi-thread lock-ordering stress across vused, take_room, give_room, and mu. */
    struct reap_stress_ctx sc = {api, reg, (int)v2, 0};
    pthread_t qth[3], ath[3], ith[2];
    for (int i = 0; i < 3; i++) {
        if (pthread_create(&qth[i], NULL, reap_query_worker, &sc) != 0) return 1;
        if (pthread_create(&ath[i], NULL, reap_alloc_worker, &sc) != 0) return 1;
    }
    for (int i = 0; i < 2; i++) {
        if (pthread_create(&ith[i], NULL, reap_inject_dead_worker, &sc) != 0) return 1;
    }
    for (int i = 0; i < 3; i++) {
        pthread_join(qth[i], NULL);
        pthread_join(ath[i], NULL);
    }
    for (int i = 0; i < 2; i++) {
        pthread_join(ith[i], NULL);
    }
    if (sc.failed) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (!assert_free_mb(api, 56 * MIB, "after_mt_reap_stress")) {
        munmap(reg, sizeof *reg);
        return 1;
    }
    if (find_pid_slot(reg, (int)v2) >= 0) {
        fprintf(stderr, "  dead PID survived post-stress cuMemGetInfo_v2 reap\n");
        munmap(reg, sizeof *reg);
        return 1;
    }
    munmap(reg, sizeof *reg);
    return 0;
}

int main(int argc, char **argv) {
    if (argc > 1 && argv[1][0] != '\0') {
        g_so_path = argv[1];
    }

    char tmp_tpl[] = "/tmp/openvgpu-sec-XXXXXX";
    char *tmpdir = mkdtemp(tmp_tpl);
    if (!tmpdir) {
        fprintf(stderr, "mkdtemp failed: %s\n", strerror(errno));
        return 2;
    }

    /* 1a. Symlink pointing to existing victim file */
    {
        char victim[PATH_MAX], sym[PATH_MAX];
        snprintf(victim, sizeof victim, "%s/victim.dat", tmpdir);
        snprintf(sym, sizeof sym, "%s/symlink_hijack.shm", tmpdir);
        int fd = open(victim, O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (fd < 0 || write(fd, "DO_NOT_TOUCH", 12) != 12) {
            fprintf(stderr, "setup victim.dat failed\n");
            return 2;
        }
        close(fd);
        if (symlink(victim, sym) != 0) {
            fprintf(stderr, "symlink failed\n");
            return 2;
        }
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", sym},
            {NULL, NULL},
        };
        if (run_forked("shared_symlink_hijack_refused", 0022, envs, case_shared_not_mapped, NULL)) {
            struct stat st;
            char buf[32] = {0};
            int vfd = open(victim, O_RDONLY);
            ssize_t n = (vfd >= 0) ? read(vfd, buf, sizeof buf - 1) : -1;
            if (vfd >= 0) close(vfd);
            if (stat(victim, &st) != 0 || st.st_size != 12 || n != 12 || strcmp(buf, "DO_NOT_TOUCH") != 0) {
                fprintf(stderr, "FAIL [shared_symlink_victim_intact]: victim clobbered (size=%lld buf=%s)\n",
                        (long long)st.st_size, buf);
                g_fail++;
            } else {
                g_pass++;
            }
        }
        unlink(sym);

        /* 1b. Hardlink hijack (st_nlink > 1) */
        char hlink[PATH_MAX];
        snprintf(hlink, sizeof hlink, "%s/hardlink_hijack.shm", tmpdir);
        if (link(victim, hlink) == 0) {
            const struct kv henvs[] = {
                {"VGPU_MEM_LIMIT_MB", "64"},
                {"VGPU_SHARED", hlink},
                {NULL, NULL},
            };
            if (run_forked("shared_hardlink_hijack_refused", 0022, henvs, case_shared_not_mapped, NULL)) {
                struct stat st;
                if (stat(victim, &st) != 0 || st.st_size != 12) {
                    fprintf(stderr, "FAIL [shared_hardlink_victim_intact]: victim truncated\n");
                    g_fail++;
                } else {
                    g_pass++;
                }
            }
            unlink(hlink);
        }
        unlink(victim);

        /* 1c. Dangling symlink */
        char dangling_target[PATH_MAX], dangling_sym[PATH_MAX];
        snprintf(dangling_target, sizeof dangling_target, "%s/never_create_me.dat", tmpdir);
        snprintf(dangling_sym, sizeof dangling_sym, "%s/dangling.shm", tmpdir);
        if (symlink(dangling_target, dangling_sym) == 0) {
            const struct kv denvs[] = {
                {"VGPU_MEM_LIMIT_MB", "64"},
                {"VGPU_SHARED", dangling_sym},
                {NULL, NULL},
            };
            if (run_forked("shared_dangling_symlink_refused", 0000, denvs, case_shared_not_mapped, NULL)) {
                struct stat st;
                if (lstat(dangling_target, &st) == 0) {
                    fprintf(stderr, "FAIL [shared_dangling_target_uncreated]: dangling target was created\n");
                    g_fail++;
                    unlink(dangling_target);
                } else {
                    g_pass++;
                }
            }
            unlink(dangling_sym);
        }
    }

    /* 2. Strict 0600 permissions by default (even under permissive umask 0000) */
    {
        char shm600[PATH_MAX];
        snprintf(shm600, sizeof shm600, "%s/strict0600.shm", tmpdir);
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", shm600},
            {NULL, NULL},
        };
        struct mode_expect me = {shm600, 0600};
        run_forked("shared_default_mode_0600", 0000, envs, case_shared_mode_check, &me);
        unlink(shm600);
    }

    /* 3. VGPU_SHARED_GROUP=1 creates and reattaches 0660 mode */
    {
        char shm660_a[PATH_MAX], shm660_b[PATH_MAX];
        snprintf(shm660_a, sizeof shm660_a, "%s/group0660_umask022.shm", tmpdir);
        snprintf(shm660_b, sizeof shm660_b, "%s/group0660_umask000.shm", tmpdir);
        const struct kv envs_a[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", shm660_a},
            {"VGPU_SHARED_GROUP", "1"},
            {NULL, NULL},
        };
        struct mode_expect me_a = {shm660_a, 0660};
        run_forked("shared_group_mode_0660_umask022", 0022, envs_a, case_shared_mode_check, &me_a);
        /* Reattach to existing valid SHMAGIC 0660 file */
        run_forked("shared_group_mode_0660_reattach", 0022, envs_a, case_shared_mode_check, &me_a);
        unlink(shm660_a);

        const struct kv envs_b[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", shm660_b},
            {"VGPU_SHARED_GROUP", "1"},
            {NULL, NULL},
        };
        struct mode_expect me_b = {shm660_b, 0660};
        run_forked("shared_group_mode_0660_umask000", 0000, envs_b, case_shared_mode_check, &me_b);
        unlink(shm660_b);
    }

    /* 4. Directory and FIFO targets refused without blocking or crashing */
    {
        char sub_dir[PATH_MAX], fifo_path[PATH_MAX];
        snprintf(sub_dir, sizeof sub_dir, "%s/not_a_file_dir", tmpdir);
        snprintf(fifo_path, sizeof fifo_path, "%s/not_a_file.fifo", tmpdir);
        if (mkdir(sub_dir, 0700) == 0) {
            const struct kv denvs[] = {
                {"VGPU_MEM_LIMIT_MB", "64"},
                {"VGPU_SHARED", sub_dir},
                {NULL, NULL},
            };
            run_forked("shared_directory_refused", 0022, denvs, case_shared_not_mapped, NULL);
            rmdir(sub_dir);
        }
        if (mkfifo(fifo_path, 0600) == 0) {
            const struct kv fenvs[] = {
                {"VGPU_MEM_LIMIT_MB", "64"},
                {"VGPU_SHARED", fifo_path},
                {NULL, NULL},
            };
            run_forked("shared_fifo_refused_nonblocking", 0022, fenvs, case_shared_not_mapped, NULL);
            unlink(fifo_path);
        }
    }

    /* 5. 64-bit integer overflow and wraparound attacks (single-process and VGPU_SHARED modes) */
    {
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_RESERVE", "8m"},
            {NULL, NULL},
        };
        run_forked("integer_overflow_and_underflow_defenses", 0022, envs, case_integer_overflow_defenses, NULL);

        char ovf_shm[PATH_MAX];
        snprintf(ovf_shm, sizeof ovf_shm, "%s/overflow_shared.shm", tmpdir);
        const struct kv senvs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_RESERVE", "8m"},
            {"VGPU_SHARED", ovf_shm},
            {NULL, NULL},
        };
        run_forked("integer_overflow_and_underflow_shared_mode", 0022, senvs, case_integer_overflow_defenses, NULL);
        unlink(ovf_shm);
    }

    /* 6. Corrupted shared memory slot with UINT64_MAX saturates cleanly */
    {
        char corrupt_shm[PATH_MAX];
        snprintf(corrupt_shm, sizeof corrupt_shm, "%s/corrupt_slot.shm", tmpdir);
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "128"},
            {"VGPU_SHARED", corrupt_shm},
            {NULL, NULL},
        };
        run_forked("corrupted_shared_slot_uint64_max_saturation", 0022, envs,
                   case_corrupted_shared_slot_saturation, corrupt_shm);
        unlink(corrupt_shm);
    }

    /* 7. Finding 5: relative/traversal VGPU_SHARED paths and pre-existing user files refused without clobber */
    {
        const struct kv rel_envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", "relative_untrusted.shm"},
            {NULL, NULL},
        };
        run_forked("shared_relative_path_refused_fail_closed", 0022, rel_envs, case_shared_not_mapped, NULL);

        char trav_path[PATH_MAX];
        snprintf(trav_path, sizeof trav_path, "%s/../openvgpu-traversal-refused.shm", tmpdir);
        const struct kv trav_envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"CUDA_DEVICE_MEMORY_SHARED_CACHE", trav_path},
            {NULL, NULL},
        };
        run_forked("shared_dotdot_traversal_refused_fail_closed", 0022, trav_envs, case_shared_not_mapped, NULL);

        /* 7b. Pre-existing non-empty user file of different size */
        char user_small[PATH_MAX];
        snprintf(user_small, sizeof user_small, "%s/user_secret.key", tmpdir);
        const char *secret_payload = "USER_SECRET_KEY_BYTES_MUST_NEVER_BE_TRUNCATED_OR_CHMODDED";
        size_t secret_len = strlen(secret_payload);
        int sfd = open(user_small, O_WRONLY | O_CREAT | O_TRUNC, 0644);
        if (sfd < 0 || fchmod(sfd, 0644) != 0 || write(sfd, secret_payload, secret_len) != (ssize_t)secret_len) {
            fprintf(stderr, "setup user_secret.key failed\n");
            return 2;
        }
        close(sfd);
        const struct kv small_envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", user_small},
            {NULL, NULL},
        };
        if (run_forked("shared_existing_user_file_nonclobber_small", 0022, small_envs, case_shared_not_mapped, NULL)) {
            struct stat st;
            char check_buf[128] = {0};
            int cfd = open(user_small, O_RDONLY);
            ssize_t nr = (cfd >= 0) ? read(cfd, check_buf, sizeof check_buf - 1) : -1;
            if (cfd >= 0) close(cfd);
            if (stat(user_small, &st) != 0 || (st.st_mode & 0777) != 0644 ||
                (size_t)st.st_size != secret_len || (size_t)nr != secret_len ||
                memcmp(check_buf, secret_payload, secret_len) != 0) {
                fprintf(stderr, "FAIL [user_small_unmodified]: file or mode modified!\n");
                g_fail++;
            } else {
                g_pass++;
            }
        }
        unlink(user_small);

        /* 7c. Pre-existing user file with EXACT sizeof(struct shreg_mirror) size but non-SHMAGIC header */
        char user_exact[PATH_MAX];
        snprintf(user_exact, sizeof user_exact, "%s/user_exact_size.db", tmpdir);
        size_t exact_sz = sizeof(struct shreg_mirror);
        unsigned char *pattern = malloc(exact_sz);
        if (!pattern) return 2;
        for (size_t i = 0; i < exact_sz; i++) pattern[i] = (unsigned char)((i * 37u + 0x5au) & 0xffu);
        int efd = open(user_exact, O_WRONLY | O_CREAT | O_TRUNC, 0640);
        if (efd < 0 || fchmod(efd, 0640) != 0 || write(efd, pattern, exact_sz) != (ssize_t)exact_sz) {
            free(pattern);
            fprintf(stderr, "setup user_exact_size.db failed\n");
            return 2;
        }
        close(efd);
        const struct kv exact_envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", user_exact},
            {NULL, NULL},
        };
        if (run_forked("shared_existing_exact_size_bad_magic_nonclobber", 0022, exact_envs,
                       case_shared_not_mapped, NULL)) {
            struct stat st;
            unsigned char *verify = malloc(exact_sz);
            int cfd = open(user_exact, O_RDONLY);
            ssize_t nr = (cfd >= 0 && verify) ? read(cfd, verify, exact_sz) : -1;
            if (cfd >= 0) close(cfd);
            if (!verify || stat(user_exact, &st) != 0 || (st.st_mode & 0777) != 0640 ||
                (size_t)st.st_size != exact_sz || (size_t)nr != exact_sz ||
                memcmp(verify, pattern, exact_sz) != 0) {
                fprintf(stderr, "FAIL [user_exact_unmodified]: exact-size file or mode modified!\n");
                g_fail++;
            } else {
                g_pass++;
            }
            free(verify);
        }
        free(pattern);
        unlink(user_exact);
    }

    /* 8. Finding 1: Explicit context and memory pool isolation across cuDevicePrimaryCtxReset */
    {
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {NULL, NULL},
        };
        run_forked("ctx_and_pool_ownership_isolation", 0022, envs, case_ctx_and_pool_ownership_isolation, NULL);
    }

    /* 9. Finding 2 & 7d: VMM export/import, handle-ID reuse, partial cuMemUnmap, and legacy CUDA IPC */
    {
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {NULL, NULL},
        };
        run_forked("vmm_export_import_partial_unmap_and_ipc", 0022, envs,
                   case_vmm_export_import_partial_unmap_and_ipc, NULL);
    }

    /* 10. Finding 3: Sparse CUDA arrays and cuMemMapArrayAsync / _ptsz VMM backing refcounting */
    {
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {NULL, NULL},
        };
        run_forked("sparse_array_vmm_binding", 0022, envs, case_sparse_array_vmm_binding, NULL);
    }

    /* 11. Finding 4: 3-door interposition (ABI v1, swap_proc flags/versions, RTLD_NEXT, cuGraphAddMemAllocNode) */
    {
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {NULL, NULL},
        };
        run_forked("three_door_abi_v1_getproc_and_graph_alloc", 0022, envs,
                   case_three_door_abi_v1_getproc_and_graph_alloc, NULL);
    }

    /* 12. Findings 7 & 8: array formats, locality domain, green context stream, 256B slab floor, fork reset */
    {
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {NULL, NULL},
        };
        run_forked("formats_locations_green_ctx_slab_and_fork", 0022, envs,
                   case_formats_locations_green_ctx_slab_and_fork, NULL);
    }

    /* 13. Shared OOM denial counters at offset 8 and slot.pad across threads, processes, and vgpu_stop */
    {
        if (run_oom_counter_and_vgpu_stop_suite(tmpdir) != 0) {
            fprintf(stderr, "FAIL [oom_denial_counters_mt_mp_vgpu_stop_and_per_device]\n");
            g_fail++;
        } else {
            g_pass++;
        }
    }

    /* 14. Immediate dead-PID reaping on cuMemGetInfo_v2 and NVML reads without deadlock */
    {
        char reap_shm[PATH_MAX];
        snprintf(reap_shm, sizeof reap_shm, "%s/dead_pid_reap_on_read.shm", tmpdir);
        const struct kv envs[] = {
            {"VGPU_MEM_LIMIT_MB", "64"},
            {"VGPU_SHARED", reap_shm},
            {NULL, NULL},
        };
        run_forked("dead_pid_reaped_on_read_cumemgetinfo_nvml_and_mt_stress", 0022, envs,
                   case_dead_pid_reaped_on_read_and_mt_stress, reap_shm);
        unlink(reap_shm);
    }

    rmdir(tmpdir);
    printf("test_security_hardening: %d passed, %d failed\n", g_pass, g_fail);
    return g_fail == 0 ? 0 : 1;
}
