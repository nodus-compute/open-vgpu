/* SPDX-License-Identifier: Apache-2.0
 *
 * libnodus_interpose.so — Zero-Code Drop-In LD_PRELOAD Adoption Layer.
 * See include/nodus_interpose.h for the full environment-variable contract.
 *
 * Interposes CUDA Driver (libcuda.so.1), CUDA Runtime (libcudart.so*), and
 * NVML (libnvidia-ml.so.1) through dlsym(RTLD_NEXT, ...) + dlopen(RTLD_GLOBAL)
 * resolution, a race-free/ASan-safe dlsym() tail-jump door, and
 * cuGetProcAddress/_v2.
 *
 * ZERO CUDA headers.
 */
#define _GNU_SOURCE
#include "nodus_interpose.h"

/* Zero-CUDA-header NodusBind HAL plugin (hal/hal_cuda_zh.c), registered at init. */
extern nodus_status_t nodus_bind_register_cuda_zh(void);

#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

/* ===========================================================================
 * Zero-header CUDA Driver / Runtime / NVML ABI (binary layouts only).
 * ========================================================================= */
typedef int CUresult;
typedef int CUdevice;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemGenericAllocationHandle;
typedef void *CUcontext, *CUstream, *CUgraphExec, *CUmemoryPool;
typedef int cudaError_t;
typedef void *cudaStream_t, *cudaGraphExec_t;
typedef int nvmlReturn_t;
typedef void *nvmlDevice_t;
typedef struct { unsigned long long total, free, used; } nvmlMemory_t;
typedef struct { unsigned int version; unsigned long long total, reserved, free, used; } nvmlMemory_v2_t;
typedef struct {
    int type, requestedHandleTypes, location_type, location_id;
    void *win32HandleMetaData;
    unsigned char compressionType, usage;
    unsigned char reserved[6];
} cu_mem_alloc_prop_t;

#define CUDA_SUCCESS 0
#define CUDA_ERROR_OUT_OF_MEMORY 2
#define CUDA_ERROR_NOT_INITIALIZED 3
#define CU_MEM_LOCATION_TYPE_DEVICE 1
#define MIB (1ULL << 20)
#define MAXDEV 16
#define NSLOT 128
#define SHMAGIC 0x6f766770U

/* ===========================================================================
 * Config (parsed once at load from environment).
 * ========================================================================= */
typedef struct {
    bool enabled;
    nodus_interpose_mode_t requested_mode;
    bool fallback_cpu;
    uint64_t mem_limit_bytes;
    uint64_t reserve_bytes;
    char shared_path[256];
    bool loom_enabled;
    uint64_t loom_overcommit_bytes;
    uint32_t loom_chunk_mb;
    uint64_t loom_min_alloc_bytes;
    bool loom_auto_restore;
    nodus_yield_class_t workload_class;
    char pulse_shm[256];
    uint32_t pulse_ttft_slo_us, pulse_tpot_slo_us;
    bool yield_enabled;
    uint32_t yield_interval;
    bool high_prio;
    bool graph_hi;
    int report_sms;
    char ext_plugins[1024];
    bool ext_allow_unverified;
    int log_level;
} nodus_cfg_t;

static nodus_cfg_t g_cfg;

