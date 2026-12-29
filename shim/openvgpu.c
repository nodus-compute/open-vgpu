/* libopenvgpu.so: open-source software vGPU memory virtualization for unmodified CUDA programs.
 *
 *     LD_PRELOAD=libopenvgpu.so VGPU_MEM_LIMIT_MB=12288 python3 app.py
 *
 * Apache-2.0 — Open-source core by Nodus Compute (https://github.com/nodus-compute/open-vgpu).
 * Enforces hard per-device VRAM caps across all 8 CUDA allocation APIs and 3 interposition doors
 * (exported driver symbols, tail-jump dlsym, and cuGetProcAddress/_v2), and virtualizes
 * cuMemGetInfo, cuDeviceTotalMem, and NVML memory queries with near-zero overhead.
 * Zero CUDA toolkit headers required: compiles cleanly with standard gcc + glibc.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

typedef int CUresult;
typedef int CUdevice;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemHandle;
typedef unsigned long long cuuint64_t;
typedef void *CUstream;
typedef void *CUpool;
typedef int nvmlReturn_t;
typedef void *nvmlDevice_t;
typedef struct { unsigned long long total, free, used; } nvmlMemory_t;
typedef struct { unsigned int version; unsigned long long total, reserved, free, used; } nvmlMemory_v2_t;

#define CUDA_SUCCESS 0
#define CUDA_ERROR_OUT_OF_MEMORY 2
#define CUDA_ERROR_NOT_INITIALIZED 3
#define PTDS_FLAG (1ULL << 1)
#define LOC_DEVICE 1
#define MAXDEV 16
#define NSLOT 128
#define NB 4096
#define VIS __attribute__((visibility("default")))
#define HID __attribute__((visibility("hidden")))

static uint64_t limit_b, reserve_b;
static uint64_t dev_limit_b[MAXDEV];
static int log_lvl;
static uint64_t used_b[MAXDEV];

static inline uint64_t limit_for(int dev) {
    if (dev < 0 || dev >= MAXDEV) return limit_b;
    return dev_limit_b[dev] ? dev_limit_b[dev] : limit_b;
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

struct shslot { int pid, pad; uint64_t used[MAXDEV]; };
struct shreg { uint32_t magic, nslot; uint64_t limit; struct shslot s[NSLOT]; };
#define SHMAGIC 0x6f766770
static struct shreg *shr;
static int shr_fd = -1, shr_me = -1;
static pthread_mutex_t shr_mu = PTHREAD_MUTEX_INITIALIZER; /* flock does not exclude threads sharing shr_fd */

typedef void *(*dlsym_t)(void *, const char *);
#if !defined(__APPLE__)
HID __attribute__((used)) void *vgpu_real_dlsym = NULL;
#endif
static pthread_once_t once = PTHREAD_ONCE_INIT;

#define LOAD(x) __atomic_load_n(&(x), __ATOMIC_ACQUIRE)

#define HOOKS(X)                                                                                                     \
    X(cuMemAlloc_v2, "cuMemAlloc", 3020, 0)                                                                          \
    X(cuMemFree_v2, "cuMemFree", 3020, 0)                                                                            \
    X(cuMemAllocPitch_v2, "cuMemAllocPitch", 3020, 0)                                                                \
    X(cuMemAllocManaged, "cuMemAllocManaged", 0, 0)                                                                  \
    X(cuMemAllocAsync, "cuMemAllocAsync", 0, 0)                                                                      \
    X(cuMemAllocAsync_ptsz, "cuMemAllocAsync", 0, 1)                                                                 \
    X(cuMemFreeAsync, "cuMemFreeAsync", 0, 0)                                                                        \
    X(cuMemFreeAsync_ptsz, "cuMemFreeAsync", 0, 1)                                                                   \
    X(cuMemAllocFromPoolAsync, "cuMemAllocFromPoolAsync", 0, 0)                                                      \
    X(cuMemAllocFromPoolAsync_ptsz, "cuMemAllocFromPoolAsync", 0, 1)                                                 \
    X(cuMemCreate, "cuMemCreate", 0, 0)                                                                              \
    X(cuMemRelease, "cuMemRelease", 0, 0)                                                                            \
    X(cuMemMap, "cuMemMap", 0, 0)                                                                                    \
    X(cuMemUnmap, "cuMemUnmap", 0, 0)                                                                                \
    X(cuMemRetainAllocationHandle, "cuMemRetainAllocationHandle", 0, 0)                                              \
    X(cuArrayCreate_v2, "cuArrayCreate", 3020, 0)                                                                    \
    X(cuArray3DCreate_v2, "cuArray3DCreate", 3020, 0)                                                                \
    X(cuArrayDestroy, "cuArrayDestroy", 0, 0)                                                                        \
    X(cuMipmappedArrayCreate, "cuMipmappedArrayCreate", 0, 0)                                                        \
    X(cuMipmappedArrayDestroy, "cuMipmappedArrayDestroy", 0, 0)                                                      \
    X(cuDevicePrimaryCtxReset_v2, "cuDevicePrimaryCtxReset", 11000, 0)                                              \
    X(cuMemGetInfo_v2, "cuMemGetInfo", 3020, 0)                                                                      \
    X(cuDeviceTotalMem_v2, "cuDeviceTotalMem", 3020, 0)                                                              \
    X(cuGetProcAddress, "cuGetProcAddress", 0, 0)                                                                    \
    X(cuGetProcAddress_v2, "cuGetProcAddress", 12000, 0)                                                             \
    X(nvmlDeviceGetMemoryInfo, "", 0, 0)                                                                             \
    X(nvmlDeviceGetMemoryInfo_v2, "", 0, 0)

