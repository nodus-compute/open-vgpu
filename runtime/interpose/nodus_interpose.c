/* SPDX-License-Identifier: Apache-2.0
 *
 * libnodus_interpose.so — Zero-Code Drop-In LD_PRELOAD Adoption Layer.
 * See include/nodus_interpose.h for the full environment-variable contract.
 *
 * Interposes CUDA Driver (libcuda.so.1), CUDA Runtime (libcudart.so*), and
 * NVML (libnvidia-ml.so.1) through dlsym(RTLD_NEXT, ...) resolution (the
 * normal LD_PRELOAD mechanism), a dlsym() tail-jump door (for ctypes/cffi
 * binders that dlopen+dlsym libcuda.so.1 directly, e.g. pynvml/Triton), and
 * cuGetProcAddress/_v2 (the modern CUDA >= 11.3 driver entry-point lookup
 * PyTorch's lazy driver loader increasingly uses).
 *
 * ZERO CUDA headers. The few types/structs needed are declared locally,
 * exactly like shim/openvgpu.c and shim/vgpu_test.c in this repository.
 */
#define _GNU_SOURCE
#include "nodus_interpose.h"

/* Zero-CUDA-header NodusBind HAL plugin (hal/hal_cuda_zh.c), registered at init. */
extern nodus_status_t nodus_bind_register_cuda_zh(void);

#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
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

#define CUDA_SUCCESS 0
#define CUDA_ERROR_OUT_OF_MEMORY 2
#define CUDA_ERROR_NOT_INITIALIZED 3
#define CU_MEM_LOCATION_TYPE_DEVICE 1
#define CU_MEM_ALLOCATION_TYPE_PINNED 1
#define CU_MEM_ACCESS_FLAGS_PROT_READWRITE 3
#define MIB (1ULL << 20)

/* ===========================================================================
 * Config (parsed once at load from environment).
 * ========================================================================= */
typedef struct {
    bool enabled;
    nodus_interpose_mode_t requested_mode;
    bool fallback_cpu;
    uint64_t mem_limit_bytes;
    bool loom_enabled;
    uint64_t loom_overcommit_bytes;
    uint32_t loom_chunk_mb;
    uint64_t loom_min_alloc_bytes;
    bool loom_auto_restore;
    nodus_yield_class_t workload_class;
    char pulse_shm[96];
    uint32_t pulse_ttft_slo_us, pulse_tpot_slo_us;
    bool yield_enabled;
    uint32_t yield_interval;
    bool high_prio;
    bool graph_hi;
    int report_sms;
    char ext_plugins[1024];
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
    else g_cfg.requested_mode = -1; /* auto-detect */

    g_cfg.fallback_cpu = (e = getenv("NODUS_INTERPOSE_FALLBACK")) && !strcmp(e, "cpu");

    e = getenv("NODUS_MEM_LIMIT_MB");
    if (!e) e = getenv("VGPU_MEM_LIMIT_MB");
    g_cfg.mem_limit_bytes = e ? parse_size_mb(e, 0) : 0;

    g_cfg.loom_enabled = env_true("NODUS_LOOM_ENABLE", true);
    g_cfg.loom_overcommit_bytes = parse_size_mb(getenv("NODUS_LOOM_OVERCOMMIT_MB"), 2048);
    g_cfg.loom_chunk_mb = (e = getenv("NODUS_LOOM_CHUNK_MB")) ? (uint32_t)strtoul(e, NULL, 10) : 4U;
    g_cfg.loom_min_alloc_bytes = parse_size_mb(getenv("NODUS_LOOM_MIN_ALLOC_MB"), 64);
    g_cfg.loom_auto_restore = env_true("NODUS_LOOM_AUTO_RESTORE", true);

    e = getenv("NODUS_WORKLOAD_CLASS");
    g_cfg.workload_class = (e && !strcmp(e, "best_effort")) ? NODUS_YIELD_CLASS_BEST_EFFORT
                                                             : NODUS_YIELD_CLASS_SERVING;

    e = getenv("NODUS_PULSE_SHM");
    if (e) snprintf(g_cfg.pulse_shm, sizeof g_cfg.pulse_shm, "%s", e);
    g_cfg.pulse_ttft_slo_us = (e = getenv("NODUS_PULSE_TTFT_SLO_US")) ? (uint32_t)strtoul(e, NULL, 10) : 50000U;
    g_cfg.pulse_tpot_slo_us = (e = getenv("NODUS_PULSE_TPOT_SLO_US")) ? (uint32_t)strtoul(e, NULL, 10) : 15000U;

    g_cfg.yield_enabled = env_true("NODUS_YIELD_ENABLE", true);
    g_cfg.yield_interval = (e = getenv("NODUS_YIELD_INTERVAL")) ? (uint32_t)strtoul(e, NULL, 10) : 1U;
    g_cfg.high_prio = env_true("NODUS_PRIMARY_HIGH_PRIO", false);
    g_cfg.graph_hi = env_true("NODUS_PRIMARY_GRAPH_HI", true);
    g_cfg.report_sms = (e = getenv("NODUS_REPORT_SMS")) ? atoi(e) : 0;

    e = getenv("NODUS_EXT_PLUGINS");
    if (e) snprintf(g_cfg.ext_plugins, sizeof g_cfg.ext_plugins, "%s", e);

    g_cfg.log_level = (e = getenv("NODUS_LOG")) ? atoi(e) : 0;
}

/* ===========================================================================
 * Runtime state.
 * ========================================================================= */
#define MAXSLAB 4096

typedef enum { SLAB_RESIDENT = 0, SLAB_SPILLED = 1 } slab_state_t;