static void vlog(int lvl, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
static void vlog(int lvl, const char *fmt, ...) {
    if (g_cfg.log_level < lvl) return;
    char buf[512];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(buf, sizeof buf, fmt, ap);
    va_end(ap);
    fprintf(stderr, "[nodus-interpose %d] %s\n", (int)getpid(), buf);
}

static uint64_t parse_size_mb(const char *s, uint64_t def_mb) {
    if (!s || !*s) return def_mb * MIB;
    char *end = NULL;
    double v = strtod(s, &end);
    return v > 0 ? (uint64_t)(v * (double)MIB) : def_mb * MIB;
}

static bool env_true(const char *name, bool def) {
    const char *v = getenv(name);
    if (!v || !*v) return def;
    return v[0] == '1' || v[0] == 't' || v[0] == 'T' || v[0] == 'y' || v[0] == 'Y';
}

static void load_config(void) {
    const char *e;
    memset(&g_cfg, 0, sizeof g_cfg);
    g_cfg.enabled = env_true("NODUS_INTERPOSE_ENABLE", true);

    e = getenv("NODUS_INTERPOSE_MODE");
    if (e && !strcmp(e, "cuda")) g_cfg.requested_mode = NODUS_INTERPOSE_MODE_CUDA;
    else if (e && !strcmp(e, "mock")) g_cfg.requested_mode = NODUS_INTERPOSE_MODE_MOCK_CPU;
    else if (e && !strcmp(e, "passthrough")) g_cfg.requested_mode = NODUS_INTERPOSE_MODE_PASSTHROUGH;
    else g_cfg.requested_mode = (nodus_interpose_mode_t)-1; /* auto-detect */

    g_cfg.fallback_cpu = (e = getenv("NODUS_INTERPOSE_FALLBACK")) && !strcmp(e, "cpu");

    e = getenv("NODUS_MEM_LIMIT_MB");
    if (!e) e = getenv("VGPU_MEM_LIMIT_MB");
    g_cfg.mem_limit_bytes = e ? parse_size_mb(e, 0) : 0;

    e = getenv("NODUS_RESERVE_MB");
    if (!e) e = getenv("VGPU_RESERVE_MB");
    g_cfg.reserve_bytes = e ? parse_size_mb(e, 0) : 0;

    e = getenv("NODUS_SHARED");
    if (!e) e = getenv("VGPU_SHARED");
    if (e && *e) snprintf(g_cfg.shared_path, sizeof g_cfg.shared_path, "%s", e);

    g_cfg.loom_enabled = env_true("NODUS_LOOM_ENABLE", true);
    g_cfg.loom_overcommit_bytes = parse_size_mb(getenv("NODUS_LOOM_OVERCOMMIT_MB"), 2048);
    g_cfg.loom_chunk_mb = (e = getenv("NODUS_LOOM_CHUNK_MB")) ? (uint32_t)strtoul(e, NULL, 10) : 4U;
    g_cfg.loom_min_alloc_bytes = parse_size_mb(getenv("NODUS_LOOM_MIN_ALLOC_MB"), 64);
    g_cfg.loom_auto_restore = env_true("NODUS_LOOM_AUTO_RESTORE", true);

    e = getenv("NODUS_WORKLOAD_CLASS");
    g_cfg.workload_class = (e && !strcmp(e, "best_effort")) ? NODUS_YIELD_CLASS_BEST_EFFORT
                                                             : NODUS_YIELD_CLASS_SERVING;

    e = getenv("NODUS_PULSE_SHM");
    if (e && *e) snprintf(g_cfg.pulse_shm, sizeof g_cfg.pulse_shm, "%s", e);
    g_cfg.pulse_ttft_slo_us = (e = getenv("NODUS_PULSE_TTFT_SLO_US")) ? (uint32_t)strtoul(e, NULL, 10) : 50000U;
    g_cfg.pulse_tpot_slo_us = (e = getenv("NODUS_PULSE_TPOT_SLO_US")) ? (uint32_t)strtoul(e, NULL, 10) : 15000U;

    g_cfg.yield_enabled = env_true("NODUS_YIELD_ENABLE", true);
    g_cfg.yield_interval = (e = getenv("NODUS_YIELD_INTERVAL")) ? (uint32_t)strtoul(e, NULL, 10) : 1U;
    g_cfg.high_prio = env_true("NODUS_PRIMARY_HIGH_PRIO", false);
    g_cfg.graph_hi = env_true("NODUS_PRIMARY_GRAPH_HI", true);
    g_cfg.report_sms = (e = getenv("NODUS_REPORT_SMS")) ? atoi(e) : 0;

    e = getenv("NODUS_EXT_PLUGINS");
    if (e && *e) snprintf(g_cfg.ext_plugins, sizeof g_cfg.ext_plugins, "%s", e);
    g_cfg.ext_allow_unverified = env_true("NODUS_EXT_ALLOW_UNVERIFIED", false);

    g_cfg.log_level = (e = getenv("NODUS_LOG")) ? atoi(e) : 0;
}

/* ===========================================================================
 * Shared-memory container ledger (multi-process quota, matching shim/openvgpu.c).
 * ========================================================================= */
struct shslot {
    _Atomic int pid;
    int pad;
    _Atomic uint64_t used[MAXDEV];
};
struct shreg {
    uint32_t magic;
    uint32_t nslot;
    uint64_t limit;
    struct shslot s[NSLOT];
};

static struct shreg *g_shr = NULL;
static int g_shr_fd = -1;
static _Atomic int g_shr_me = -1;

static int pid_alive(int pid) {
    return pid > 0 && (kill(pid, 0) == 0 || errno != ESRCH);
}

static void shared_open(const char *path) {
    int fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0666);
    if (fd < 0) return;
    if (flock(fd, LOCK_EX) != 0) { close(fd); return; }
    struct stat st;
    if (fstat(fd, &st) != 0 ||
        (st.st_size < (off_t)sizeof(struct shreg) && ftruncate(fd, sizeof(struct shreg)) != 0)) {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    struct shreg *r = mmap(NULL, sizeof *r, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (r != MAP_FAILED && r->magic != SHMAGIC) {
        memset(r, 0, sizeof *r);
        r->magic = SHMAGIC;
        r->nslot = NSLOT;
    }
    flock(fd, LOCK_UN);
    if (r == MAP_FAILED) { close(fd); return; }
    g_shr = r;
    g_shr_fd = fd;
}

static int shared_my_slot_locked(void) {
    int me = (int)getpid();
    int cur = atomic_load_explicit(&g_shr_me, memory_order_acquire);
    if (cur >= 0 && cur < NSLOT && atomic_load_explicit(&g_shr->s[cur].pid, memory_order_acquire) == me) {
        return cur;
    }
    int slot = -1;
    for (int i = 0; i < NSLOT && slot < 0; i++) {
        if (atomic_load_explicit(&g_shr->s[i].pid, memory_order_acquire) == me) slot = i;
    }
    for (int i = 0; i < NSLOT && slot < 0; i++) {
        if (!pid_alive(atomic_load_explicit(&g_shr->s[i].pid, memory_order_acquire))) slot = i;
    }
    if (slot >= 0) {
        for (int d = 0; d < MAXDEV; d++) atomic_store_explicit(&g_shr->s[slot].used[d], 0, memory_order_release);
        atomic_store_explicit(&g_shr->s[slot].pid, me, memory_order_release);
    }
    atomic_store_explicit(&g_shr_me, slot, memory_order_release);
    return slot;
}

static uint64_t shared_sum(int dev, int reap) {
    if (!g_shr) return 0;
    if (dev >= MAXDEV) dev = 0;
    int me_slot = atomic_load_explicit(&g_shr_me, memory_order_acquire);
    uint64_t total = 0;
    for (int i = 0; i < NSLOT; i++) {
        int pid = atomic_load_explicit(&g_shr->s[i].pid, memory_order_acquire);
        if (!pid) continue;
        if (i != me_slot && reap && !pid_alive(pid)) {
            for (int d = 0; d < MAXDEV; d++) atomic_store_explicit(&g_shr->s[i].used[d], 0, memory_order_release);
            atomic_store_explicit(&g_shr->s[i].pid, 0, memory_order_release);
            continue;
        }
        if (dev < 0) {
            for (int d = 0; d < MAXDEV; d++) {
                total += atomic_load_explicit(&g_shr->s[i].used[d], memory_order_acquire);
            }
        } else {
            total += atomic_load_explicit(&g_shr->s[i].used[dev], memory_order_acquire);
        }
    }
    return total;
}

/* ===========================================================================
 * Runtime state (all cross-thread counters and handles are _Atomic).
 * ========================================================================= */
#define MAXSLAB 4096

typedef enum { SLAB_RESIDENT = 0, SLAB_SPILLED = 1 } slab_state_t;

typedef struct {
    uint64_t key;                 /* device VA (allocs) or CUmemGenericAllocationHandle (cuMemCreate) */
    size_t size;                  /* accounted bytes */
    nodus_loom_slab_id_t loom_id; /* valid only when vmm_serviced */
    slab_state_t state;
    uint64_t last_touch_ns;
    bool vmm_serviced;            /* true: NodusLoom owns this slab's VA/physical backing */
    bool is_handle;               /* true: cuMemCreate handle entry */
    int dev;
} slab_t;

typedef struct {
    _Atomic(void *) cuda_handle;
    _Atomic(void *) cudart_handle;
    _Atomic(void *) nvml_handle;
    nodus_interpose_mode_t mode;
    bool initialized;
    size_t vmm_granularity;

    nodus_ctx_t loom_ctx;
    nodus_loom_t loom;

    nodus_pulse_t pulse;
    nodus_yield_t yield;

    pthread_mutex_t mu;
    slab_t slabs[MAXSLAB];
    int nslab;
    _Atomic uint64_t used_bytes, peak_bytes, spilled_bytes;

    _Atomic uint32_t launches_since_check;
    _Atomic uint32_t in_flight_launches;

    /* Race-free atomic telemetry counters */
    _Atomic uint32_t st_ext_plugins_loaded;
    _Atomic uint64_t st_alloc_calls;
    _Atomic uint64_t st_free_calls;
    _Atomic uint64_t st_alloc_denied;
    _Atomic uint64_t st_loom_spills;
    _Atomic uint64_t st_loom_restores;
    _Atomic uint64_t st_loom_attested_scrubs;
    _Atomic uint64_t st_launch_calls;
    _Atomic uint64_t st_graph_launch_calls;
    _Atomic uint64_t st_stream_create_calls;
    _Atomic uint64_t st_stream_sync_calls;
    _Atomic uint64_t st_pulse_publishes;
    _Atomic uint64_t st_yield_checks;
    _Atomic uint64_t st_yield_prefill_waits;
    _Atomic uint64_t st_dlsym_hits;
    _Atomic uint64_t st_getproc_hits;
} nodus_runtime_t;

static nodus_runtime_t G;
static pthread_once_t g_once = PTHREAD_ONCE_INIT;

static uint64_t mono_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000ULL + (uint64_t)t.tv_nsec;
}

static size_t align_up_size(size_t n, size_t gran) {
    if (gran <= 1) return n;
    if (n > SIZE_MAX - (gran - 1)) return n;
    return ((n + gran - 1) / gran) * gran;
}

/* ===========================================================================
 * Real-symbol resolution: ASan/TSan-safe bootstrap + dlopen(RTLD_GLOBAL) fallback.
 * ========================================================================= */
typedef void *(*dlsym_t)(void *, const char *);

__attribute__((used)) static _Atomic(void *) nodus_real_dlsym_cache;

/* Minimal non-allocating bootstrapper safe to call from the dlsym(RTLD_NEXT)
 * assembly path BEFORE constructors run (e.g. during ASan/TSan early init).
 * NEVER calls ensure_init(), malloc(), or bare dlsym(). */
#if defined(__GNUC__) || defined(__clang__)
#define NODUS_NO_SANITIZE __attribute__((no_sanitize("address", "thread", "undefined")))
#else
#define NODUS_NO_SANITIZE
#endif
__attribute__((visibility("hidden"), used)) NODUS_NO_SANITIZE void *nodus_bootstrap_real_dlsym(void);
__attribute__((visibility("hidden"), used)) NODUS_NO_SANITIZE void *nodus_bootstrap_real_dlsym(void) {
    void *p = __atomic_load_n((void **)&nodus_real_dlsym_cache, __ATOMIC_ACQUIRE);
    if (!p) {
        p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.34");
        if (!p) p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.17");
        if (!p) p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.2.5");
        if (p) __atomic_store_n((void **)&nodus_real_dlsym_cache, p, __ATOMIC_RELEASE);
    }
    return p;
}

static dlsym_t real_dlsym(void) {
    return (dlsym_t)nodus_bootstrap_real_dlsym();
}

static bool is_our_hook(void *p);

static void *get_lib_handle(_Atomic(void *) *slot, const char *env_override, const char *def_so) {
    void *h = atomic_load_explicit(slot, memory_order_acquire);
    if (h) return h;
    const char *so = (env_override && getenv(env_override) && *getenv(env_override))
                         ? getenv(env_override)
                         : def_so;
    h = dlopen(so, RTLD_NOW | RTLD_NOLOAD);
    if (!h) h = dlopen(so, RTLD_NOW | RTLD_GLOBAL);
    if (h) atomic_store_explicit(slot, h, memory_order_release);
    return h;
}

/* Internal raw dlsym wrapper (hidden, shared with hal_cuda_zh.c in same .so). */
__attribute__((visibility("hidden"))) void *nodus_interpose_raw_dlsym(void *handle, const char *symbol) {
    dlsym_t ds = real_dlsym();
    return ds ? ds(handle, symbol) : NULL;
}

/* Resolve a real underlying symbol from RTLD_NEXT first, then fall back to the
 * dlopen'd libcuda / libcudart / libnvidia-ml handle (essential for python3
 * and other processes that do not link -lcuda in DT_NEEDED). */
__attribute__((visibility("hidden"))) void *nodus_interpose_cuda_sym(const char *name) {
    dlsym_t ds = real_dlsym();
    if (!ds || !name) return NULL;
    void *p = ds(RTLD_NEXT, name);
    if (p && !is_our_hook(p)) return p;

    if (strncmp(name, "nvml", 4) == 0) {
        void *h = get_lib_handle(&G.nvml_handle, "NODUS_NVML_LIB", "libnvidia-ml.so.1");
        if (h) {
            p = ds(h, name);
            if (p && !is_our_hook(p)) return p;
        }
    } else if (strncmp(name, "cuda", 4) == 0) {
        void *h = get_lib_handle(&G.cudart_handle, "NODUS_CUDART_LIB", "libcudart.so");
        if (h) {
            p = ds(h, name);
            if (p && !is_our_hook(p)) return p;
        }
    }
    void *ch = atomic_load_explicit(&G.cuda_handle, memory_order_acquire);
    if (!ch) ch = get_lib_handle(&G.cuda_handle, "NODUS_CUDA_LIB", "libcuda.so.1");
    if (ch) {
        p = ds(ch, name);
        if (p && !is_our_hook(p)) return p;
    }
    vlog(2, "symbol not found via RTLD_NEXT or dlopen handle: %s", name);
    return NULL;
}

static void *resolve_cached(_Atomic(void *) *cache, const char *name) {
    void *p = atomic_load_explicit(cache, memory_order_acquire);
    if (p) return p;
    p = nodus_interpose_cuda_sym(name);
    if (p) atomic_store_explicit(cache, p, memory_order_release);
    return p;
}

/* ===========================================================================
 * NodusBind / NodusLoom / NodusPulse / NodusYield initialization.
 * ========================================================================= */
static void init_subsystems(void) {
    pthread_mutex_init(&G.mu, NULL);
    G.vmm_granularity = 2U << 20;

    if (g_cfg.shared_path[0]) {
        shared_open(g_cfg.shared_path);
    }

    const char *bus_name = g_cfg.pulse_shm[0] ? g_cfg.pulse_shm : NULL;
    if (nodus_pulse_open(bus_name, 1, &G.pulse) == NODUS_OK) {
        nodus_pulse_set_slo(G.pulse, g_cfg.pulse_ttft_slo_us, g_cfg.pulse_tpot_slo_us);
    } else {
        vlog(1, "NodusPulse open failed; colocation telemetry disabled");
    }

    nodus_status_t rc = NODUS_ERR_NOT_FOUND;
    if (G.mode == NODUS_INTERPOSE_MODE_CUDA) {
        (void)nodus_bind_register_cuda_zh();
        rc = nodus_ctx_create_by_name("cuda", 0, &G.loom_ctx);
        if (rc != NODUS_OK) {
            /* NEVER instantiate G.loom on CPU mmap HAL when G.mode == CUDA:
             * host mmap addresses are invalid device pointers for real CUDA kernels. */
            vlog(1, "NodusBind CUDA HAL context unavailable (rc=%d); disabling NodusLoom/NodusYield (no CPU fallback in CUDA mode)", rc);
            G.loom_ctx = NULL;
        }
    } else if (G.mode == NODUS_INTERPOSE_MODE_MOCK_CPU) {
        rc = nodus_ctx_create_by_name("cpu", 0, &G.loom_ctx);
    }

    if (rc == NODUS_OK && G.loom_ctx) {
        nodus_device_info_t info;
        if (nodus_ctx_device_info(G.loom_ctx, &info) == NODUS_OK && info.vmm_granularity_bytes > 0) {
            G.vmm_granularity = info.vmm_granularity_bytes;
        }
    }

    if (rc == NODUS_OK && G.loom_ctx && g_cfg.yield_enabled) {
        if (nodus_yield_create(G.loom_ctx, G.pulse, NULL, &G.yield) != NODUS_OK) {
            vlog(1, "NodusYield create failed");
        }
    }

    if (rc == NODUS_OK && G.loom_ctx && g_cfg.loom_enabled && G.mode == NODUS_INTERPOSE_MODE_CUDA) {
        uint64_t chunk64 = (uint64_t)g_cfg.loom_chunk_mb << 20;
        if (chunk64 < 4096ULL) chunk64 = 4096ULL;
        if (chunk64 > UINT32_MAX) chunk64 = UINT32_MAX;
        if (nodus_loom_create(G.loom_ctx, g_cfg.loom_overcommit_bytes,
                              (uint32_t)chunk64, 2, &G.loom) != NODUS_OK) {
            vlog(1, "NodusLoom create failed; overcommit spill/restore disabled");
            G.loom = NULL;
        }
    }

    if (g_cfg.ext_plugins[0]) {
        if (!g_cfg.ext_allow_unverified) {
            vlog(0, "NODUS_EXT_PLUGINS ignored: set NODUS_EXT_ALLOW_UNVERIFIED=1 or install a nodus_ext_v1 verifier");
        } else {
            char buf[1024];
            snprintf(buf, sizeof buf, "%s", g_cfg.ext_plugins);
            char *save = NULL;
            for (char *tok = strtok_r(buf, ":", &save); tok; tok = strtok_r(NULL, ":", &save)) {
                nodus_ext_handle_t h = NULL;
                nodus_status_t erc = nodus_ext_load(tok, &h);
                if (erc == NODUS_OK) {
                    atomic_fetch_add_explicit(&G.st_ext_plugins_loaded, 1, memory_order_relaxed);
                    vlog(1, "nodus_ext_v1 plugin loaded: %s", tok);
                } else {
                    vlog(1, "nodus_ext_v1 plugin load failed (rc=%d): %s", erc, tok);
                }
            }
        }
    }
}

static void detect_mode(void) {
    if (g_cfg.requested_mode == NODUS_INTERPOSE_MODE_PASSTHROUGH) {
        G.mode = NODUS_INTERPOSE_MODE_PASSTHROUGH;
        return;
    }
    if (g_cfg.requested_mode == NODUS_INTERPOSE_MODE_MOCK_CPU) {
        G.mode = NODUS_INTERPOSE_MODE_MOCK_CPU;
        return;
    }
    void *h = get_lib_handle(&G.cuda_handle, "NODUS_CUDA_LIB", "libcuda.so.1");
    if (h) {
        G.mode = NODUS_INTERPOSE_MODE_CUDA;
        return;
    }
    if (g_cfg.requested_mode == NODUS_INTERPOSE_MODE_CUDA) {
        vlog(0, "NODUS_INTERPOSE_MODE=cuda requested but libcuda.so.1 is absent; no physical GPU present");
    }
    G.mode = g_cfg.fallback_cpu ? NODUS_INTERPOSE_MODE_MOCK_CPU : NODUS_INTERPOSE_MODE_PASSTHROUGH;
}

static void nodus_interpose_init_once(void) {
    load_config();
    real_dlsym();
    if (!g_cfg.enabled) {
        G.mode = NODUS_INTERPOSE_MODE_PASSTHROUGH;
        G.initialized = true;
        vlog(1, "NODUS_INTERPOSE_ENABLE=0: interposer loaded but fully inert (passthrough)");
        return;
    }
    detect_mode();
    init_subsystems();
    G.initialized = true;
    vlog(1, "libnodus_interpose.so initialized (mode=%d, mem_limit=%llu MiB, loom=%d, yield=%d, class=%d)",
         (int)G.mode, (unsigned long long)(g_cfg.mem_limit_bytes >> 20), g_cfg.loom_enabled && G.loom != NULL,
         g_cfg.yield_enabled && G.yield != NULL, (int)g_cfg.workload_class);
}

static void ensure_init(void) { pthread_once(&g_once, nodus_interpose_init_once); }

/* ===========================================================================
 * Slab & quota accounting (process-local + optional cross-process shreg).
 * ========================================================================= */
static slab_t *slab_find_key(uint64_t key, bool is_handle) {
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].key == key && G.slabs[i].is_handle == is_handle) return &G.slabs[i];
    }
    return NULL;
}