#define ENUM(n, b, v, p) F_##n,
enum { HOOKS(ENUM) F_cuCtxGetDevice, F_cuDeviceGetCount, F_cuDeviceGet, F_cuDeviceGetUuid,
       F_nvmlDeviceGetIndex, F_nvmlDeviceGetUUID, F_N };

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

static dlsym_t real_dlsym(void) {
#if defined(__APPLE__)
    return &dlsym;
#else
    void *p = LOAD(vgpu_real_dlsym);
    if (!p) {
#if defined(__GLIBC__)
        p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.34");
        if (!p) p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.2.5");
        if (!p) p = dlvsym(RTLD_NEXT, "dlsym", "GLIBC_2.17");
#else
        static __thread int resolving;
        if (!resolving) {
            resolving = 1;
            p = dlsym(RTLD_NEXT, "dlsym");
            resolving = 0;
        }
#endif
        __atomic_store_n(&vgpu_real_dlsym, p, __ATOMIC_RELEASE);
    }
    return (dlsym_t)p;
#endif
}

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

static void shared_open(const char *path) {
    const char *grp = getenv("VGPU_SHARED_GROUP");
    mode_t mode = (grp && !strcmp(grp, "1")) ? 0660 : 0600;
    int flags = O_RDWR | O_CREAT | O_CLOEXEC | O_NONBLOCK;
#ifdef O_NOFOLLOW
    flags |= O_NOFOLLOW;
#endif
    int fd = open(path, flags, mode);
    if (fd < 0) return;
    if (flock(fd, LOCK_EX) != 0) {
        close(fd);
        return;
    }
    struct stat st;
    if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_nlink > 1 || st.st_uid != geteuid()) {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    if (fchmod(fd, mode) != 0) {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    int cur_fl = fcntl(fd, F_GETFL);
    if (cur_fl >= 0 && (cur_fl & O_NONBLOCK)) (void)fcntl(fd, F_SETFL, cur_fl & ~O_NONBLOCK);
    if (st.st_size < (off_t)sizeof(struct shreg) && ftruncate(fd, sizeof(struct shreg)) != 0) {
        flock(fd, LOCK_UN);
        close(fd);
        return;
    }
    struct shreg *r = mmap(NULL, sizeof *r, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (r != MAP_FAILED && r->magic != SHMAGIC) { memset(r, 0, sizeof *r); r->magic = SHMAGIC; r->nslot = NSLOT; }
    flock(fd, LOCK_UN);
    if (r == MAP_FAILED) { close(fd); return; }
    shr = r, shr_fd = fd;
}

static int my_slot(void) {
    int me = getpid();
    if (shr_me >= 0 && LOAD(shr->s[shr_me].pid) == me) return shr_me;
    int slot = -1;
    for (int i = 0; i < NSLOT && slot < 0; i++)
        if (LOAD(shr->s[i].pid) == me) slot = i;
    for (int i = 0; i < NSLOT && slot < 0; i++)
        if (!alive(LOAD(shr->s[i].pid))) slot = i;
    if (slot >= 0) {
        for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&shr->s[slot].used[d], 0, __ATOMIC_RELEASE);
        __atomic_store_n(&shr->s[slot].pid, me, __ATOMIC_RELEASE);
    }
    return shr_me = slot;
}

static uint64_t shared_sum(int dev, int reap) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    uint64_t s = 0;
    for (int i = 0; i < NSLOT; i++) {
        int pid = LOAD(shr->s[i].pid);
        if (!pid) continue;
        if (i != shr_me && reap && !alive(pid)) {
            for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&shr->s[i].used[d], 0, __ATOMIC_RELEASE);
            __atomic_store_n(&shr->s[i].pid, 0, __ATOMIC_RELEASE);
            continue;
        }
        s = add_u64_sat(s, LOAD(shr->s[i].used[dev]));
    }
    return s;
}

static void init(void);

static uint64_t vused(int dev) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    return add_u64_sat(reserve_b, shr ? shared_sum(dev, 0) : LOAD(used_b[dev]));
}