typedef struct {
    CUdeviceptr va;              /* stable device VA across spill/restore (== app's pointer) */
    size_t size;
    nodus_loom_slab_id_t loom_id; /* valid only when vmm_serviced */
    slab_state_t state;
    uint64_t last_touch_ns;
    bool vmm_serviced;           /* true: NodusLoom owns this slab's VA/physical backing */
} slab_t;

typedef struct {
    void *(*dlsym_real)(void *, const char *);
    void *cuda_handle, *cudart_handle, *nvml_handle;
    nodus_interpose_mode_t mode;
    bool initialized;

    nodus_ctx_t loom_ctx;
    nodus_loom_t loom;
    void *loom_arena_ptr; /* interposer-owned pinned host arena */
    size_t loom_arena_bytes, loom_arena_bump;

    nodus_pulse_t pulse;
    nodus_yield_t yield;

    pthread_mutex_t mu;
    slab_t slabs[MAXSLAB];
    int nslab;
    _Atomic uint64_t used_bytes, peak_bytes, spilled_bytes;

    _Atomic uint32_t launches_since_check;
    _Atomic uint32_t in_flight_launches; /* crude prefill/decode burst heuristic */

    nodus_interpose_stats_t stats;
} nodus_runtime_t;

static nodus_runtime_t G;
static pthread_once_t g_once = PTHREAD_ONCE_INIT;

static uint64_t mono_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000ULL + (uint64_t)t.tv_nsec;
}

/* ===========================================================================
 * Real-symbol resolution (3 doors, matching shim/openvgpu.c conventions).
 * ========================================================================= */
typedef void *(*dlsym_t)(void *, const char *);

/* Named (not function-local) so the dlsym() assembly trampoline below can
 * reference it directly by symbol, exactly like shim/openvgpu.c's
 * `vgpu_real_dlsym` global. __attribute__((used)) keeps it from being
 * optimized away since only the inline assembly references it by name. */
__attribute__((used)) static _Atomic(void *) nodus_real_dlsym_cache;

static dlsym_t real_dlsym(void) {
    void *p = atomic_load_explicit(&nodus_real_dlsym_cache, memory_order_acquire);
    if (!p) {
        p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.34");
        if (!p) p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.2.5");
        if (!p) p = dlsym(RTLD_NEXT, "dlsym");
        atomic_store_explicit(&nodus_real_dlsym_cache, p, memory_order_release);
    }
    return (dlsym_t)p;
}

static void *next_sym(const char *name) {
    /* MUST use real_dlsym(), never the bare dlsym() identifier: this file
     * globally overrides the process's own `dlsym` symbol (the tail-jump
     * door below), so a same-binary symbolic call to "dlsym" would resolve
     * right back to our own override and infinitely self-recurse the first
     * time any hook tries to resolve its real underlying implementation. */
    dlsym_t ds = real_dlsym();
    void *p = ds ? ds(RTLD_NEXT, name) : NULL;
    if (!p) vlog(2, "symbol not found via RTLD_NEXT: %s", name);
    return p;
}

#define NEXT(var, name) do { if (!(var)) (var) = next_sym(name); } while (0)

/* Exposed to hal/hal_cuda_zh.c (compiled into this same .so): that file must
 * NEVER call the bare dlsym() identifier, because this translation unit
 * globally overrides the process's own `dlsym` symbol (the tail-jump door
 * below); a same-binary call to the bare name would recurse into our own
 * dispatcher mid-initialization and deadlock inside pthread_once(). This
 * wrapper always reaches the true libc dlsym via real_dlsym(). */
void *nodus_interpose_raw_dlsym(void *handle, const char *symbol) {
    dlsym_t ds = real_dlsym();
    return ds ? ds(handle, symbol) : NULL;
}

/* ===========================================================================
 * NodusBind / NodusLoom / NodusPulse / NodusYield initialization.
 * ========================================================================= */