static slab_t *slab_alloc_entry(void) {
    if (G.nslab >= MAXSLAB) return NULL;
    return &G.slabs[G.nslab++];
}

static void slab_remove(slab_t *s) {
    int idx = (int)(s - G.slabs);
    G.slabs[idx] = G.slabs[--G.nslab];
}

static uint64_t effective_used_bytes(int dev) {
    uint64_t u = g_shr ? shared_sum(dev, 0) : atomic_load_explicit(&G.used_bytes, memory_order_acquire);
    return g_cfg.reserve_bytes + u;
}

static bool budget_allows(int dev, uint64_t extra) {
    if (!g_cfg.mem_limit_bytes) return true;
    uint64_t u = g_shr ? (g_cfg.reserve_bytes + shared_sum(dev, 1))
                       : (g_cfg.reserve_bytes + atomic_load_explicit(&G.used_bytes, memory_order_acquire));
    if (extra > g_cfg.mem_limit_bytes) return false;
    return u <= g_cfg.mem_limit_bytes - extra;
}

static void bump_peak(void) {
    uint64_t u = effective_used_bytes(-1);
    uint64_t p = atomic_load_explicit(&G.peak_bytes, memory_order_acquire);
    while (u > p && !atomic_compare_exchange_weak_explicit(&G.peak_bytes, &p, u,
                                                           memory_order_relaxed, memory_order_relaxed)) {}
}

static void ledger_add(int dev, uint64_t n) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    atomic_fetch_add_explicit(&G.used_bytes, n, memory_order_acq_rel);
    if (g_shr) {
        flock(g_shr_fd, LOCK_EX);
        int me = shared_my_slot_locked();
        if (me >= 0) atomic_fetch_add_explicit(&g_shr->s[me].used[dev], n, memory_order_acq_rel);
        flock(g_shr_fd, LOCK_UN);
    }
    bump_peak();
}

static void ledger_sub(int dev, uint64_t n) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    atomic_fetch_sub_explicit(&G.used_bytes, n, memory_order_acq_rel);
    if (g_shr) {
        int me = atomic_load_explicit(&g_shr_me, memory_order_acquire);
        if (me >= 0 && atomic_load_explicit(&g_shr->s[me].pid, memory_order_acquire) == (int)getpid()) {
            atomic_fetch_sub_explicit(&g_shr->s[me].used[dev], n, memory_order_acq_rel);
        }
    }
}

/* Spill the single coldest resident VMM-serviced slab to the NodusLoom arena. */
static bool spill_one_locked(int dev, uint64_t *out_bytes) {
    if (!G.loom) return false;
    slab_t *coldest = NULL;
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].state != SLAB_RESIDENT || !G.slabs[i].vmm_serviced) continue;
        if (g_shr && dev >= 0 && G.slabs[i].dev != dev) continue;
        if (!coldest || G.slabs[i].last_touch_ns < coldest->last_touch_ns) coldest = &G.slabs[i];
    }
    if (!coldest) return false;

    nodus_loom_metrics_t m;
    if (nodus_loom_spill_slab(G.loom, coldest->loom_id, &m) != NODUS_OK) return false;

    coldest->state = SLAB_SPILLED;
    ledger_sub(coldest->dev, coldest->size);
    atomic_fetch_add_explicit(&G.spilled_bytes, coldest->size, memory_order_acq_rel);
    atomic_fetch_add_explicit(&G.st_loom_spills, 1, memory_order_relaxed);
    if (m.scrub_receipt.sig_scheme != NODUS_SCRUB_SIG_NONE) {
        atomic_fetch_add_explicit(&G.st_loom_attested_scrubs, 1, memory_order_relaxed);
    }
    if (out_bytes) *out_bytes = coldest->size;
    vlog(1, "NodusLoom spill: va=0x%llx size=%zu same_va=%u scrub_verified=%u (%.2f ms)",
         (unsigned long long)coldest->key, coldest->size, m.same_va_preserved,
         m.scrub_receipt.verified_zero, m.spill_total_ms);
    return true;
}

/* Restore a single spilled slab, strictly enforcing g_cfg.mem_limit_bytes BEFORE
 * calling nodus_loom_restore_slab(). When allow_evict is true (single-slab demand
 * restore), older resident slabs may be evicted first to stay within budget. */
static bool restore_one_locked(slab_t *s, bool allow_evict) {
    if (!G.loom || !s || s->state != SLAB_SPILLED) return false;
    if (!budget_allows(s->dev, s->size)) {
        if (allow_evict) {
            uint64_t reclaimed = 0;
            while (!budget_allows(s->dev, s->size) && spill_one_locked(s->dev, &reclaimed)) {}
        }
        if (!budget_allows(s->dev, s->size)) {
            return false;
        }
    }
    nodus_loom_metrics_t m;
    if (nodus_loom_restore_slab(G.loom, s->loom_id, &m) != NODUS_OK) return false;
    s->state = SLAB_RESIDENT;
    s->last_touch_ns = mono_ns();
    ledger_add(s->dev, s->size);
    atomic_fetch_sub_explicit(&G.spilled_bytes, s->size, memory_order_acq_rel);
    atomic_fetch_add_explicit(&G.st_loom_restores, 1, memory_order_relaxed);
    vlog(1, "NodusLoom restore: va=0x%llx size=%zu bit_exact=%u (%.2f ms)",
         (unsigned long long)s->key, s->size, m.crc_bit_exact, m.restore_total_ms);
    return true;
}

/* Restore all spilled slabs simultaneously (required before a kernel launch).
 * Returns false without breaching NODUS_MEM_LIMIT_MB if all live slabs cannot
 * fit concurrently or if any HAL restore fails. */
static bool restore_all_spilled_locked(void) {
    if (!G.loom || atomic_load_explicit(&G.spilled_bytes, memory_order_acquire) == 0) return true;
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].state == SLAB_SPILLED) {
            if (!restore_one_locked(&G.slabs[i], false)) {
                return false;
            }
        }
    }
    return true;
}