static int take_room(int dev, uint64_t n, const char *what) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    uint64_t lim = limit_for(dev);
    int ok = 1;
    if (shr) {
        pthread_mutex_lock(&shr_mu);
        if (flock(shr_fd, LOCK_EX) != 0) {
            pthread_mutex_unlock(&shr_mu);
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
        flock(shr_fd, LOCK_UN);
        pthread_mutex_unlock(&shr_mu);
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
    if (!ok) {
        vlog(1, "%s of %llu MiB refused on device %d: %llu of %llu MiB used", what, (unsigned long long)(n >> 20), dev,
             (unsigned long long)(vused(dev) >> 20), (unsigned long long)(lim >> 20));
        return 0;
    }
    return 1;
}

static void give_room(int dev, uint64_t n) {
    if (dev < 0 || dev >= MAXDEV) dev = 0;
    if (shr && shr_me >= 0 && LOAD(shr->s[shr_me].pid) == getpid())
        sub_u64_atomic_clamp(&shr->s[shr_me].used[dev], n);
    else if (!shr)
        sub_u64_atomic_clamp(&used_b[dev], n);
}

static int cur_dev(void) {
    CUdevice d = 0;
    CUresult (*f)(CUdevice *) = real(F_cuCtxGetDevice);
    if (!f || f(&d) != CUDA_SUCCESS) d = 0;
    return d;
}

/* Pre-allocated freelist pool avoids hot-path malloc/free overhead */
struct ent { uint64_t key, size, aux; int dev, refs; struct ent *next; };
static struct ent *t_ptr[NB], *t_handle[NB], *t_map[NB];
static struct ent ent_pool[8192];
static struct ent *ent_free;
static int ent_pool_used;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;

static inline struct ent *alloc_ent(void) {
    if (ent_free) { struct ent *e = ent_free; ent_free = e->next; return e; }
    if (ent_pool_used < 8192) return &ent_pool[ent_pool_used++];
    return malloc(sizeof(struct ent));
}
static inline void free_ent(struct ent *e) {
    if (e >= ent_pool && e < ent_pool + 8192) { e->next = ent_free; ent_free = e; }
    else free(e);
}

static unsigned hsh(uint64_t k) { k ^= k >> 33; k *= 0xff51afd7ed558ccdULL; k ^= k >> 33; return (unsigned)(k % NB); }

static struct ent *find(struct ent **t, uint64_t k) {
    for (struct ent *e = t[hsh(k)]; e; e = e->next)
        if (e->key == k) return e;
    return NULL;
}

static void put(struct ent **t, uint64_t k, uint64_t size, int dev, uint64_t aux) {
    struct ent *e = alloc_ent();
    if (!e) return;
    *e = (struct ent){k, size, aux, dev, 1, NULL};
    unsigned b = hsh(k);
    e->next = t[b], t[b] = e;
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

#define NEED(IDX) if (!real(IDX)) return CUDA_ERROR_NOT_INITIALIZED

#define ALLOC_BODY(IDX, DEV, SIZE, PTR, CALL)                                                                        \
    init(); NEED(IDX);                                                                                               \
    int dev_ = (DEV); uint64_t n_ = (SIZE);                                                                          \
    if (!take_room(dev_, n_, F[IDX].name)) return CUDA_ERROR_OUT_OF_MEMORY;                                          \
    CUresult r_ = (CALL);                                                                                            \
    if (r_ != CUDA_SUCCESS) { give_room(dev_, n_); return r_; }                                                      \
    pthread_mutex_lock(&mu); put(t_ptr, (uint64_t)(PTR), n_, dev_, 0); pthread_mutex_unlock(&mu);                    \
    return r_;

typedef CUresult (*alloc_fn)(CUdeviceptr *, size_t);
typedef CUresult (*free_fn)(CUdeviceptr);
typedef CUresult (*pitch_fn)(CUdeviceptr *, size_t *, size_t, size_t, unsigned);
typedef CUresult (*managed_fn)(CUdeviceptr *, size_t, unsigned);
typedef CUresult (*async_fn)(CUdeviceptr *, size_t, CUstream);
typedef CUresult (*freeasync_fn)(CUdeviceptr, CUstream);
typedef CUresult (*pool_fn)(CUdeviceptr *, size_t, CUpool, CUstream);

VIS CUresult cuMemAlloc_v2(CUdeviceptr *p, size_t n) {
    ALLOC_BODY(F_cuMemAlloc_v2, cur_dev(), n, *p, ((alloc_fn)real(F_cuMemAlloc_v2))(p, n))
}
VIS CUresult cuMemAllocManaged(CUdeviceptr *p, size_t n, unsigned flags) {
    ALLOC_BODY(F_cuMemAllocManaged, cur_dev(), n, *p, ((managed_fn)real(F_cuMemAllocManaged))(p, n, flags))
}
VIS CUresult cuMemAllocAsync(CUdeviceptr *p, size_t n, CUstream s) {
    ALLOC_BODY(F_cuMemAllocAsync, cur_dev(), n, *p, ((async_fn)real(F_cuMemAllocAsync))(p, n, s))
}
VIS CUresult cuMemAllocAsync_ptsz(CUdeviceptr *p, size_t n, CUstream s) {
    ALLOC_BODY(F_cuMemAllocAsync_ptsz, cur_dev(), n, *p, ((async_fn)real(F_cuMemAllocAsync_ptsz))(p, n, s))
}
VIS CUresult cuMemAllocFromPoolAsync(CUdeviceptr *p, size_t n, CUpool pool, CUstream s) {
    ALLOC_BODY(F_cuMemAllocFromPoolAsync, cur_dev(), n, *p,
               ((pool_fn)real(F_cuMemAllocFromPoolAsync))(p, n, pool, s))
}
VIS CUresult cuMemAllocFromPoolAsync_ptsz(CUdeviceptr *p, size_t n, CUpool pool, CUstream s) {
    ALLOC_BODY(F_cuMemAllocFromPoolAsync_ptsz, cur_dev(), n, *p,
               ((pool_fn)real(F_cuMemAllocFromPoolAsync_ptsz))(p, n, pool, s))
}

VIS CUresult cuMemAllocPitch_v2(CUdeviceptr *p, size_t *pitch, size_t w, size_t h, unsigned elem) {
    init(); NEED(F_cuMemAllocPitch_v2);
    int dev = cur_dev();
    uint64_t w_padded = 0, guess = 0;
    if (!add_u64_checked((uint64_t)w, 511ULL, &w_padded)) return CUDA_ERROR_OUT_OF_MEMORY;
    uint64_t aligned_w = w_padded & ~511ULL;
    if (!mul_u64_checked(aligned_w, (uint64_t)h, &guess)) return CUDA_ERROR_OUT_OF_MEMORY;
    if (!take_room(dev, guess, "cuMemAllocPitch_v2")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((pitch_fn)real(F_cuMemAllocPitch_v2))(p, pitch, w, h, elem);
    if (r != CUDA_SUCCESS) { give_room(dev, guess); return r; }
    uint64_t n = 0;
    if (!pitch || !mul_u64_checked((uint64_t)*pitch, (uint64_t)h, &n)) {
        give_room(dev, guess);
        if (p && real(F_cuMemFree_v2)) ((free_fn)real(F_cuMemFree_v2))(*p);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    if (n > guess && !take_room(dev, n - guess, "cuMemAllocPitch_v2")) {
        give_room(dev, guess);
        if (p && real(F_cuMemFree_v2)) ((free_fn)real(F_cuMemFree_v2))(*p);
        return CUDA_ERROR_OUT_OF_MEMORY;
    }
    if (n < guess) give_room(dev, guess - n);
    pthread_mutex_lock(&mu); put(t_ptr, *p, n, dev, 0); pthread_mutex_unlock(&mu);
    return r;
}

static CUresult free_common(int idx, CUdeviceptr p, CUstream s) {
    init(); NEED(idx);
    struct ent e;
    pthread_mutex_lock(&mu);
    int had = p && drop(t_ptr, p, &e);
    pthread_mutex_unlock(&mu);
    CUresult r = idx == F_cuMemFree_v2 ? ((free_fn)real(idx))(p) : ((freeasync_fn)real(idx))(p, s);
    if (r != CUDA_SUCCESS && had) {
        pthread_mutex_lock(&mu); put(t_ptr, p, e.size, e.dev, 0); pthread_mutex_unlock(&mu);
    } else if (had) give_room(e.dev, e.size);
    return r;
}
VIS CUresult cuMemFree_v2(CUdeviceptr p) { return free_common(F_cuMemFree_v2, p, NULL); }
VIS CUresult cuMemFreeAsync(CUdeviceptr p, CUstream s) { return free_common(F_cuMemFreeAsync, p, s); }
VIS CUresult cuMemFreeAsync_ptsz(CUdeviceptr p, CUstream s) { return free_common(F_cuMemFreeAsync_ptsz, p, s); }

/* CUDA VMM refcounted handles */
typedef CUresult (*create_fn)(CUmemHandle *, size_t, const void *, unsigned long long);
typedef CUresult (*release_fn)(CUmemHandle);
typedef CUresult (*map_fn)(CUdeviceptr, size_t, size_t, CUmemHandle, unsigned long long);
typedef CUresult (*unmap_fn)(CUdeviceptr, size_t);
typedef CUresult (*retain_fn)(CUmemHandle *, void *);

static void unref_locked(CUmemHandle h) {
    struct ent *e = find(t_handle, h);
    if (e && --e->refs <= 0) {
        struct ent out;
        drop(t_handle, h, &out);
        give_room(out.dev, out.size);
    }
}

VIS CUresult cuMemCreate(CUmemHandle *h, size_t n, const void *prop, unsigned long long flags) {
    init(); NEED(F_cuMemCreate);
    const int *loc = prop ? (const int *)((const char *)prop + 8) : NULL;
    if (loc && loc[0] != LOC_DEVICE) return ((create_fn)real(F_cuMemCreate))(h, n, prop, flags); /* host memory */
    int dev = loc ? loc[1] : cur_dev();
    if (!take_room(dev, n, "cuMemCreate")) return CUDA_ERROR_OUT_OF_MEMORY;
    CUresult r = ((create_fn)real(F_cuMemCreate))(h, n, prop, flags);
    if (r != CUDA_SUCCESS) { give_room(dev, n); return r; }
    pthread_mutex_lock(&mu); put(t_handle, *h, n, dev, 0); pthread_mutex_unlock(&mu);
    return r;
}

VIS CUresult cuMemRelease(CUmemHandle h) {
    init(); NEED(F_cuMemRelease);
    CUresult r = ((release_fn)real(F_cuMemRelease))(h);
    if (r == CUDA_SUCCESS) { pthread_mutex_lock(&mu); unref_locked(h); pthread_mutex_unlock(&mu); }
    return r;
}

VIS CUresult cuMemMap(CUdeviceptr p, size_t n, size_t off, CUmemHandle h, unsigned long long flags) {
    init(); NEED(F_cuMemMap);
    CUresult r = ((map_fn)real(F_cuMemMap))(p, n, off, h, flags);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        struct ent *e = find(t_handle, h);
        if (e) { e->refs++; put(t_map, p, n, 0, h); }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuMemUnmap(CUdeviceptr p, size_t n) {
    init(); NEED(F_cuMemUnmap);
    CUresult r = ((unmap_fn)real(F_cuMemUnmap))(p, n);
    if (r == CUDA_SUCCESS) {
        struct ent m;
        uint64_t p_u64 = (uint64_t)p, n_u64 = (uint64_t)n;
        uint64_t end = (UINT64_MAX - p_u64 < n_u64) ? UINT64_MAX : p_u64 + n_u64;
        pthread_mutex_lock(&mu);
        uint64_t a = p_u64;
        while (a < end && drop(t_map, (CUdeviceptr)a, &m)) {
            unref_locked(m.aux);
            if (!m.size || UINT64_MAX - a < m.size) { a = end; break; }
            a += m.size;
        }
        for (int b = 0; a < end && b < NB; b++)          /* rare: an untracked mapping left a gap */
            for (struct ent *e = t_map[b], *next; e; e = next) {
                next = e->next;
                if (e->key >= p_u64 && e->key < end && drop(t_map, e->key, &m)) unref_locked(m.aux);
            }
        pthread_mutex_unlock(&mu);
    }
    return r;
}

VIS CUresult cuMemRetainAllocationHandle(CUmemHandle *h, void *addr) {
    init(); NEED(F_cuMemRetainAllocationHandle);
    CUresult r = ((retain_fn)real(F_cuMemRetainAllocationHandle))(h, addr);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        struct ent *e = find(t_handle, *h);
        if (e) e->refs++;
        pthread_mutex_unlock(&mu);
    }
    return r;
}

/* CUDA 2D/3D arrays and mipmapped arrays (textures, surfaces, and hardware video planes). */
typedef void *CUarr;
typedef struct { size_t width, height; unsigned format, channels; } arr_desc;
typedef struct { size_t width, height, depth; unsigned format, channels, flags; } arr3d_desc;
#define ARRAY_LAYERED 0x01u
#define ARRAY_CUBEMAP 0x04u
#define ARRAY_SPARSE 0x40u
#define ARRAY_DEFERRED 0x80u
#define ARRAY_HUGE (1ULL << 62)
static struct ent *t_array[NB], *t_mipmap[NB];

static uint64_t array_block_bytes(unsigned fmt, unsigned channels, unsigned *edge) {
    *edge = 1;
    switch (fmt) {
    case 0x01: case 0x08: return channels;                                                     /* int8 / uint8 */
    case 0x02: case 0x09: case 0x10: return 2ULL * channels;                                   /* int16 / uint16 / fp16 */
    case 0x03: case 0x0a: case 0x20: return 4ULL * channels;                                   /* int32 / uint32 / fp32 */
    case 0xc0: case 0xc1: case 0xc2: case 0xc6: case 0xc7: case 0xc8: return channels;         /* (u|s)norm8 */
    case 0xc3: case 0xc4: case 0xc5: case 0xc9: case 0xca: case 0xcb: return 2ULL * channels;  /* (u|s)norm16 */
    case 0x50: return 4;                                                                       /* 10-10-10-2 */
    case 0xb0: case 0xbc: return 1;                                                            /* NV12 / Y8 luma base */
    case 0xb1: case 0xb2: case 0xb3: case 0xb6: case 0xbd: return 2;                           /* P010/P016/NV16/YUY2/Y16 */
    case 0x91: case 0x92: case 0x97: case 0x98: *edge = 4; return 8;                           /* BC1, BC4 (4x4 -> 8B) */
    case 0x93: case 0x94: case 0x95: case 0x96: case 0x99: case 0x9a:
    case 0x9b: case 0x9c: case 0x9d: case 0x9e: *edge = 4; return 16;                          /* BC2/3/5/6H/7 (4x4 -> 16B) */
    default: return 0;
    }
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
        if (d->format == 0xb0 || d->format == 0xb1 || d->format == 0xb2) n += n / 2; /* 4:2:0 chroma plane */
        total += n;
    }
    return total;
}

typedef CUresult (*arr_fn)(CUarr *, const arr_desc *);
typedef CUresult (*arr3d_fn)(CUarr *, const arr3d_desc *);
typedef CUresult (*mipmap_fn)(CUarr *, const arr3d_desc *, unsigned);
typedef CUresult (*arr_free_fn)(CUarr);

#define ARRAY_ALLOC_BODY(IDX, TBL, BYTES, HPTR, CALL)                                                                \
    init(); NEED(IDX);                                                                                               \
    if (!(HPTR)) return ((CALL));                                                                                    \
    int dev_ = cur_dev(); uint64_t n_ = (BYTES);                                                                     \
    if (n_ && !take_room(dev_, n_, F[IDX].name)) return CUDA_ERROR_OUT_OF_MEMORY;                                    \
    CUresult r_ = (CALL);                                                                                            \
    if (r_ != CUDA_SUCCESS) { if (n_) give_room(dev_, n_); return r_; }                                              \
    if (n_) { pthread_mutex_lock(&mu); put(TBL, (uint64_t)(uintptr_t)(*(HPTR)), n_, dev_, 0); pthread_mutex_unlock(&mu); } \
    return r_;

VIS CUresult cuArrayCreate_v2(CUarr *h, const arr_desc *d) {
    arr3d_desc full = {0};
    if (d) full = (arr3d_desc){d->width, d->height, 0, d->format, d->channels, 0};
    ARRAY_ALLOC_BODY(F_cuArrayCreate_v2, t_array, calc_array_bytes(&full, 1), h, ((arr_fn)real(F_cuArrayCreate_v2))(h, d))
}

VIS CUresult cuArray3DCreate_v2(CUarr *h, const arr3d_desc *d) {
    ARRAY_ALLOC_BODY(F_cuArray3DCreate_v2, t_array, calc_array_bytes(d, 1), h, ((arr3d_fn)real(F_cuArray3DCreate_v2))(h, d))
}

VIS CUresult cuMipmappedArrayCreate(CUarr *h, const arr3d_desc *d, unsigned levels) {
    ARRAY_ALLOC_BODY(F_cuMipmappedArrayCreate, t_mipmap, calc_array_bytes(d, levels), h,
                     ((mipmap_fn)real(F_cuMipmappedArrayCreate))(h, d, levels))
}

static CUresult destroy_array_common(int idx, struct ent **tbl, CUarr h) {
    init(); NEED(idx);
    struct ent e;
    pthread_mutex_lock(&mu);
    int had = h && drop(tbl, (uint64_t)(uintptr_t)h, &e);
    pthread_mutex_unlock(&mu);
    CUresult r = ((arr_free_fn)real(idx))(h);
    if (r != CUDA_SUCCESS && had) {
        pthread_mutex_lock(&mu); put(tbl, (uint64_t)(uintptr_t)h, e.size, e.dev, 0); pthread_mutex_unlock(&mu);
    } else if (had) {
        give_room(e.dev, e.size);
    }
    return r;
}

VIS CUresult cuArrayDestroy(CUarr h) { return destroy_array_common(F_cuArrayDestroy, t_array, h); }
VIS CUresult cuMipmappedArrayDestroy(CUarr h) { return destroy_array_common(F_cuMipmappedArrayDestroy, t_mipmap, h); }

static void drop_device_entries_locked(struct ent **tbl, CUdevice dev) {
    for (int b = 0; b < NB; b++)
        for (struct ent **pp = &tbl[b]; *pp;) {
            struct ent *e = *pp;
            if (e->dev != dev) { pp = &e->next; continue; }
            *pp = e->next;
            give_room(dev, e->size);
            free_ent(e);
        }
}

/* A primary context reset frees the device's ordinary allocations and arrays. VMM handles survive it. */
typedef CUresult (*reset_fn)(CUdevice);

VIS CUresult cuDevicePrimaryCtxReset_v2(CUdevice dev) {
    init(); NEED(F_cuDevicePrimaryCtxReset_v2);
    CUresult r = ((reset_fn)real(F_cuDevicePrimaryCtxReset_v2))(dev);
    if (r == CUDA_SUCCESS) {
        pthread_mutex_lock(&mu);
        drop_device_entries_locked(t_ptr, dev);
        drop_device_entries_locked(t_array, dev);
        drop_device_entries_locked(t_mipmap, dev);
        pthread_mutex_unlock(&mu);
    }
    return r;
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

typedef CUresult (*meminfo_fn)(size_t *, size_t *);
typedef CUresult (*totmem_fn)(size_t *, CUdevice);
typedef nvmlReturn_t (*nvml_mem_fn)(nvmlDevice_t, nvmlMemory_t *);
typedef nvmlReturn_t (*nvml_mem2_fn)(nvmlDevice_t, nvmlMemory_v2_t *);
typedef nvmlReturn_t (*nvml_idx_fn)(nvmlDevice_t, unsigned *);
typedef nvmlReturn_t (*nvml_uuid_fn)(nvmlDevice_t, char *, unsigned);
typedef CUresult (*count_fn)(int *);
typedef CUresult (*devget_fn)(CUdevice *, int);
typedef CUresult (*devuuid_fn)(unsigned char *, CUdevice);

VIS CUresult cuMemGetInfo_v2(size_t *fre, size_t *tot) {
    init(); NEED(F_cuMemGetInfo_v2);
    CUresult r = ((meminfo_fn)real(F_cuMemGetInfo_v2))(fre, tot);
    if (r == CUDA_SUCCESS && fre && tot) {
        uint64_t t = *tot, f = *fre;
        clamp_mem(cur_dev(), &t, &f, NULL);
        *tot = (size_t)t; *fre = (size_t)f;
    }
    return r;
}

VIS CUresult cuDeviceTotalMem_v2(size_t *bytes, CUdevice dev) {
    init(); NEED(F_cuDeviceTotalMem_v2);
    CUresult r = ((totmem_fn)real(F_cuDeviceTotalMem_v2))(bytes, dev);
    uint64_t lim = limit_for(dev);
    if (r == CUDA_SUCCESS && bytes && lim && lim < *bytes) *bytes = (size_t)lim;
    return r;
}

/* The CUDA ordinal of the GPU at position k of CUDA_VISIBLE_DEVICES, or -1 if the list does not name it. */
static int visible_ordinal(const char *vis, const char *uuid, int have_idx, unsigned idx) {
    for (int k = 0; *vis; k++) {
        while (is_ascii_space((unsigned char)*vis)) vis++;
        size_t len = strcspn(vis, ",");
        size_t n = len;
        while (n && is_ascii_space((unsigned char)vis[n - 1])) n--;
        if (n > 4 && !strncmp(vis, "GPU-", 4)) { /* CUDA accepts any unique UUID prefix */
            if (uuid[0] && n <= strlen(uuid) && !strncmp(vis, uuid, n)) return k;
        } else if (n && strspn(vis, "0123456789") == n) {
            if (have_idx && strtoul(vis, NULL, 10) == idx) return k;
        } else {
            return -1; /* CUDA stops at the first entry it cannot parse (MIG-, -1, ...) */
        }
        if (!vis[len]) break;
        vis += len + 1;
    }
    return -1;
}

/* NVML numbers GPUs in bus order and ignores CUDA_VISIBLE_DEVICES, while caps and usage are kept per CUDA
 * ordinal. Map an NVML device to its CUDA ordinal: by UUID from the driver when CUDA is already up in this
 * process (-1 if CUDA does not see the GPU), else from CUDA_VISIBLE_DEVICES, else the NVML index as before. */
static int nvml_dev(nvmlDevice_t d) {
    unsigned idx = 0;
    nvml_idx_fn fi = real(F_nvmlDeviceGetIndex);
    int have_idx = fi && fi(d, &idx) == 0;
    char uuid[96] = "";
    nvml_uuid_fn fu = real(F_nvmlDeviceGetUUID);
    if (!fu || fu(d, uuid, sizeof uuid) != 0) uuid[0] = 0;
    void *cuda = dlopen("libcuda.so.1", RTLD_NOW | RTLD_NOLOAD); /* never load CUDA into an NVML-only process */
    int n = 0;
    if (cuda && uuid[0] && real(F_cuDeviceGetCount) && real(F_cuDeviceGet) && real(F_cuDeviceGetUuid) &&
        ((count_fn)real(F_cuDeviceGetCount))(&n) == CUDA_SUCCESS) {
        dlclose(cuda);
        for (int i = 0; i < n; i++) {
            CUdevice dev;
            unsigned char b[16];
            char s[48];
            if (((devget_fn)real(F_cuDeviceGet))(&dev, i) != CUDA_SUCCESS ||
                ((devuuid_fn)real(F_cuDeviceGetUuid))(b, dev) != CUDA_SUCCESS)
                continue;
            snprintf(s, sizeof s, "GPU-%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x", b[0], b[1],
                     b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
            if (!strcmp(s, uuid)) return i;
        }
        return -1;
    }
    if (cuda) dlclose(cuda);
    const char *vis = getenv("CUDA_VISIBLE_DEVICES");
    int k = vis ? visible_ordinal(vis, uuid, have_idx, idx) : -1;
    if (k >= 0) return k;
    return have_idx ? (int)idx : 0;
}

VIS nvmlReturn_t nvmlDeviceGetMemoryInfo(nvmlDevice_t d, nvmlMemory_t *m) {
    init();
    nvml_mem_fn f = real(F_nvmlDeviceGetMemoryInfo);
    if (!f) return 12;
    nvmlReturn_t r = f(d, m);
    if (r == 0 && m) {
        int dev = nvml_dev(d);
        if (dev >= 0 && limit_for(dev)) {
            uint64_t t = m->total, fr = m->free, u = m->used;
            clamp_mem(dev, &t, &fr, &u);
            m->total = t; m->free = fr; m->used = u;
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
        if (dev >= 0 && limit_for(dev)) {
            uint64_t t = m->total, fr = m->free, u = m->used;
            clamp_mem(dev, &t, &fr, &u);
            m->total = t; m->free = fr; m->used = u; m->reserved = 0;
        }
    }
    return r;
}

/* 3-Door Interposition: cuGetProcAddress + tail-jump dlsym */
static CUresult swap_proc(const char *sym, void **pfn, int ver, cuuint64_t flags, CUresult r) {
    if (r != CUDA_SUCCESS || !pfn || !*pfn || is_hook(*pfn)) return r;
    void *p = *pfn;
    for (int i = 0; i < F_N; i++) {
        if (!F[i].hook || !F[i].base[0]) continue;
        if (real(i) == p) {
            *pfn = F[i].hook;
            return r;
        }
    }
    int ptsz = (flags & PTDS_FLAG) != 0;
    if (sym) {
        for (int i = 0; i < F_N; i++) {
            if (!F[i].hook || !F[i].base[0]) continue;
            if (!strcmp(F[i].base, sym) && F[i].ptsz == ptsz && ver >= F[i].minver) {
                set_real(i, p);
                *pfn = F[i].hook;
                return r;
            }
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
HID __attribute__((used)) void *vgpu_dlsym_dispatch(void *h, const char *sym) {
    init();
    dlsym_t ds = real_dlsym();
    void *p = ds ? ds(h, sym) : NULL;
    if (!p || !sym || is_hook(p) || !((sym[0] == 'c' && sym[1] == 'u') || !strncmp(sym, "nvml", 4))) return p;
    for (int i = 0; i < F_N; i++)
        if (F[i].hook && !strcmp(F[i].name, sym)) {
            set_real(i, p);
            return F[i].hook;
        }
    return p;
}

#if defined(__x86_64__)
__asm__(".pushsection .text\n"
        ".globl dlsym\n"
        ".type dlsym, @function\n"
        "dlsym:\n"
        "  endbr64\n"
        "  cmpq $-1, %rdi\n"
        "  jne vgpu_dlsym_dispatch\n"
        "  movq vgpu_real_dlsym(%rip), %rax\n"
        "  testq %rax, %rax\n"
        "  je vgpu_dlsym_dispatch\n"
        "  jmp *%rax\n"
        ".size dlsym, .-dlsym\n"
        ".popsection\n");
#else
VIS void *dlsym(void *h, const char *sym) {
    if (h == RTLD_NEXT && real_dlsym()) return real_dlsym()(h, sym);
    return vgpu_dlsym_dispatch(h, sym);
}
#endif
#endif

static void after_fork_child(void) {
    shr_me = -1;
    for (int d = 0; d < MAXDEV; d++) used_b[d] = 0;
    pthread_mutex_init(&shr_mu, NULL);
    /* flock locks belong to the open file description, which fork shares: reopen so the lock excludes the parent. */
    if (shr_fd >= 0) {
        char me[32];
        snprintf(me, sizeof me, "/proc/self/fd/%d", shr_fd);
        int fd = open(me, O_RDWR | O_CLOEXEC);
        if (fd >= 0) { close(shr_fd); shr_fd = fd; }
    }
}

#define ROW(n, b, v, p) {#n, b, v, p, (void *)n, 0},
static struct fn F[F_N] = {HOOKS(ROW){"cuCtxGetDevice", "", 0, 0, 0, 0},     {"cuDeviceGetCount", "", 0, 0, 0, 0},
                           {"cuDeviceGet", "", 0, 0, 0, 0},        {"cuDeviceGetUuid", "", 0, 0, 0, 0},
                           {"nvmlDeviceGetIndex", "", 0, 0, 0, 0}, {"nvmlDeviceGetUUID", "", 0, 0, 0, 0}};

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
    const char *sh = getenv("VGPU_SHARED");
    if (!sh || !*sh) sh = getenv("CUDA_DEVICE_MEMORY_SHARED_CACHE");
    if (sh && *sh && strcmp(sh, "none")) shared_open(sh);
    pthread_atfork(NULL, NULL, after_fork_child);
    vlog(1, "open-vgpu cap %llu MiB", (unsigned long long)(limit_b >> 20));
    for (int d = 0; d < MAXDEV; d++)
        if (dev_limit_b[d])
            vlog(1, "open-vgpu device %d cap %llu MiB", d, (unsigned long long)(dev_limit_b[d] >> 20));
}

VIS uint64_t openvgpu_limit_for_device(int dev) {
    init();
    return limit_for(dev);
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
__attribute__((constructor(101))) static void vgpu_start(void) { real_dlsym(); init(); }

__attribute__((destructor)) static void vgpu_stop(void) {
    if (shr && shr_me >= 0 && LOAD(shr->s[shr_me].pid) == getpid()) {
        for (int d = 0; d < MAXDEV; d++) __atomic_store_n(&shr->s[shr_me].used[d], 0, __ATOMIC_RELEASE);
        __atomic_store_n(&shr->s[shr_me].pid, 0, __ATOMIC_RELEASE);
    }
}