static void init_subsystems(void) {
    pthread_mutex_init(&G.mu, NULL);

    const char *bus_name = g_cfg.pulse_shm[0] ? g_cfg.pulse_shm : NULL;
    if (nodus_pulse_open(bus_name, 1, &G.pulse) == NODUS_OK) {
        nodus_pulse_set_slo(G.pulse, g_cfg.pulse_ttft_slo_us, g_cfg.pulse_tpot_slo_us);
    } else {
        vlog(1, "NodusPulse open failed; colocation telemetry disabled");
    }

    if (G.mode == NODUS_INTERPOSE_MODE_CUDA) nodus_bind_register_cuda_zh();
    const char *hal_name = (G.mode == NODUS_INTERPOSE_MODE_CUDA) ? "cuda" : "cpu";
    nodus_status_t rc = nodus_ctx_create_by_name(hal_name, 0, &G.loom_ctx);
    if (rc != NODUS_OK && G.mode == NODUS_INTERPOSE_MODE_CUDA) {
        vlog(1, "NodusBind CUDA HAL context unavailable (rc=%d); falling back to CPU HAL for NodusLoom/NodusYield", rc);
        rc = nodus_ctx_create_by_name("cpu", 0, &G.loom_ctx);
    }

    if (rc == NODUS_OK && g_cfg.yield_enabled) {
        if (nodus_yield_create(G.loom_ctx, G.pulse, NULL, &G.yield) != NODUS_OK) {
            vlog(1, "NodusYield create failed");
        }
    }

    if (rc == NODUS_OK && g_cfg.loom_enabled && G.mode == NODUS_INTERPOSE_MODE_CUDA) {
            if (nodus_loom_create(G.loom_ctx, g_cfg.loom_overcommit_bytes,
                              g_cfg.loom_chunk_mb << 20, 2, &G.loom) != NODUS_OK) {
            vlog(1, "NodusLoom create failed; overcommit spill/restore disabled");
            G.loom = NULL;
        }
    }

    if (g_cfg.ext_plugins[0]) {
        char buf[1024];
        snprintf(buf, sizeof buf, "%s", g_cfg.ext_plugins);
        char *save = NULL;
        for (char *tok = strtok_r(buf, ":", &save); tok; tok = strtok_r(NULL, ":", &save)) {
            nodus_ext_handle_t h = NULL;
            nodus_status_t erc = nodus_ext_load(tok, &h);
            if (erc == NODUS_OK) {
                G.stats.ext_plugins_loaded++;
                vlog(1, "nodus_ext_v1 plugin loaded: %s", tok);
            } else {
                vlog(1, "nodus_ext_v1 plugin load failed (rc=%d): %s", erc, tok);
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
    void *h = dlopen("libcuda.so.1", RTLD_NOW | RTLD_NOLOAD);
    if (!h) h = dlopen("libcuda.so.1", RTLD_NOW);
    if (h) {
        G.cuda_handle = h;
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
 * Slab accounting (device-pointer keyed, O(1) amortized via linear scan —
 * MAXSLAB bounded, matching the tested footprint of shim/openvgpu.c's model).
 * ========================================================================= */
static slab_t *slab_find(CUdeviceptr va) {
    for (int i = 0; i < G.nslab; i++) if (G.slabs[i].va == va) return &G.slabs[i];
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

static bool budget_allows(uint64_t extra) {
    if (!g_cfg.mem_limit_bytes) return true;
    return atomic_load(&G.used_bytes) + extra <= g_cfg.mem_limit_bytes;
}

static void bump_peak(void) {
    uint64_t u = atomic_load(&G.used_bytes), p = atomic_load(&G.peak_bytes);
    while (u > p && !atomic_compare_exchange_weak(&G.peak_bytes, &p, u)) {}
}

/* Spill the single coldest resident VMM-serviced slab to the NodusLoom arena.
 * Returns true and sets *out_bytes on success. */
static bool spill_one_locked(uint64_t *out_bytes) {
    if (!G.loom) return false;
    slab_t *coldest = NULL;
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].state != SLAB_RESIDENT || !G.slabs[i].vmm_serviced) continue;
        if (!coldest || G.slabs[i].last_touch_ns < coldest->last_touch_ns) coldest = &G.slabs[i];
    }
    if (!coldest) return false;

    nodus_loom_metrics_t m;
    if (nodus_loom_spill_slab(G.loom, coldest->loom_id, &m) != NODUS_OK) return false;

    coldest->state = SLAB_SPILLED;
    atomic_fetch_sub(&G.used_bytes, coldest->size);
    atomic_fetch_add(&G.spilled_bytes, coldest->size);
    G.stats.loom_spills++;
    if (m.scrub_receipt.sig_scheme != NODUS_SCRUB_SIG_NONE) G.stats.loom_attested_scrubs++;
    if (out_bytes) *out_bytes = coldest->size;
    vlog(1, "NodusLoom spill: va=0x%llx size=%zu same_va=%u scrub_verified=%u (%.2f ms)",
         (unsigned long long)coldest->va, coldest->size, m.same_va_preserved,
         m.scrub_receipt.verified_zero, m.spill_total_ms);
    return true;
}

static bool restore_one_locked(slab_t *s) {
    if (!G.loom || s->state != SLAB_SPILLED) return false;
    nodus_loom_metrics_t m;
    if (nodus_loom_restore_slab(G.loom, s->loom_id, &m) != NODUS_OK) return false;
    s->state = SLAB_RESIDENT;
    atomic_fetch_add(&G.used_bytes, s->size);
    atomic_fetch_sub(&G.spilled_bytes, s->size);
    G.stats.loom_restores++;
    vlog(1, "NodusLoom restore: va=0x%llx size=%zu bit_exact=%u (%.2f ms)",
         (unsigned long long)s->va, s->size, m.crc_bit_exact, m.restore_total_ms);
    return true;
}

nodus_status_t nodus_interpose_ensure_resident(uint64_t device_va) {
    ensure_init();
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find((CUdeviceptr)device_va);
    bool ok = s && (s->state == SLAB_RESIDENT || restore_one_locked(s));
    pthread_mutex_unlock(&G.mu);
    return ok ? NODUS_OK : NODUS_ERR_NOT_FOUND;
}

nodus_status_t nodus_interpose_spill_coldest(uint64_t *out_reclaimed_bytes) {
    ensure_init();
    pthread_mutex_lock(&G.mu);
    bool ok = spill_one_locked(out_reclaimed_bytes);
    pthread_mutex_unlock(&G.mu);
    return ok ? NODUS_OK : NODUS_ERR_NOT_FOUND;
}

static void restore_all_if_idle_locked(void) {
    if (!G.loom || !g_cfg.loom_auto_restore || atomic_load(&G.spilled_bytes) == 0) return;
    if (G.pulse) {
        nodus_pulse_snapshot_t snap;
        if (nodus_pulse_read(G.pulse, &snap) == NODUS_OK && snap.phase != NODUS_PULSE_IDLE) return;
    }
    for (int i = 0; i < G.nslab; i++) {
        if (G.slabs[i].state == SLAB_SPILLED) restore_one_locked(&G.slabs[i]);
    }
}

/* ===========================================================================
 * Memory interception: cuMemAlloc_v2 / cuMemFree_v2 (Driver API) and
 * cudaMalloc / cudaFree (Runtime API). VMM-serviced above the configured
 * threshold so NodusLoom can spill/restore at a stable VA; small allocations
 * pass straight through to the real allocator (accounted, never VMM-wrapped,
 * matching shim/openvgpu.c's proven low-overhead hot path).
 * ========================================================================= */
static CUresult (*real_cuMemAlloc)(CUdeviceptr *, size_t);
static CUresult (*real_cuMemFree)(CUdeviceptr);
static CUresult (*real_cuMemGetInfo)(size_t *, size_t *);
static CUresult (*real_cuDeviceTotalMem)(size_t *, CUdevice);

/* Service the allocation entirely through NodusLoom's own alloc_slab, which
 * (via hal/hal_cuda_zh.c) performs the real cuMemAddressReserve + cuMemCreate
 * + cuMemMap + cuMemSetAccess sequence. The returned VA IS the app's pointer:
 * NodusLoom's spill_slab/restore_slab later preserve that exact VA across a
 * physical unmap/remap cycle (the "same-VA VMM overcommit" guarantee). */
static CUresult vmm_alloc(size_t n, CUdeviceptr *out_va) {
    nodus_loom_slab_id_t id = 0;
    uint64_t va = 0;
    if (nodus_loom_alloc_slab(G.loom, n, &id, &va) != NODUS_OK) return CUDA_ERROR_OUT_OF_MEMORY;

    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_alloc_entry();
    if (s) {
        *s = (slab_t){.va = (CUdeviceptr)va, .size = n, .loom_id = id, .state = SLAB_RESIDENT,
                      .last_touch_ns = mono_ns(), .vmm_serviced = true};
    } else {
        pthread_mutex_unlock(&G.mu);
        nodus_loom_free_slab(G.loom, id);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    pthread_mutex_unlock(&G.mu);

    *out_va = (CUdeviceptr)va;
    return CUDA_SUCCESS;
}

static CUresult vmm_free(CUdeviceptr va) {
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find(va);
    slab_t copy = {0};
    bool found = false;
    if (s) { copy = *s; found = true; slab_remove(s); }
    pthread_mutex_unlock(&G.mu);
    if (!found) return CUDA_ERROR_NOT_INITIALIZED;

    if (copy.state == SLAB_RESIDENT) {
        atomic_fetch_sub(&G.used_bytes, copy.size);
    } else {
        atomic_fetch_sub(&G.spilled_bytes, copy.size);
    }
    /* free_slab is safe to call directly on a spilled slab too: NodusLoom's
     * own slab map tracks mapped/spilled state and releases whichever
     * resources (VA reservation, and physical backing if still resident). */
    nodus_loom_free_slab(G.loom, copy.loom_id);
    return CUDA_SUCCESS;
}

static bool should_vmm_service(size_t n) {
    return G.mode == NODUS_INTERPOSE_MODE_CUDA && g_cfg.loom_enabled && G.loom &&
           n >= g_cfg.loom_min_alloc_bytes;
}

/* Accounted, non-VMM allocation path (small/medium allocations, hot path). */
static CUresult accounted_alloc(size_t n, CUresult (*alloc_fn)(CUdeviceptr *, size_t), CUdeviceptr *out) {
    G.stats.alloc_calls++;
    if (!budget_allows(n)) {
        pthread_mutex_lock(&G.mu);
        uint64_t reclaimed = 0;
        while (!budget_allows(n) && spill_one_locked(&reclaimed)) {}
        pthread_mutex_unlock(&G.mu);
        if (!budget_allows(n)) {
            G.stats.alloc_denied++;
            vlog(1, "allocation of %zu bytes refused: %llu/%llu MiB used (no more spillable slabs)",
                 n, (unsigned long long)(atomic_load(&G.used_bytes) >> 20),
                 (unsigned long long)(g_cfg.mem_limit_bytes >> 20));
            return CUDA_ERROR_OUT_OF_MEMORY;
        }
    }
    CUresult r = alloc_fn(out, n);
    if (r != CUDA_SUCCESS) return r;
    atomic_fetch_add(&G.used_bytes, n);
    bump_peak();
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_alloc_entry();
    if (s) *s = (slab_t){.va = *out, .size = n, .state = SLAB_RESIDENT, .last_touch_ns = mono_ns(), .vmm_serviced = false};
    pthread_mutex_unlock(&G.mu);
    return CUDA_SUCCESS;
}

CUresult cuMemAlloc_v2(CUdeviceptr *dptr, size_t bytesize) {
    ensure_init();
    NEXT(real_cuMemAlloc, "cuMemAlloc");
    if (!real_cuMemAlloc) return CUDA_ERROR_NOT_INITIALIZED;
    if (should_vmm_service(bytesize)) {
        CUresult r = vmm_alloc(bytesize, dptr);
        if (r == CUDA_SUCCESS) { atomic_fetch_add(&G.used_bytes, bytesize); bump_peak(); G.stats.alloc_calls++; return r; }
        /* Fall through to a normal allocation if VMM path is unavailable. */
    }
    return accounted_alloc(bytesize, real_cuMemAlloc, dptr);
}
CUresult cuMemAlloc(CUdeviceptr *dptr, size_t bytesize) { return cuMemAlloc_v2(dptr, bytesize); }

CUresult cuMemFree_v2(CUdeviceptr dptr) {
    ensure_init();
    G.stats.free_calls++;
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_find(dptr);
    bool vmm = s && s->vmm_serviced;
    pthread_mutex_unlock(&G.mu);
    if (vmm) return vmm_free(dptr);

    NEXT(real_cuMemFree, "cuMemFree");
    if (!real_cuMemFree) return CUDA_ERROR_NOT_INITIALIZED;
    pthread_mutex_lock(&G.mu);
    slab_t copy = {0};
    bool found = false;
    slab_t *s2 = slab_find(dptr);
    if (s2) { copy = *s2; found = true; slab_remove(s2); }
    pthread_mutex_unlock(&G.mu);
    CUresult r = real_cuMemFree(dptr);
    if (r == CUDA_SUCCESS && found) atomic_fetch_sub(&G.used_bytes, copy.size);
    return r;
}
CUresult cuMemFree(CUdeviceptr dptr) { return cuMemFree_v2(dptr); }

CUresult cuMemGetInfo_v2(size_t *free_bytes, size_t *total_bytes) {
    ensure_init();
    NEXT(real_cuMemGetInfo, "cuMemGetInfo");
    if (!real_cuMemGetInfo) return CUDA_ERROR_NOT_INITIALIZED;
    CUresult r = real_cuMemGetInfo(free_bytes, total_bytes);
    if (r == CUDA_SUCCESS && free_bytes && total_bytes && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < *total_bytes ? g_cfg.mem_limit_bytes : *total_bytes;
        uint64_t u = atomic_load(&G.used_bytes);
        uint64_t f = u < t ? t - u : 0;
        if (f > *free_bytes) f = *free_bytes;
        *total_bytes = (size_t)t;
        *free_bytes = (size_t)f;
    }
    return r;
}
CUresult cuMemGetInfo(size_t *free_bytes, size_t *total_bytes) { return cuMemGetInfo_v2(free_bytes, total_bytes); }

CUresult cuDeviceTotalMem_v2(size_t *bytes, CUdevice dev) {
    ensure_init();
    NEXT(real_cuDeviceTotalMem, "cuDeviceTotalMem");
    if (!real_cuDeviceTotalMem) return CUDA_ERROR_NOT_INITIALIZED;
    CUresult r = real_cuDeviceTotalMem(bytes, dev);
    if (r == CUDA_SUCCESS && bytes && g_cfg.mem_limit_bytes && g_cfg.mem_limit_bytes < *bytes) {
        *bytes = (size_t)g_cfg.mem_limit_bytes;
    }
    return r;
}
CUresult cuDeviceTotalMem(size_t *bytes, CUdevice dev) { return cuDeviceTotalMem_v2(bytes, dev); }

/* --------------------------------------------------------------------------
 * CUDA Runtime API: cudaMalloc/cudaFree/cudaMemGetInfo. The CUDA runtime
 * delegates these onto the driver API internally, but PyTorch's own caching
 * allocator calls cudaMalloc directly, so this door is required for genuine
 * zero-code PyTorch/vLLM/SGLang transparency (not just ctypes-level users).
 * ------------------------------------------------------------------------ */
static cudaError_t (*real_cudaMemGetInfo)(size_t *, size_t *);
static cudaError_t (*real_cudaMallocAsync)(void **, size_t, cudaStream_t);
static cudaError_t (*real_cudaFreeAsync)(void *, cudaStream_t);

cudaError_t cudaMalloc(void **devPtr, size_t size) {
    /* Serviced entirely through the Driver API accounting + NodusLoom path
     * (cuMemAlloc_v2): no real cudaMalloc symbol is required to exist, so
     * this works correctly even in a process that only loads libcuda.so.1
     * without a separate libcudart.so (e.g. ctypes-only CUDA bindings). */
    ensure_init();
    CUdeviceptr va = 0;
    CUresult r = cuMemAlloc_v2(&va, size);
    if (r == CUDA_SUCCESS) { *devPtr = (void *)(uintptr_t)va; return 0; }
    return 2 /* cudaErrorMemoryAllocation */;
}

cudaError_t cudaFree(void *devPtr) {
    ensure_init();
    CUresult r = cuMemFree_v2((CUdeviceptr)(uintptr_t)devPtr);
    return r == CUDA_SUCCESS ? 0 : 999;
}

cudaError_t cudaMallocAsync(void **devPtr, size_t size, cudaStream_t stream) {
    ensure_init();
    NEXT(real_cudaMallocAsync, "cudaMallocAsync");
    if (!real_cudaMallocAsync) return cudaMalloc(devPtr, size);
    G.stats.alloc_calls++;
    if (!budget_allows(size)) {
        pthread_mutex_lock(&G.mu);
        uint64_t reclaimed = 0;
        while (!budget_allows(size) && spill_one_locked(&reclaimed)) {}
        pthread_mutex_unlock(&G.mu);
        if (!budget_allows(size)) { G.stats.alloc_denied++; return 2; }
    }
    cudaError_t r = real_cudaMallocAsync(devPtr, size, stream);
    if (r != 0) return r;
    atomic_fetch_add(&G.used_bytes, size);
    bump_peak();
    pthread_mutex_lock(&G.mu);
    slab_t *s = slab_alloc_entry();
    if (s) *s = (slab_t){.va = (CUdeviceptr)(uintptr_t)*devPtr, .size = size, .state = SLAB_RESIDENT,
                         .last_touch_ns = mono_ns(), .vmm_serviced = false};
    pthread_mutex_unlock(&G.mu);
    return 0;
}

cudaError_t cudaFreeAsync(void *devPtr, cudaStream_t stream) {
    ensure_init();
    NEXT(real_cudaFreeAsync, "cudaFreeAsync");
    if (!real_cudaFreeAsync) return cudaFree(devPtr);
    G.stats.free_calls++;
    pthread_mutex_lock(&G.mu);
    slab_t copy = {0};
    bool found = false;
    slab_t *s = slab_find((CUdeviceptr)(uintptr_t)devPtr);
    if (s) { copy = *s; found = true; slab_remove(s); }
    pthread_mutex_unlock(&G.mu);
    cudaError_t r = real_cudaFreeAsync(devPtr, stream);
    if (r == 0 && found) atomic_fetch_sub(&G.used_bytes, copy.size);
    return r;
}

cudaError_t cudaMemGetInfo(size_t *free_bytes, size_t *total_bytes) {
    ensure_init();
    NEXT(real_cudaMemGetInfo, "cudaMemGetInfo");
    if (!real_cudaMemGetInfo) return 999;
    cudaError_t r = real_cudaMemGetInfo(free_bytes, total_bytes);
    if (r == 0 && free_bytes && total_bytes && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < *total_bytes ? g_cfg.mem_limit_bytes : *total_bytes;
        uint64_t u = atomic_load(&G.used_bytes);
        uint64_t f = u < t ? t - u : 0;
        if (f > *free_bytes) f = *free_bytes;
        *total_bytes = t;
        *free_bytes = f;
    }
    return r;
}

/* --------------------------------------------------------------------------
 * NVML memory virtualization (pynvml / DCGM-style monitoring tools).
 * ------------------------------------------------------------------------ */
static nvmlReturn_t (*real_nvmlDeviceGetMemoryInfo)(nvmlDevice_t, nvmlMemory_t *);

nvmlReturn_t nvmlDeviceGetMemoryInfo(nvmlDevice_t device, nvmlMemory_t *memory) {
    ensure_init();
    NEXT(real_nvmlDeviceGetMemoryInfo, "nvmlDeviceGetMemoryInfo");
    if (!real_nvmlDeviceGetMemoryInfo) return 12 /* NVML_ERROR_FUNCTION_NOT_FOUND */;
    nvmlReturn_t r = real_nvmlDeviceGetMemoryInfo(device, memory);
    if (r == 0 && memory && g_cfg.mem_limit_bytes) {
        uint64_t t = g_cfg.mem_limit_bytes < memory->total ? g_cfg.mem_limit_bytes : memory->total;
        uint64_t u = atomic_load(&G.used_bytes);
        uint64_t f = u < t ? t - u : 0;
        memory->total = t;
        memory->free = f;
        memory->used = t - f;
    }
    return r;
}

/* ===========================================================================
 * Kernel launch / stream submission interception: wires NodusPulse telemetry
 * and NodusYield 2-class colocation pacing into unmodified launch call sites.
 * ========================================================================= */
static void on_launch_begin(void) {
    G.stats.launch_calls++;
    uint32_t inflight = atomic_fetch_add(&G.in_flight_launches, 1) + 1;
    if (G.pulse) {
        /* Heuristic: a burst of overlapping launches with no sync in between
         * looks like compute-bound prefill; a steady low in-flight count
         * with frequent syncs looks like decode. Either process sharing this
         * bus publishes its own observed signal; NodusYield reads the bus. */
        uint32_t prefill = inflight > 2 ? 1 : 0;
        uint32_t decode = inflight > 0 ? 1 : 0;
        nodus_pulse_delta(G.pulse, prefill ? 1 : 0, decode, 0, 0);
        G.stats.pulse_publishes++;
    }
    if (G.yield && g_cfg.yield_enabled &&
        (atomic_fetch_add(&G.launches_since_check, 1) % (g_cfg.yield_interval ? g_cfg.yield_interval : 1)) == 0) {
        nodus_yield_decision_t dec;
        if (nodus_yield_begin_quantum_for_class(G.yield, g_cfg.workload_class,
                                                NODUS_YIELD_QUANTUM_COMPUTE, &dec) == NODUS_OK) {
            G.stats.yield_checks++;
            if (dec.yielded_for_prefill) G.stats.yield_prefill_waits++;
            nodus_yield_end_quantum(G.yield, dec.selected_role);
        }
    }
}

static void on_launch_end(void) {
    uint32_t inflight = atomic_load(&G.in_flight_launches);
    if (inflight > 0) atomic_fetch_sub(&G.in_flight_launches, 1);
}

/* CUfunction is intentionally opaque: we never touch its fields, only
 * forward the exact pointer-sized argument list, so no CUDA headers are
 * required even for the 10-argument cuLaunchKernel ABI. */
typedef struct CUfunc_st *CUfunction;
typedef CUresult (*launch_fn_t)(CUfunction, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned,
                                unsigned, CUstream, void **, void **);
static launch_fn_t real_cuLaunchKernel_fn;

CUresult cuLaunchKernel(CUfunction f, unsigned gx, unsigned gy, unsigned gz, unsigned bx, unsigned by,
                        unsigned bz, unsigned shmem, CUstream stream, void **kernelParams, void **extra) {
    ensure_init();
    NEXT(real_cuLaunchKernel_fn, "cuLaunchKernel");
    if (!real_cuLaunchKernel_fn) return CUDA_ERROR_NOT_INITIALIZED;
    on_launch_begin();
    CUresult r = real_cuLaunchKernel_fn(f, gx, gy, gz, bx, by, bz, shmem, stream, kernelParams, extra);
    on_launch_end();
    return r;
}

/* dim3 is 3 x unsigned int; declare the equivalent layout without CUDA headers. */
typedef struct { unsigned int x, y, z; } dim3_placeholder_t;
static cudaError_t (*real_cudaLaunchKernel)(const void *, dim3_placeholder_t, dim3_placeholder_t, void **, size_t, cudaStream_t);

cudaError_t cudaLaunchKernel(const void *func, dim3_placeholder_t gridDim, dim3_placeholder_t blockDim,
                             void **args, size_t sharedMem, cudaStream_t stream) {
    ensure_init();
    NEXT(real_cudaLaunchKernel, "cudaLaunchKernel");
    if (!real_cudaLaunchKernel) return 999;
    on_launch_begin();
    cudaError_t r = real_cudaLaunchKernel(func, gridDim, blockDim, args, sharedMem, stream);
    on_launch_end();
    return r;
}

static CUresult (*real_cuGraphLaunch)(CUgraphExec, CUstream);
CUresult cuGraphLaunch(CUgraphExec exec, CUstream stream) {
    ensure_init();
    NEXT(real_cuGraphLaunch, "cuGraphLaunch");
    if (!real_cuGraphLaunch) return CUDA_ERROR_NOT_INITIALIZED;
    G.stats.graph_launch_calls++;
    on_launch_begin();
    CUresult r = real_cuGraphLaunch(exec, stream);
    on_launch_end();
    return r;
}

static cudaError_t (*real_cudaGraphLaunch)(cudaGraphExec_t, cudaStream_t);
cudaError_t cudaGraphLaunch(cudaGraphExec_t exec, cudaStream_t stream) {
    ensure_init();
    NEXT(real_cudaGraphLaunch, "cudaGraphLaunch");
    if (!real_cudaGraphLaunch) return 999;
    G.stats.graph_launch_calls++;
    on_launch_begin();
    cudaError_t r = real_cudaGraphLaunch(exec, stream);
    on_launch_end();
    return r;
}

static CUresult (*real_cuStreamSynchronize)(CUstream);
CUresult cuStreamSynchronize(CUstream stream) {
    ensure_init();
    NEXT(real_cuStreamSynchronize, "cuStreamSynchronize");
    if (!real_cuStreamSynchronize) return CUDA_ERROR_NOT_INITIALIZED;
    G.stats.stream_sync_calls++;
    CUresult r = real_cuStreamSynchronize(stream);
    pthread_mutex_lock(&G.mu);
    restore_all_if_idle_locked();
    pthread_mutex_unlock(&G.mu);
    return r;
}

static cudaError_t (*real_cudaStreamSynchronize)(cudaStream_t);
cudaError_t cudaStreamSynchronize(cudaStream_t stream) {
    ensure_init();
    NEXT(real_cudaStreamSynchronize, "cudaStreamSynchronize");
    if (!real_cudaStreamSynchronize) return 999;
    G.stats.stream_sync_calls++;
    cudaError_t r = real_cudaStreamSynchronize(stream);
    pthread_mutex_lock(&G.mu);
    restore_all_if_idle_locked();
    pthread_mutex_unlock(&G.mu);
    return r;
}

static cudaError_t (*real_cudaDeviceSynchronize)(void);
cudaError_t cudaDeviceSynchronize(void) {
    ensure_init();
    NEXT(real_cudaDeviceSynchronize, "cudaDeviceSynchronize");
    if (!real_cudaDeviceSynchronize) return 999;
    G.stats.stream_sync_calls++;
    cudaError_t r = real_cudaDeviceSynchronize();
    pthread_mutex_lock(&G.mu);
    restore_all_if_idle_locked();
    pthread_mutex_unlock(&G.mu);
    return r;
}

static CUresult (*real_cuStreamCreate)(CUstream *, unsigned int);
CUresult cuStreamCreate(CUstream *phStream, unsigned int flags) {
    ensure_init();
    NEXT(real_cuStreamCreate, "cuStreamCreate");
    if (!real_cuStreamCreate) return CUDA_ERROR_NOT_INITIALIZED;
    G.stats.stream_create_calls++;
    return real_cuStreamCreate(phStream, flags);
}

/* --------------------------------------------------------------------------
 * Virtualized SM-count reporting for a co-located secondary/background job
 * (identical technique to backends/cuda_prio_interposer.c in this
 * repository's verified research PRs; reused here with zero CUDA headers).
 * ------------------------------------------------------------------------ */
static cudaError_t (*real_cudaDeviceGetAttribute)(int *, int, int);

cudaError_t cudaDeviceGetAttribute(int *value, int attr, int device) {
    ensure_init();
    NEXT(real_cudaDeviceGetAttribute, "cudaDeviceGetAttribute");
    if (!real_cudaDeviceGetAttribute) return 999;
    cudaError_t r = real_cudaDeviceGetAttribute(value, attr, device);
    if (r == 0 && attr == 16 /* cudaDevAttrMultiProcessorCount */ && g_cfg.report_sms > 0 && value && *value > g_cfg.report_sms) {
        *value = g_cfg.report_sms;
    }
    return r;
}

/* ===========================================================================
 * dlsym() tail-jump door: Python ctypes/cffi binders (pynvml, Triton, custom
 * CUDA bindings) typically dlopen("libcuda.so.1") then dlsym() by name
 * directly, bypassing LD_PRELOAD's normal symbol-table interposition. This
 * mirrors shim/openvgpu.c's proven mechanism for that exact case.
 * ========================================================================= */
#define INTERPOSED_SYMBOLS(X) \
    X(cuMemAlloc) X(cuMemAlloc_v2) X(cuMemFree) X(cuMemFree_v2) \
    X(cuMemGetInfo) X(cuMemGetInfo_v2) X(cuDeviceTotalMem) X(cuDeviceTotalMem_v2) \
    X(cuLaunchKernel) X(cuGraphLaunch) X(cuStreamSynchronize) X(cuStreamCreate) \
    X(cudaMalloc) X(cudaFree) X(cudaMallocAsync) X(cudaFreeAsync) X(cudaMemGetInfo) \
    X(cudaLaunchKernel) X(cudaGraphLaunch) X(cudaStreamSynchronize) X(cudaDeviceSynchronize) \
    X(cudaDeviceGetAttribute) X(nvmlDeviceGetMemoryInfo)

static bool is_our_hook(void *p) {
#define CHECK(name) if (p == (void *)name) return true;
    INTERPOSED_SYMBOLS(CHECK)
#undef CHECK
    return false;
}

void *vgpu_dlsym_dispatch(void *handle, const char *symbol);
void *vgpu_dlsym_dispatch(void *handle, const char *symbol) {
    ensure_init();
    dlsym_t ds = real_dlsym();
    void *real = ds ? ds(handle, symbol) : NULL;
    if (!real || !symbol || is_our_hook(real)) return real;
    G.stats.dlsym_hits++;
#define MATCH(name) if (!strcmp(symbol, #name)) return (void *)name;
    INTERPOSED_SYMBOLS(MATCH)
#undef MATCH
    return real;
}

#if defined(__x86_64__)
/* RTLD_NEXT (-1) callers (another correctly stacked LD_PRELOAD library, or
 * our own internal next_sym()/real_dlsym() resolution) get the REAL dlsym
 * directly, bypassing our hook-swap logic entirely: RTLD_NEXT's contract is
 * explicitly "the next definition after me," which our own hooks must never
 * shadow. Every other caller (RTLD_DEFAULT, or an explicit dlopen handle,
 * e.g. pynvml/ctypes) goes through vgpu_dlsym_dispatch's swap logic.
 * Identical technique to shim/openvgpu.c's proven dlsym tail-jump door. */
__asm__(".pushsection .text\n"
        ".globl dlsym\n"
        ".type dlsym, @function\n"
        "dlsym:\n"
        "  endbr64\n"
        "  cmpq $-1, %rdi\n"
        "  jne vgpu_dlsym_dispatch\n"
        "  movq nodus_real_dlsym_cache(%rip), %rax\n"
        "  testq %rax, %rax\n"
        "  je vgpu_dlsym_dispatch\n"
        "  jmp *%rax\n"
        ".size dlsym, .-dlsym\n"
        ".popsection\n");
#else
void *dlsym(void *handle, const char *symbol) {
    if (handle == RTLD_NEXT) { dlsym_t ds = real_dlsym(); if (ds) return ds(handle, symbol); }
    return vgpu_dlsym_dispatch(handle, symbol);
}
#endif

/* ===========================================================================
 * cuGetProcAddress / cuGetProcAddress_v2 door (CUDA >= 11.3 modern lookup).
 * ========================================================================= */
typedef CUresult (*getproc_t)(const char *, void **, int, unsigned long long);
typedef CUresult (*getproc2_t)(const char *, void **, int, unsigned long long, int *);
static getproc_t real_getproc;
static getproc2_t real_getproc2;

static void maybe_swap(const char *name, void **pfn) {
    if (!pfn || !*pfn || is_our_hook(*pfn)) return;
#define SWAP(fn) if (!strcmp(name, #fn)) { *pfn = (void *)fn; G.stats.getproc_hits++; return; }
    INTERPOSED_SYMBOLS(SWAP)
#undef SWAP
}

CUresult cuGetProcAddress(const char *symbol, void **pfn, int cudaVersion, unsigned long long flags) {
    ensure_init();
    NEXT(real_getproc, "cuGetProcAddress");
    CUresult r = real_getproc ? real_getproc(symbol, pfn, cudaVersion, flags) : 500;
    if (r == CUDA_SUCCESS) maybe_swap(symbol, pfn);
    return r;
}

CUresult cuGetProcAddress_v2(const char *symbol, void **pfn, int cudaVersion, unsigned long long flags, int *status) {
    ensure_init();
    NEXT(real_getproc2, "cuGetProcAddress_v2");
    CUresult r = real_getproc2 ? real_getproc2(symbol, pfn, cudaVersion, flags, status) : 500;
    if (r == CUDA_SUCCESS) maybe_swap(symbol, pfn);
    return r;
}

/* ===========================================================================
 * Process lifecycle & public control/inspection API.
 * ========================================================================= */
static void after_fork_child(void) {
    /* Reset per-process tracking; GPU memory state belongs to the parent. */
    G.nslab = 0;
    atomic_store(&G.used_bytes, 0);
    atomic_store(&G.spilled_bytes, 0);
    atomic_store(&G.in_flight_launches, 0);
}

nodus_status_t nodus_interpose_get_stats(nodus_interpose_stats_t *out_stats) {
    ensure_init();
    if (!out_stats) return NODUS_ERR_INVALID;
    pthread_mutex_lock(&G.mu);
    G.stats.initialized = G.initialized;
    G.stats.enabled = g_cfg.enabled;
    G.stats.mode = G.mode;
    G.stats.workload_class = g_cfg.workload_class;
    G.stats.loom_enabled = g_cfg.loom_enabled && G.loom != NULL;
    G.stats.yield_enabled = g_cfg.yield_enabled && G.yield != NULL;
    G.stats.mem_limit_bytes = g_cfg.mem_limit_bytes;
    G.stats.loom_overcommit_bytes = g_cfg.loom_overcommit_bytes;
    G.stats.active_mem_bytes = atomic_load(&G.used_bytes);
    G.stats.spilled_mem_bytes = atomic_load(&G.spilled_bytes);
    G.stats.peak_mem_bytes = atomic_load(&G.peak_bytes);
    *out_stats = G.stats;
    pthread_mutex_unlock(&G.mu);
    return NODUS_OK;
}

const void *nodus_interpose_query_ext_slot(nodus_ext_slot_kind_t slot) {
    ensure_init();
    return nodus_ext_query_slot(slot);
}

void nodus_interpose_reset_for_test(void) {
    ensure_init();
    pthread_mutex_lock(&G.mu);
    G.nslab = 0;
    atomic_store(&G.used_bytes, 0);
    atomic_store(&G.spilled_bytes, 0);
    atomic_store(&G.peak_bytes, 0);
    memset(&G.stats, 0, sizeof G.stats);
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
}