/* Opportunistically restore spilled slabs while idle, stopping immediately when
 * restoring the next slab would exceed NODUS_MEM_LIMIT_MB. */
static void restore_all_if_idle_locked(void) {
    if (!G.loom || !g_cfg.loom_auto_restore ||
        atomic_load_explicit(&G.spilled_bytes, memory_order_acquire) == 0) return;
    if (G.pulse) {
        nodus_pulse_snapshot_t snap;
        if (nodus_pulse_read(G.pulse, &snap) == NODUS_OK && snap.phase != NODUS_PULSE_IDLE) return;
    }
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].state == SLAB_SPILLED) {
            if (!budget_allows(G.slabs[i].dev, G.slabs[i].size)) break;
            if (!restore_one_locked(&G.slabs[i], false)) break;
        }
    }
}

NODUS_API nodus_status_t nodus_interpose_ensure_resident(uint64_t device_va) {
    ensure_init();
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find_key(device_va, false);
    nodus_status_t rc = NODUS_ERR_NOT_FOUND;
    if (s) {
        if (s->state == SLAB_RESIDENT) {
            rc = NODUS_OK;
        } else {
            rc = restore_one_locked(s, true) ? NODUS_OK : NODUS_ERR_NOMEM;
        }
    }
    pthread_mutex_unlock(&G.mu);
    return rc;
}

NODUS_API nodus_status_t nodus_interpose_spill_coldest(uint64_t *out_reclaimed_bytes) {
    ensure_init();
    pthread_mutex_lock(&G.mu);
    bool ok = spill_one_locked(-1, out_reclaimed_bytes);
    pthread_mutex_unlock(&G.mu);
    return ok ? NODUS_OK : NODUS_ERR_NOT_FOUND;
}

/* ===========================================================================
 * Lazy primary CUDA context binding for Runtime API (cudaMalloc / cudaFree).
 * ========================================================================= */
static _Atomic(void *) r_cuInit;
static _Atomic(void *) r_cuCtxGetCurrent;
static _Atomic(void *) r_cuCtxSetCurrent;
static _Atomic(void *) r_cuDeviceGet;
static _Atomic(void *) r_cuDevicePrimaryCtxRetain;
static _Atomic(void *) r_cudaGetDevice;

static void ensure_cuda_primary_ctx(void) {
    typedef CUresult (*cuCtxGetCurrent_t)(CUcontext *);
    typedef CUresult (*cuInit_t)(unsigned int);
    typedef CUresult (*cuDeviceGet_t)(CUdevice *, int);
    typedef CUresult (*cuDevicePrimaryCtxRetain_t)(CUcontext *, CUdevice);
    typedef CUresult (*cuCtxSetCurrent_t)(CUcontext);
    typedef cudaError_t (*cudaGetDevice_t)(int *);

    cuCtxGetCurrent_t fn_getctx = (cuCtxGetCurrent_t)resolve_cached(&r_cuCtxGetCurrent, "cuCtxGetCurrent");
    CUcontext ctx = NULL;
    if (fn_getctx && fn_getctx(&ctx) == CUDA_SUCCESS && ctx != NULL) return;

    int dev_idx = 0;
    cudaGetDevice_t fn_getdev = (cudaGetDevice_t)resolve_cached(&r_cudaGetDevice, "cudaGetDevice");
    if (fn_getdev) (void)fn_getdev(&dev_idx);

    cuInit_t fn_init = (cuInit_t)resolve_cached(&r_cuInit, "cuInit");
    cuDeviceGet_t fn_dget = (cuDeviceGet_t)resolve_cached(&r_cuDeviceGet, "cuDeviceGet");
    cuDevicePrimaryCtxRetain_t fn_retain = (cuDevicePrimaryCtxRetain_t)resolve_cached(&r_cuDevicePrimaryCtxRetain, "cuDevicePrimaryCtxRetain");
    cuCtxSetCurrent_t fn_setctx = (cuCtxSetCurrent_t)resolve_cached(&r_cuCtxSetCurrent, "cuCtxSetCurrent");

    if (fn_init) (void)fn_init(0);
    CUdevice dev = 0;
    if (fn_dget && fn_retain && fn_setctx &&
        fn_dget(&dev, dev_idx) == CUDA_SUCCESS &&
        fn_retain(&ctx, dev) == CUDA_SUCCESS && ctx != NULL) {
        (void)fn_setctx(ctx);
    }
}

/* ===========================================================================
 * Budget check + cold-slab eviction helper (shared across all alloc APIs).
 * Returns true if budget is available (possibly after spilling cold slabs).
 * ========================================================================= */
static bool ensure_budget_or_evict(int dev, uint64_t bytes) {
    if (budget_allows(dev, bytes)) return true;
    pthread_mutex_lock(&G.mu);
    uint64_t reclaimed = 0;
    while (!budget_allows(dev, bytes) && spill_one_locked(dev, &reclaimed)) {}
    pthread_mutex_unlock(&G.mu);
    if (!budget_allows(dev, bytes)) {
        atomic_fetch_add_explicit(&G.st_alloc_denied, 1, memory_order_relaxed);
        vlog(1, "allocation of %llu bytes on dev %d refused: %llu/%llu MiB used (no more spillable slabs)",
             (unsigned long long)bytes, dev,
             (unsigned long long)(effective_used_bytes(dev) >> 20),
             (unsigned long long)(g_cfg.mem_limit_bytes >> 20));
        return false;
    }
    return true;
}

/* ===========================================================================
 * Memory interception: all 8 Driver APIs + Runtime APIs + NVML v1/v2.
 * ========================================================================= */
static _Atomic(void *) r_cuMemAlloc;
static _Atomic(void *) r_cuMemFree;
static _Atomic(void *) r_cuMemAllocPitch;
static _Atomic(void *) r_cuMemAllocManaged;
static _Atomic(void *) r_cuMemAllocAsync;
static _Atomic(void *) r_cuMemAllocAsync_ptsz;
static _Atomic(void *) r_cuMemFreeAsync;
static _Atomic(void *) r_cuMemFreeAsync_ptsz;
static _Atomic(void *) r_cuMemAllocFromPoolAsync;
static _Atomic(void *) r_cuMemAllocFromPoolAsync_ptsz;
static _Atomic(void *) r_cuMemCreate;
static _Atomic(void *) r_cuMemRelease;
static _Atomic(void *) r_cuMemGetInfo;
static _Atomic(void *) r_cuDeviceTotalMem;
static _Atomic(void *) r_cudaMemGetInfo;
static _Atomic(void *) r_cudaMallocAsync;
static _Atomic(void *) r_cudaFreeAsync;
static _Atomic(void *) r_nvmlDeviceGetMemoryInfo;
static _Atomic(void *) r_nvmlDeviceGetMemoryInfo_v2;

/* Returns:
 *   CUDA_SUCCESS             — allocated and accounted via NodusLoom VMM
 *   CUDA_ERROR_OUT_OF_MEMORY — hard VRAM cap exceeded (do NOT fall through)
 *   -1                       — VMM unavailable; caller may fall through */
static int vmm_alloc(size_t n, CUdeviceptr *out_va) {
    const size_t aligned_n = align_up_size(n, G.vmm_granularity);
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    if (!ensure_budget_or_evict(0, aligned_n)) {
        return CUDA_ERROR_OUT_OF_MEMORY;
    }

    nodus_loom_slab_id_t id = 0;
    uint64_t va = 0;
    nodus_status_t lrc = nodus_loom_alloc_slab(G.loom, aligned_n, &id, &va);
    if (lrc != NODUS_OK) {
        return -1; /* VMM path failed/unsupported; allow fallback */
    }

    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_alloc_entry();
    if (s) {
        *s = (slab_t){.key = va, .size = aligned_n, .loom_id = id, .state = SLAB_RESIDENT,
                      .last_touch_ns = mono_ns(), .vmm_serviced = true, .is_handle = false, .dev = 0};
    } else {
        pthread_mutex_unlock(&G.mu);
        nodus_loom_free_slab(G.loom, id);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    pthread_mutex_unlock(&G.mu);

    ledger_add(0, aligned_n);
    *out_va = (CUdeviceptr)va;
    return CUDA_SUCCESS;
}

static CUresult vmm_free(CUdeviceptr va) {
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find_key((uint64_t)va, false);
    slab_t copy = {0};
    bool found = false;
    if (s) { copy = *s; found = true; slab_remove(s); }
    pthread_mutex_unlock(&G.mu);
    if (!found) return CUDA_ERROR_NOT_INITIALIZED;

    if (copy.state == SLAB_RESIDENT) {
        ledger_sub(copy.dev, copy.size);
    } else {
        atomic_fetch_sub_explicit(&G.spilled_bytes, copy.size, memory_order_acq_rel);
    }
    nodus_loom_free_slab(G.loom, copy.loom_id);
    return CUDA_SUCCESS;
}

static bool should_vmm_service(size_t n) {
    return G.mode == NODUS_INTERPOSE_MODE_CUDA && g_cfg.loom_enabled && G.loom &&
           n >= g_cfg.loom_min_alloc_bytes;
}

static void record_non_vmm_slab(uint64_t key, size_t size, bool is_handle, int dev) {
    ledger_add(dev, size);
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_alloc_entry();
    if (s) {
        *s = (slab_t){.key = key, .size = size, .state = SLAB_RESIDENT,
                      .last_touch_ns = mono_ns(), .vmm_serviced = false, .is_handle = is_handle, .dev = dev};
    }
    pthread_mutex_unlock(&G.mu);
}

static bool remove_non_vmm_slab(uint64_t key, bool is_handle, slab_t *out_copy) {
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find_key(key, is_handle);
    bool found = false;
    if (s) {
        *out_copy = *s;
        found = true;
        slab_remove(s);
    }
    pthread_mutex_unlock(&G.mu);
    return found;
}

NODUS_API CUresult cuMemAlloc_v2(CUdeviceptr *dptr, size_t bytesize) {
    ensure_init();
    typedef CUresult (*fn_t)(CUdeviceptr *, size_t);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemAlloc, "cuMemAlloc_v2");
    if (!fn) fn = (fn_t)resolve_cached(&r_cuMemAlloc, "cuMemAlloc");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    if (should_vmm_service(bytesize)) {
        int vr = vmm_alloc(bytesize, dptr);
        if (vr == CUDA_SUCCESS) return CUDA_SUCCESS;
        if (vr == CUDA_ERROR_OUT_OF_MEMORY) return CUDA_ERROR_OUT_OF_MEMORY;
    }
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    if (!ensure_budget_or_evict(0, bytesize)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(dptr, bytesize);
    if (r == CUDA_SUCCESS && dptr) record_non_vmm_slab((uint64_t)*dptr, bytesize, false, 0);
    return r;
}
NODUS_API CUresult cuMemAlloc(CUdeviceptr *dptr, size_t bytesize) { return cuMemAlloc_v2(dptr, bytesize); }

NODUS_API CUresult cuMemFree_v2(CUdeviceptr dptr) {
    ensure_init();
    if (!dptr) return CUDA_SUCCESS;
    atomic_fetch_add_explicit(&G.st_free_calls, 1, memory_order_relaxed);
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find_key((uint64_t)dptr, false);
    bool vmm = s && s->vmm_serviced;
    pthread_mutex_unlock(&G.mu);
    if (vmm) return vmm_free(dptr);

    typedef CUresult (*fn_t)(CUdeviceptr);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemFree, "cuMemFree_v2");
    if (!fn) fn = (fn_t)resolve_cached(&r_cuMemFree, "cuMemFree");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    slab_t copy = {0};
    bool found = remove_non_vmm_slab((uint64_t)dptr, false, &copy);
    CUresult r = fn(dptr);
    if (r == CUDA_SUCCESS && found) ledger_sub(copy.dev, copy.size);
    return r;
}
NODUS_API CUresult cuMemFree(CUdeviceptr dptr) { return cuMemFree_v2(dptr); }

NODUS_API CUresult cuMemAllocPitch_v2(CUdeviceptr *dptr, size_t *pPitch, size_t w, size_t h, unsigned int elemSize) {
    ensure_init();
    typedef CUresult (*fn_t)(CUdeviceptr *, size_t *, size_t, size_t, unsigned int);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemAllocPitch, "cuMemAllocPitch_v2");
    if (!fn) fn = (fn_t)resolve_cached(&r_cuMemAllocPitch, "cuMemAllocPitch");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    size_t est = (w && h <= SIZE_MAX / w) ? w * h : SIZE_MAX;
    if (!ensure_budget_or_evict(0, est)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(dptr, pPitch, w, h, elemSize);
    if (r == CUDA_SUCCESS && dptr) {
        size_t actual = (pPitch && *pPitch && h <= SIZE_MAX / *pPitch) ? (*pPitch * h) : est;
        record_non_vmm_slab((uint64_t)*dptr, actual, false, 0);
    }
    return r;
}
NODUS_API CUresult cuMemAllocPitch(CUdeviceptr *dptr, size_t *pPitch, size_t w, size_t h, unsigned int elemSize) {
    return cuMemAllocPitch_v2(dptr, pPitch, w, h, elemSize);
}

NODUS_API CUresult cuMemAllocManaged(CUdeviceptr *dptr, size_t bytesize, unsigned int flags) {
    ensure_init();
    typedef CUresult (*fn_t)(CUdeviceptr *, size_t, unsigned int);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemAllocManaged, "cuMemAllocManaged");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    if (!ensure_budget_or_evict(0, bytesize)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(dptr, bytesize, flags);
    if (r == CUDA_SUCCESS && dptr) record_non_vmm_slab((uint64_t)*dptr, bytesize, false, 0);
    return r;
}

static CUresult cu_mem_alloc_async_impl(_Atomic(void *) *cache, const char *sym,
                                        CUdeviceptr *dptr, size_t bytesize, CUstream stream) {
    ensure_init();
    typedef CUresult (*fn_t)(CUdeviceptr *, size_t, CUstream);
    fn_t fn = (fn_t)resolve_cached(cache, sym);
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    if (!ensure_budget_or_evict(0, bytesize)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(dptr, bytesize, stream);
    if (r == CUDA_SUCCESS && dptr) record_non_vmm_slab((uint64_t)*dptr, bytesize, false, 0);
    return r;
}
NODUS_API CUresult cuMemAllocAsync(CUdeviceptr *dptr, size_t bytesize, CUstream stream) {
    return cu_mem_alloc_async_impl(&r_cuMemAllocAsync, "cuMemAllocAsync", dptr, bytesize, stream);
}
NODUS_API CUresult cuMemAllocAsync_ptsz(CUdeviceptr *dptr, size_t bytesize, CUstream stream) {
    return cu_mem_alloc_async_impl(&r_cuMemAllocAsync_ptsz, "cuMemAllocAsync_ptsz", dptr, bytesize, stream);
}

static CUresult cu_mem_free_async_impl(_Atomic(void *) *cache, const char *sym,
                                       CUdeviceptr dptr, CUstream stream) {
    ensure_init();
    if (!dptr) return CUDA_SUCCESS;
    atomic_fetch_add_explicit(&G.st_free_calls, 1, memory_order_relaxed);
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find_key((uint64_t)dptr, false);
    bool vmm = s && s->vmm_serviced;
    pthread_mutex_unlock(&G.mu);
    if (vmm) return vmm_free(dptr);

    typedef CUresult (*fn_t)(CUdeviceptr, CUstream);
    fn_t fn = (fn_t)resolve_cached(cache, sym);
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    slab_t copy = {0};
    bool found = remove_non_vmm_slab((uint64_t)dptr, false, &copy);
    CUresult r = fn(dptr, stream);
    if (r == CUDA_SUCCESS && found) ledger_sub(copy.dev, copy.size);
    return r;
}
NODUS_API CUresult cuMemFreeAsync(CUdeviceptr dptr, CUstream stream) {
    return cu_mem_free_async_impl(&r_cuMemFreeAsync, "cuMemFreeAsync", dptr, stream);
}
NODUS_API CUresult cuMemFreeAsync_ptsz(CUdeviceptr dptr, CUstream stream) {
    return cu_mem_free_async_impl(&r_cuMemFreeAsync_ptsz, "cuMemFreeAsync_ptsz", dptr, stream);
}

static CUresult cu_mem_alloc_pool_async_impl(_Atomic(void *) *cache, const char *sym,
                                             CUdeviceptr *dptr, size_t bytesize,
                                             CUmemoryPool pool, CUstream stream) {
    ensure_init();
    typedef CUresult (*fn_t)(CUdeviceptr *, size_t, CUmemoryPool, CUstream);
    fn_t fn = (fn_t)resolve_cached(cache, sym);
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    if (!ensure_budget_or_evict(0, bytesize)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(dptr, bytesize, pool, stream);
    if (r == CUDA_SUCCESS && dptr) record_non_vmm_slab((uint64_t)*dptr, bytesize, false, 0);
    return r;
}
NODUS_API CUresult cuMemAllocFromPoolAsync(CUdeviceptr *dptr, size_t bytesize, CUmemoryPool pool, CUstream stream) {
    return cu_mem_alloc_pool_async_impl(&r_cuMemAllocFromPoolAsync, "cuMemAllocFromPoolAsync", dptr, bytesize, pool, stream);
}
NODUS_API CUresult cuMemAllocFromPoolAsync_ptsz(CUdeviceptr *dptr, size_t bytesize, CUmemoryPool pool, CUstream stream) {
    return cu_mem_alloc_pool_async_impl(&r_cuMemAllocFromPoolAsync_ptsz, "cuMemAllocFromPoolAsync_ptsz", dptr, bytesize, pool, stream);
}

NODUS_API CUresult cuMemCreate(CUmemGenericAllocationHandle *handle, size_t size,
                               const cu_mem_alloc_prop_t *prop, unsigned long long flags) {
    ensure_init();
    typedef CUresult (*fn_t)(CUmemGenericAllocationHandle *, size_t, const cu_mem_alloc_prop_t *, unsigned long long);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemCreate, "cuMemCreate");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    bool is_dev = !prop || prop->location_type == CU_MEM_LOCATION_TYPE_DEVICE;
    int dev = (prop && prop->location_id >= 0 && prop->location_id < MAXDEV) ? prop->location_id : 0;
    if (is_dev) {
        atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
        if (!ensure_budget_or_evict(dev, size)) return CUDA_ERROR_OUT_OF_MEMORY;
    }
    CUresult r = fn(handle, size, prop, flags);
    if (r == CUDA_SUCCESS && is_dev && handle) {
        record_non_vmm_slab((uint64_t)*handle, size, true, dev);
    }
    return r;
}

NODUS_API CUresult cuMemRelease(CUmemGenericAllocationHandle handle) {
    ensure_init();
    typedef CUresult (*fn_t)(CUmemGenericAllocationHandle);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemRelease, "cuMemRelease");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_free_calls, 1, memory_order_relaxed);
    slab_t copy = {0};
    bool found = remove_non_vmm_slab((uint64_t)handle, true, &copy);
    CUresult r = fn(handle);
    if (r == CUDA_SUCCESS && found) ledger_sub(copy.dev, copy.size);
    return r;
}

NODUS_API CUresult cuMemGetInfo_v2(size_t *free_bytes, size_t *total_bytes) {
    ensure_init();
    typedef CUresult (*fn_t)(size_t *, size_t *);
    fn_t fn = (fn_t)resolve_cached(&r_cuMemGetInfo, "cuMemGetInfo_v2");
    if (!fn) fn = (fn_t)resolve_cached(&r_cuMemGetInfo, "cuMemGetInfo");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    CUresult r = fn(free_bytes, total_bytes);
    if (r == CUDA_SUCCESS && free_bytes && total_bytes && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < *total_bytes ? g_cfg.mem_limit_bytes : *total_bytes;
        uint64_t u = effective_used_bytes(0);
        uint64_t f = u < t ? t - u : 0;
        if (f > *free_bytes) f = *free_bytes;
        *total_bytes = (size_t)t;
        *free_bytes = (size_t)f;
    }
    return r;
}
NODUS_API CUresult cuMemGetInfo(size_t *free_bytes, size_t *total_bytes) { return cuMemGetInfo_v2(free_bytes, total_bytes); }

NODUS_API CUresult cuDeviceTotalMem_v2(size_t *bytes, CUdevice dev) {
    ensure_init();
    typedef CUresult (*fn_t)(size_t *, CUdevice);
    fn_t fn = (fn_t)resolve_cached(&r_cuDeviceTotalMem, "cuDeviceTotalMem_v2");
    if (!fn) fn = (fn_t)resolve_cached(&r_cuDeviceTotalMem, "cuDeviceTotalMem");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    CUresult r = fn(bytes, dev);
    if (r == CUDA_SUCCESS && bytes && g_cfg.mem_limit_bytes && g_cfg.mem_limit_bytes < *bytes) {
        *bytes = (size_t)g_cfg.mem_limit_bytes;
    }
    return r;
}
NODUS_API CUresult cuDeviceTotalMem(size_t *bytes, CUdevice dev) { return cuDeviceTotalMem_v2(bytes, dev); }

/* --------------------------------------------------------------------------
 * CUDA Runtime API: cudaMalloc / cudaFree / cudaMallocAsync / cudaFreeAsync / cudaMemGetInfo.
 * ------------------------------------------------------------------------ */
NODUS_API cudaError_t cudaMalloc(void **devPtr, size_t size) {
    ensure_init();
    if (!devPtr) return 1 /* cudaErrorInvalidValue */;
    ensure_cuda_primary_ctx();
    CUdeviceptr va = 0;
    CUresult r = cuMemAlloc_v2(&va, size);
    if (r == CUDA_SUCCESS) { *devPtr = (void *)(uintptr_t)va; return 0; }
    return 2 /* cudaErrorMemoryAllocation */;
}

NODUS_API cudaError_t cudaFree(void *devPtr) {
    ensure_init();
    if (!devPtr) return 0 /* cudaSuccess: cudaFree(NULL) is always a no-op */;
    CUresult r = cuMemFree_v2((CUdeviceptr)(uintptr_t)devPtr);
    return r == CUDA_SUCCESS ? 0 : 999;
}

NODUS_API cudaError_t cudaMallocAsync(void **devPtr, size_t size, cudaStream_t stream) {
    ensure_init();
    typedef cudaError_t (*fn_t)(void **, size_t, cudaStream_t);
    fn_t fn = (fn_t)resolve_cached(&r_cudaMallocAsync, "cudaMallocAsync");
    if (!fn) return cudaMalloc(devPtr, size);
    atomic_fetch_add_explicit(&G.st_alloc_calls, 1, memory_order_relaxed);
    if (!ensure_budget_or_evict(0, size)) return 2;
    cudaError_t r = fn(devPtr, size, stream);
    if (r == 0 && devPtr) record_non_vmm_slab((uint64_t)(uintptr_t)*devPtr, size, false, 0);
    return r;
}

NODUS_API cudaError_t cudaFreeAsync(void *devPtr, cudaStream_t stream) {
    ensure_init();
    if (!devPtr) return 0;
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find_key((uint64_t)(uintptr_t)devPtr, false);
    bool vmm = s && s->vmm_serviced;
    pthread_mutex_unlock(&G.mu);
    if (vmm) {
        atomic_fetch_add_explicit(&G.st_free_calls, 1, memory_order_relaxed);
        return vmm_free((CUdeviceptr)(uintptr_t)devPtr) == CUDA_SUCCESS ? 0 : 999;
    }

    typedef cudaError_t (*fn_t)(void *, cudaStream_t);
    fn_t fn = (fn_t)resolve_cached(&r_cudaFreeAsync, "cudaFreeAsync");
    if (!fn) return cudaFree(devPtr);
    atomic_fetch_add_explicit(&G.st_free_calls, 1, memory_order_relaxed);
    slab_t copy = {0};
    bool found = remove_non_vmm_slab((uint64_t)(uintptr_t)devPtr, false, &copy);
    cudaError_t r = fn(devPtr, stream);
    if (r == 0 && found) ledger_sub(copy.dev, copy.size);
    return r;
}

NODUS_API cudaError_t cudaMemGetInfo(size_t *free_bytes, size_t *total_bytes) {
    ensure_init();
    typedef cudaError_t (*fn_t)(size_t *, size_t *);
    fn_t fn = (fn_t)resolve_cached(&r_cudaMemGetInfo, "cudaMemGetInfo");
    if (!fn) {
        ensure_cuda_primary_ctx();
        return cuMemGetInfo_v2(free_bytes, total_bytes) == CUDA_SUCCESS ? 0 : 999;
    }
    cudaError_t r = fn(free_bytes, total_bytes);
    if (r == 0 && free_bytes && total_bytes && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < *total_bytes ? g_cfg.mem_limit_bytes : *total_bytes;
        uint64_t u = effective_used_bytes(0);
        uint64_t f = u < t ? t - u : 0;
        if (f > *free_bytes) f = *free_bytes;
        *total_bytes = (size_t)t;
        *free_bytes = (size_t)f;
    }
    return r;
}

/* --------------------------------------------------------------------------
 * NVML memory virtualization (v1 + v2).
 * ------------------------------------------------------------------------ */
NODUS_API nvmlReturn_t nvmlDeviceGetMemoryInfo(nvmlDevice_t device, nvmlMemory_t *memory) {
    ensure_init();
    typedef nvmlReturn_t (*fn_t)(nvmlDevice_t, nvmlMemory_t *);
    fn_t fn = (fn_t)resolve_cached(&r_nvmlDeviceGetMemoryInfo, "nvmlDeviceGetMemoryInfo");
    if (!fn) return 12 /* NVML_ERROR_FUNCTION_NOT_FOUND */;
    nvmlReturn_t r = fn(device, memory);
    if (r == 0 && memory && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < memory->total ? g_cfg.mem_limit_bytes : memory->total;
        uint64_t u = effective_used_bytes(0);
        uint64_t f = u < t ? t - u : 0;
        memory->total = t;
        memory->free = f;
        memory->used = t - f;
    }
    return r;
}

NODUS_API nvmlReturn_t nvmlDeviceGetMemoryInfo_v2(nvmlDevice_t device, nvmlMemory_v2_t *memory) {
    ensure_init();
    typedef nvmlReturn_t (*fn_t)(nvmlDevice_t, nvmlMemory_v2_t *);
    fn_t fn = (fn_t)resolve_cached(&r_nvmlDeviceGetMemoryInfo_v2, "nvmlDeviceGetMemoryInfo_v2");
    if (!fn) return 12;
    nvmlReturn_t r = fn(device, memory);
    if (r == 0 && memory && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < memory->total ? g_cfg.mem_limit_bytes : memory->total;
        uint64_t u = effective_used_bytes(0);
        uint64_t f = u < t ? t - u : 0;
        memory->total = t;
        memory->reserved = 0;
        memory->free = f;
        memory->used = t - f;
    }
    return r;
}

/* ===========================================================================
 * Kernel launch / stream submission interception:
 *   1. Restores any spilled VMM slabs BEFORE launching the kernel.
 *   2. Brackets launch with balanced NodusPulse delta (+d / -d -> returns to IDLE).
 *   3. Brackets launch with NodusYield begin_quantum / end_quantum and routes
 *      default-stream launches to dec.native_stream when high_prio is enabled.
 * ========================================================================= */
typedef struct {
    int32_t prefill_delta;
    int32_t decode_delta;
    bool yield_active;
    nodus_tier_role_t yield_role;
} launch_ctx_t;

static bool on_launch_begin(CUstream *stream_inout, bool is_graph, launch_ctx_t *lctx) {
    memset(lctx, 0, sizeof *lctx);
    atomic_fetch_add_explicit(&G.st_launch_calls, 1, memory_order_relaxed);

    /* Ensure all spilled slabs are resident BEFORE kernel execution so the kernel
     * never dereferences an unmapped VA (CUDA_ERROR_ILLEGAL_ADDRESS). If restoring
     * all live slabs would breach NODUS_MEM_LIMIT_MB or fails in HAL, fail the
     * launch cleanly with OOM instead of breaching the cap or launching unmapped. */
    if (G.loom && atomic_load_explicit(&G.spilled_bytes, memory_order_acquire) > 0) {
        pthread_mutex_lock(&G.mu);
        bool restored = restore_all_spilled_locked();
        pthread_mutex_unlock(&G.mu);
        if (!restored) {
            atomic_fetch_add_explicit(&G.st_alloc_denied, 1, memory_order_relaxed);
            return false;
        }
    }

    uint32_t inflight = atomic_fetch_add_explicit(&G.in_flight_launches, 1, memory_order_acq_rel) + 1;
    /* Only SERVING workloads publish PREFILL/DECODE activity to NodusPulse;
     * BEST_EFFORT workloads must never publish serving phases or self-yield. */
    if (G.pulse && g_cfg.workload_class == NODUS_YIELD_CLASS_SERVING) {
        lctx->prefill_delta = (inflight > 2U) ? 1 : 0;
        lctx->decode_delta = 1;
        nodus_pulse_delta(G.pulse, lctx->prefill_delta, lctx->decode_delta, 0, 0);
        atomic_fetch_add_explicit(&G.st_pulse_publishes, 1, memory_order_relaxed);
    }
    if (G.yield && g_cfg.yield_enabled) {
        uint32_t interval = g_cfg.yield_interval ? g_cfg.yield_interval : 1U;
        if ((atomic_fetch_add_explicit(&G.launches_since_check, 1, memory_order_relaxed) % interval) == 0U) {
            nodus_yield_decision_t dec;
            if (nodus_yield_begin_quantum_for_class(G.yield, g_cfg.workload_class,
                                                    NODUS_YIELD_QUANTUM_COMPUTE, &dec) == NODUS_OK) {
                atomic_fetch_add_explicit(&G.st_yield_checks, 1, memory_order_relaxed);
                if (dec.yielded_for_prefill) {
                    atomic_fetch_add_explicit(&G.st_yield_prefill_waits, 1, memory_order_relaxed);
                }
                lctx->yield_active = true;
                lctx->yield_role = dec.selected_role;
                if (stream_inout && *stream_inout == NULL && dec.native_stream != NULL) {
                    if (g_cfg.high_prio || (is_graph && g_cfg.graph_hi)) {
                        *stream_inout = (CUstream)dec.native_stream;
                    }
                }
            }
        }
    }
    return true;
}

static void on_launch_end(const launch_ctx_t *lctx) {
    if (lctx->yield_active && G.yield) {
        nodus_yield_end_quantum(G.yield, lctx->yield_role);
    }
    if (G.pulse && (lctx->prefill_delta != 0 || lctx->decode_delta != 0)) {
        nodus_pulse_delta(G.pulse, -lctx->prefill_delta, -lctx->decode_delta, 0, 0);
    }
    uint32_t inflight = atomic_load_explicit(&G.in_flight_launches, memory_order_acquire);
    while (inflight > 0 &&
           !atomic_compare_exchange_weak_explicit(&G.in_flight_launches, &inflight, inflight - 1,
                                                  memory_order_acq_rel, memory_order_relaxed)) {}
}

typedef struct CUfunc_st *CUfunction;
static _Atomic(void *) r_cuLaunchKernel;
NODUS_API CUresult cuLaunchKernel(CUfunction f, unsigned gx, unsigned gy, unsigned gz,
                                  unsigned bx, unsigned by, unsigned bz, unsigned shmem,
                                  CUstream stream, void **kernelParams, void **extra) {
    ensure_init();
    typedef CUresult (*fn_t)(CUfunction, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned,
                             unsigned, CUstream, void **, void **);
    fn_t fn = (fn_t)resolve_cached(&r_cuLaunchKernel, "cuLaunchKernel");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    launch_ctx_t lctx;
    if (!on_launch_begin(&stream, false, &lctx)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(f, gx, gy, gz, bx, by, bz, shmem, stream, kernelParams, extra);
    on_launch_end(&lctx);
    return r;
}

typedef struct { unsigned int x, y, z; } dim3_placeholder_t;
static _Atomic(void *) r_cudaLaunchKernel;
NODUS_API cudaError_t cudaLaunchKernel(const void *func, dim3_placeholder_t gridDim,
                                       dim3_placeholder_t blockDim, void **args,
                                       size_t sharedMem, cudaStream_t stream) {
    ensure_init();
    typedef cudaError_t (*fn_t)(const void *, dim3_placeholder_t, dim3_placeholder_t, void **, size_t, cudaStream_t);
    fn_t fn = (fn_t)resolve_cached(&r_cudaLaunchKernel, "cudaLaunchKernel");
    if (!fn) return 999;
    launch_ctx_t lctx;
    CUstream cs = (CUstream)stream;
    if (!on_launch_begin(&cs, false, &lctx)) return 2 /* cudaErrorMemoryAllocation */;
    cudaError_t r = fn(func, gridDim, blockDim, args, sharedMem, (cudaStream_t)cs);
    on_launch_end(&lctx);
    return r;
}

static _Atomic(void *) r_cuGraphLaunch;
NODUS_API CUresult cuGraphLaunch(CUgraphExec exec, CUstream stream) {
    ensure_init();
    typedef CUresult (*fn_t)(CUgraphExec, CUstream);
    fn_t fn = (fn_t)resolve_cached(&r_cuGraphLaunch, "cuGraphLaunch");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_graph_launch_calls, 1, memory_order_relaxed);
    launch_ctx_t lctx;
    if (!on_launch_begin(&stream, true, &lctx)) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = fn(exec, stream);
    on_launch_end(&lctx);
    return r;
}

static _Atomic(void *) r_cudaGraphLaunch;
NODUS_API cudaError_t cudaGraphLaunch(cudaGraphExec_t exec, cudaStream_t stream) {
    ensure_init();
    typedef cudaError_t (*fn_t)(cudaGraphExec_t, cudaStream_t);
    fn_t fn = (fn_t)resolve_cached(&r_cudaGraphLaunch, "cudaGraphLaunch");
    if (!fn) return 999;
    atomic_fetch_add_explicit(&G.st_graph_launch_calls, 1, memory_order_relaxed);
    launch_ctx_t lctx;
    CUstream cs = (CUstream)stream;
    if (!on_launch_begin(&cs, true, &lctx)) return 2 /* cudaErrorMemoryAllocation */;
    cudaError_t r = fn(exec, (cudaStream_t)cs);
    on_launch_end(&lctx);
    return r;
}

static _Atomic(void *) r_cuStreamSynchronize;
NODUS_API CUresult cuStreamSynchronize(CUstream stream) {
    ensure_init();
    typedef CUresult (*fn_t)(CUstream);
    fn_t fn = (fn_t)resolve_cached(&r_cuStreamSynchronize, "cuStreamSynchronize");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_stream_sync_calls, 1, memory_order_relaxed);
    CUresult r = fn(stream);
    pthread_mutex_lock(&G.mu);
    restore_all_if_idle_locked();
    pthread_mutex_unlock(&G.mu);
    return r;
}

static _Atomic(void *) r_cudaStreamSynchronize;
NODUS_API cudaError_t cudaStreamSynchronize(cudaStream_t stream) {
    ensure_init();
    typedef cudaError_t (*fn_t)(cudaStream_t);
    fn_t fn = (fn_t)resolve_cached(&r_cudaStreamSynchronize, "cudaStreamSynchronize");
    if (!fn) return 999;
    atomic_fetch_add_explicit(&G.st_stream_sync_calls, 1, memory_order_relaxed);
    cudaError_t r = fn(stream);
    pthread_mutex_lock(&G.mu);
    restore_all_if_idle_locked();
    pthread_mutex_unlock(&G.mu);
    return r;
}

static _Atomic(void *) r_cudaDeviceSynchronize;
NODUS_API cudaError_t cudaDeviceSynchronize(void) {
    ensure_init();
    typedef cudaError_t (*fn_t)(void);
    fn_t fn = (fn_t)resolve_cached(&r_cudaDeviceSynchronize, "cudaDeviceSynchronize");
    if (!fn) return 999;
    atomic_fetch_add_explicit(&G.st_stream_sync_calls, 1, memory_order_relaxed);
    cudaError_t r = fn();
    pthread_mutex_lock(&G.mu);
    restore_all_if_idle_locked();
    pthread_mutex_unlock(&G.mu);
    return r;
}

static _Atomic(void *) r_cuStreamCreate;
NODUS_API CUresult cuStreamCreate(CUstream *phStream, unsigned int flags) {
    ensure_init();
    typedef CUresult (*fn_t)(CUstream *, unsigned int);
    fn_t fn = (fn_t)resolve_cached(&r_cuStreamCreate, "cuStreamCreate");
    if (!fn) return CUDA_ERROR_NOT_INITIALIZED;
    atomic_fetch_add_explicit(&G.st_stream_create_calls, 1, memory_order_relaxed);
    return fn(phStream, flags);
}

static _Atomic(void *) r_cudaDeviceGetAttribute;
NODUS_API cudaError_t cudaDeviceGetAttribute(int *value, int attr, int device) {
    ensure_init();
    typedef cudaError_t (*fn_t)(int *, int, int);
    fn_t fn = (fn_t)resolve_cached(&r_cudaDeviceGetAttribute, "cudaDeviceGetAttribute");
    if (!fn) return 999;
    cudaError_t r = fn(value, attr, device);
    if (r == 0 && attr == 16 /* cudaDevAttrMultiProcessorCount */ &&
        g_cfg.report_sms > 0 && value && *value > g_cfg.report_sms) {
        *value = g_cfg.report_sms;
    }
    return r;
}

/* ===========================================================================
 * dlsym() tail-jump door (ASan/TSan safe: RTLD_NEXT never enters ensure_init).
 * ========================================================================= */
#define INTERPOSED_SYMBOLS(X) \
    X(cuMemAlloc) X(cuMemAlloc_v2) X(cuMemFree) X(cuMemFree_v2) \
    X(cuMemAllocPitch) X(cuMemAllocPitch_v2) X(cuMemAllocManaged) \
    X(cuMemAllocAsync) X(cuMemAllocAsync_ptsz) X(cuMemFreeAsync) X(cuMemFreeAsync_ptsz) \
    X(cuMemAllocFromPoolAsync) X(cuMemAllocFromPoolAsync_ptsz) \
    X(cuMemCreate) X(cuMemRelease) \
    X(cuMemGetInfo) X(cuMemGetInfo_v2) X(cuDeviceTotalMem) X(cuDeviceTotalMem_v2) \
    X(cuLaunchKernel) X(cuGraphLaunch) X(cuStreamSynchronize) X(cuStreamCreate) \
    X(cudaMalloc) X(cudaFree) X(cudaMallocAsync) X(cudaFreeAsync) X(cudaMemGetInfo) \
    X(cudaLaunchKernel) X(cudaGraphLaunch) X(cudaStreamSynchronize) X(cudaDeviceSynchronize) \
    X(cudaDeviceGetAttribute) X(nvmlDeviceGetMemoryInfo) X(nvmlDeviceGetMemoryInfo_v2)

static bool is_our_hook(void *p) {
#define CHECK(name) if (p == (void *)name) return true;
    INTERPOSED_SYMBOLS(CHECK)
#undef CHECK
    return false;
}

static NODUS_NO_SANITIZE void *lookup_our_hook_by_name(const char *symbol) {
    if (!symbol) return NULL;
    /* Fast reject: every interposed symbol starts with "cu" or "nvml".
     * Never touch ensure_init() or sanitizer-instrumented state for libc/sanitizer lookups! */
    if (!((symbol[0] == 'c' && symbol[1] == 'u') ||
          (symbol[0] == 'n' && symbol[1] == 'v' && symbol[2] == 'm' && symbol[3] == 'l'))) {
        return NULL;
    }
#define MATCH(name) if (!strcmp(symbol, #name)) return (void *)name;
    INTERPOSED_SYMBOLS(MATCH)
#undef MATCH
    return NULL;
}

__attribute__((visibility("hidden"), used)) NODUS_NO_SANITIZE void *vgpu_dlsym_dispatch(void *handle, const char *symbol);
__attribute__((visibility("hidden"), used)) NODUS_NO_SANITIZE void *vgpu_dlsym_dispatch(void *handle, const char *symbol) {
    dlsym_t ds = (dlsym_t)nodus_bootstrap_real_dlsym();
    void *real = ds ? ds(handle, symbol) : NULL;
    if (!real || !symbol) return real;
    void *hook = lookup_our_hook_by_name(symbol);
    if (!hook || real == hook) return real;
    ensure_init();
    atomic_fetch_add_explicit(&G.st_dlsym_hits, 1, memory_order_relaxed);
    return hook;
}

#if defined(__x86_64__)
__asm__(".pushsection .text\n"
        ".globl dlsym\n"
        ".type dlsym, @function\n"
        "dlsym:\n"
        "  endbr64\n"
        "  cmpq $-1, %rdi\n"
        "  jne vgpu_dlsym_dispatch\n"
        "  movq nodus_real_dlsym_cache(%rip), %rax\n"
        "  testq %rax, %rax\n"
        "  jz .Lnodus_resolve_next\n"
        "  jmp *%rax\n"
        ".Lnodus_resolve_next:\n"
        "  pushq %rdi\n"
        "  pushq %rsi\n"
        "  subq $8, %rsp\n"
        "  call nodus_bootstrap_real_dlsym\n"
        "  addq $8, %rsp\n"
        "  popq %rsi\n"
        "  popq %rdi\n"
        "  testq %rax, %rax\n"
        "  jz .Lnodus_dlsym_null\n"
        "  jmp *%rax\n"
        ".Lnodus_dlsym_null:\n"
        "  ret\n"
        ".size dlsym, .-dlsym\n"
        ".popsection\n");
#elif defined(__aarch64__)
__asm__(".pushsection .text\n"
        ".globl dlsym\n"
        ".type dlsym, @function\n"
        "dlsym:\n"
        "  cmn x0, #1\n"
        "  b.ne vgpu_dlsym_dispatch\n"
        "  adrp x16, nodus_real_dlsym_cache\n"
        "  ldr x16, [x16, :lo12:nodus_real_dlsym_cache]\n"
        "  cbnz x16, .Lnodus_aarch64_tail\n"
        "  stp x0, x1, [sp, #-32]!\n"
        "  str x30, [sp, #16]\n"
        "  bl nodus_bootstrap_real_dlsym\n"
        "  mov x16, x0\n"
        "  ldr x30, [sp, #16]\n"
        "  ldp x0, x1, [sp], #32\n"
        "  cbz x16, .Lnodus_aarch64_null\n"
        ".Lnodus_aarch64_tail:\n"
        "  br x16\n"
        ".Lnodus_aarch64_null:\n"
        "  mov x0, #0\n"
        "  ret\n"
        ".size dlsym, .-dlsym\n"
        ".popsection\n");
#else
#if defined(__GLIBC__)
extern void *_dl_sym(void *handle, const char *name, void *who);
#endif
NODUS_API void *dlsym(void *handle, const char *symbol) {
    if (handle == RTLD_NEXT) {
#if defined(__GLIBC__)
        return _dl_sym(RTLD_NEXT, symbol, __builtin_return_address(0));
#else
        dlsym_t ds = (dlsym_t)nodus_bootstrap_real_dlsym();
        return ds ? ds(handle, symbol) : NULL;
#endif
    }
    return vgpu_dlsym_dispatch(handle, symbol);
}
#endif

/* ===========================================================================
 * cuGetProcAddress / cuGetProcAddress_v2 door (CUDA >= 11.3 modern lookup).
 * ========================================================================= */
static _Atomic(void *) r_getproc;
static _Atomic(void *) r_getproc2;

static void maybe_swap(const char *name, void **pfn) {
    if (!pfn || !*pfn || !name || is_our_hook(*pfn)) return;
#define SWAP(fn) if (!strcmp(name, #fn)) { \
        *pfn = (void *)fn; \
        atomic_fetch_add_explicit(&G.st_getproc_hits, 1, memory_order_relaxed); \
        return; \
    }
    INTERPOSED_SYMBOLS(SWAP)
#undef SWAP
}

NODUS_API CUresult cuGetProcAddress(const char *symbol, void **pfn, int cudaVersion, unsigned long long flags) {
    ensure_init();
    typedef CUresult (*fn_t)(const char *, void **, int, unsigned long long);
    fn_t fn = (fn_t)resolve_cached(&r_getproc, "cuGetProcAddress");
    CUresult r = fn ? fn(symbol, pfn, cudaVersion, flags) : 500;
    if (r == CUDA_SUCCESS) maybe_swap(symbol, pfn);
    return r;
}

NODUS_API CUresult cuGetProcAddress_v2(const char *symbol, void **pfn, int cudaVersion,
                                       unsigned long long flags, int *status) {
    ensure_init();
    typedef CUresult (*fn_t)(const char *, void **, int, unsigned long long, int *);
    fn_t fn = (fn_t)resolve_cached(&r_getproc2, "cuGetProcAddress_v2");
    CUresult r = fn ? fn(symbol, pfn, cudaVersion, flags, status) : 500;
    if (r == CUDA_SUCCESS) maybe_swap(symbol, pfn);
    return r;
}

/* ===========================================================================
 * Process lifecycle & public control/inspection API.
 * ========================================================================= */
static void after_fork_child(void) {
    /* Reset per-process tracking; shared container ledger slot is re-claimed lazily
     * by the child so parent allocations remain accounted in g_shr. */
    G.nslab = 0;
    atomic_store_explicit(&g_shr_me, -1, memory_order_release);
    atomic_store_explicit(&G.used_bytes, 0, memory_order_release);
    atomic_store_explicit(&G.spilled_bytes, 0, memory_order_release);
    atomic_store_explicit(&G.in_flight_launches, 0, memory_order_release);
}

NODUS_API nodus_status_t nodus_interpose_get_stats(nodus_interpose_stats_t *out_stats) {
    ensure_init();
    if (!out_stats) return NODUS_ERR_INVALID;
    nodus_interpose_stats_t s;
    memset(&s, 0, sizeof s);
    s.initialized = G.initialized;
    s.enabled = g_cfg.enabled;
    s.mode = G.mode;
    s.workload_class = g_cfg.workload_class;
    s.loom_enabled = g_cfg.loom_enabled && G.loom != NULL;
    s.yield_enabled = g_cfg.yield_enabled && G.yield != NULL;
    s.ext_plugins_loaded = atomic_load_explicit(&G.st_ext_plugins_loaded, memory_order_relaxed);
    uint64_t slots_mask = 0;
    for (int slot = 1; slot < (int)NODUS_EXT_SLOT_MAX; slot++) {
        if (nodus_ext_query_slot((nodus_ext_slot_kind_t)slot) != NULL) {
            slots_mask |= (1ULL << (uint32_t)(slot - 1));
        }
    }
    s.ext_active_slots_mask = slots_mask;
    s.mem_limit_bytes = g_cfg.mem_limit_bytes;
    s.loom_overcommit_bytes = g_cfg.loom_overcommit_bytes;
    s.active_mem_bytes = effective_used_bytes(-1);
    s.spilled_mem_bytes = atomic_load_explicit(&G.spilled_bytes, memory_order_acquire);
    s.peak_mem_bytes = atomic_load_explicit(&G.peak_bytes, memory_order_acquire);
    s.alloc_calls = atomic_load_explicit(&G.st_alloc_calls, memory_order_relaxed);
    s.free_calls = atomic_load_explicit(&G.st_free_calls, memory_order_relaxed);
    s.alloc_denied = atomic_load_explicit(&G.st_alloc_denied, memory_order_relaxed);
    s.loom_spills = atomic_load_explicit(&G.st_loom_spills, memory_order_relaxed);
    s.loom_restores = atomic_load_explicit(&G.st_loom_restores, memory_order_relaxed);
    s.loom_attested_scrubs = atomic_load_explicit(&G.st_loom_attested_scrubs, memory_order_relaxed);
    s.launch_calls = atomic_load_explicit(&G.st_launch_calls, memory_order_relaxed);
    s.graph_launch_calls = atomic_load_explicit(&G.st_graph_launch_calls, memory_order_relaxed);
    s.stream_create_calls = atomic_load_explicit(&G.st_stream_create_calls, memory_order_relaxed);
    s.stream_sync_calls = atomic_load_explicit(&G.st_stream_sync_calls, memory_order_relaxed);
    s.pulse_publishes = atomic_load_explicit(&G.st_pulse_publishes, memory_order_relaxed);
    s.yield_checks = atomic_load_explicit(&G.st_yield_checks, memory_order_relaxed);
    s.yield_prefill_waits = atomic_load_explicit(&G.st_yield_prefill_waits, memory_order_relaxed);
    s.dlsym_hits = atomic_load_explicit(&G.st_dlsym_hits, memory_order_relaxed);
    s.getproc_hits = atomic_load_explicit(&G.st_getproc_hits, memory_order_relaxed);
    *out_stats = s;
    return NODUS_OK;
}

NODUS_API const void *nodus_interpose_query_ext_slot(nodus_ext_slot_kind_t slot) {
    ensure_init();
    return nodus_ext_query_slot(slot);
}

NODUS_API void nodus_interpose_reset_for_test(void) {
    ensure_init();
    pthread_mutex_lock(&G.mu);
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].vmm_serviced && G.loom) {
            nodus_loom_free_slab(G.loom, G.slabs[i].loom_id);
        }
    }
    G.nslab = 0;
    atomic_store_explicit(&G.used_bytes, 0, memory_order_release);
    atomic_store_explicit(&G.spilled_bytes, 0, memory_order_release);
    atomic_store_explicit(&G.peak_bytes, 0, memory_order_release);
    atomic_store_explicit(&G.in_flight_launches, 0, memory_order_release);
    atomic_store_explicit(&G.st_alloc_calls, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_free_calls, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_alloc_denied, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_loom_spills, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_loom_restores, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_loom_attested_scrubs, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_launch_calls, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_graph_launch_calls, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_stream_create_calls, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_stream_sync_calls, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_pulse_publishes, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_yield_checks, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_yield_prefill_waits, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_dlsym_hits, 0, memory_order_relaxed);
    atomic_store_explicit(&G.st_getproc_hits, 0, memory_order_relaxed);
    pthread_mutex_unlock(&G.mu);
}

__attribute__((constructor)) static void nodus_interpose_ctor(void) {
    pthread_atfork(NULL, NULL, after_fork_child);
    ensure_init();
}

__attribute__((destructor)) static void nodus_interpose_dtor(void) {
    if (G.yield) nodus_yield_destroy(G.yield);
    if (G.loom) nodus_loom_destroy(G.loom);
    if (G.loom_ctx) nodus_ctx_destroy(G.loom_ctx);
    if (G.pulse) nodus_pulse_close(G.pulse, 0);
    if (g_shr) { munmap(g_shr, sizeof *g_shr); g_shr = NULL; }
    if (g_shr_fd >= 0) { close(g_shr_fd); g_shr_fd = -1; }
}
