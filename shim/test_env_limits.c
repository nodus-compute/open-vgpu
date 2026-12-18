#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#define MAXDEV 16
#define KIB (1024ULL)
#define MIB (1024ULL * KIB)
#define GIB (1024ULL * MIB)
#define TIB (1024ULL * GIB)

typedef uint64_t (*limit_fn_t)(int);

struct kv {
    const char *key;
    const char *val;
};

typedef int (*case_fn)(limit_fn_t fn, void *ctx);

static const char *g_so_path = "shim/build/libopenvgpu.so";
static int g_pass = 0;
static int g_fail = 0;

static void clear_env_vars(void) {
    unsetenv("VGPU_MEM_LIMIT_MB");
    unsetenv("VGPU_MEM_LIMIT");
    unsetenv("CUDA_DEVICE_MEMORY_LIMIT");
    unsetenv("VGPU_RESERVE");
    unsetenv("VGPU_SHARED");
    unsetenv("CUDA_DEVICE_MEMORY_SHARED_CACHE");
    unsetenv("VGPU_LOG");
    for (int d = 0; d <= MAXDEV; d++) {
        char k[40];
        snprintf(k, sizeof k, "CUDA_DEVICE_MEMORY_LIMIT_%d", d);
        unsetenv(k);
    }
}

static int run_case_ctx(const char *name, const struct kv *envs, case_fn fn, void *ctx) {
    fflush(stdout);
    fflush(stderr);
    pid_t pid = fork();
    if (pid < 0) {
        fprintf(stderr, "FAIL [%s]: fork() failed: %s\n", name, strerror(errno));
        g_fail++;
        return 0;
    }
    if (pid == 0) {
        clear_env_vars();
        if (envs) {
            for (size_t i = 0; envs[i].key != NULL; i++) {
                if (setenv(envs[i].key, envs[i].val, 1) != 0) {
                    fprintf(stderr, "FAIL [%s]: setenv(%s) failed: %s\n",
                            name, envs[i].key, strerror(errno));
                    fflush(stderr);
                    _exit(2);
                }
            }
        }
        void *h = dlopen(g_so_path, RTLD_NOW | RTLD_LOCAL);
        if (!h) {
            fprintf(stderr, "FAIL [%s]: dlopen(%s) failed: %s\n", name, g_so_path, dlerror());
            fflush(stderr);
            _exit(2);
        }
        dlerror();
        void *sym = dlsym(h, "openvgpu_limit_for_device");
        const char *err = dlerror();
        if (!sym || err) {
            fprintf(stderr, "FAIL [%s]: dlsym failed: %s\n", name, err ? err : "NULL");
            fflush(stderr);
            _exit(2);
        }
        limit_fn_t limit_fn = NULL;
        memcpy(&limit_fn, &sym, sizeof limit_fn);
        int rc = fn(limit_fn, ctx);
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

static int run_case(const char *name, const struct kv *envs, case_fn fn) {
    return run_case_ctx(name, envs, fn, NULL);
}

#define CHECK_EQ(dev, got, exp)                                                                 \
    do {                                                                                        \
        uint64_t g_ = (got), e_ = (exp);                                                        \
        if (g_ != e_) {                                                                         \
            fprintf(stderr, "  mismatch dev=%d: got=%llu expected=%llu (line %d)\n",            \
                    (dev), (unsigned long long)g_, (unsigned long long)e_, __LINE__);           \
            return 1;                                                                           \
        }                                                                                       \
    } while (0)

/* a) All 16 ordinals set simultaneously + _16 ignored */
static int case_all_16_ordinals(limit_fn_t fn, void *ctx) {
    (void)ctx;
    for (int d = 0; d < MAXDEV; d++) {
        uint64_t exp = (uint64_t)(d + 1) * 256ULL * MIB;
        CHECK_EQ(d, fn(d), exp);
    }
    CHECK_EQ(16, fn(16), 0);
    return 0;
}

/* b) Out-of-range ordinals without global limit */
static int case_oor_no_global(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 4ULL * GIB);
    CHECK_EQ(-1, fn(-1), 0);
    CHECK_EQ(16, fn(16), 0);
    CHECK_EQ(99, fn(99), 0);
    return 0;
}

/* b) Out-of-range ordinals with global limit */
static int case_oor_with_global(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 4ULL * GIB);
    CHECK_EQ(1, fn(1), 8ULL * GIB);
    CHECK_EQ(-1, fn(-1), 8ULL * GIB);
    CHECK_EQ(16, fn(16), 8ULL * GIB);
    CHECK_EQ(99, fn(99), 8ULL * GIB);
    return 0;
}

/* c) Device-0 isolation */
static int case_dev0_isolation(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 4ULL * GIB);
    for (int d = 1; d < MAXDEV; d++) {
        CHECK_EQ(d, fn(d), 0);
    }
    return 0;
}

/* c) Device-3 isolation */
static int case_dev3_isolation(limit_fn_t fn, void *ctx) {
    (void)ctx;
    for (int d = 0; d < MAXDEV; d++) {
        CHECK_EQ(d, fn(d), d == 3 ? 2ULL * GIB : 0);
    }
    return 0;
}

/* d) Precedence: VGPU_MEM_LIMIT_MB > VGPU_MEM_LIMIT > CUDA_DEVICE_MEMORY_LIMIT; per-device overrides */
static int case_precedence_all(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 1024ULL * MIB);
    CHECK_EQ(1, fn(1), 1024ULL * MIB);
    CHECK_EQ(2, fn(2), 3ULL * GIB);
    CHECK_EQ(5, fn(5), 1024ULL * MIB);
    CHECK_EQ(-1, fn(-1), 1024ULL * MIB);
    return 0;
}

static int case_precedence_vgpu_over_cuda(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 4ULL * GIB);
    CHECK_EQ(7, fn(7), 4ULL * GIB);
    return 0;
}

static int case_precedence_cuda_global(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 8ULL * GIB);
    CHECK_EQ(15, fn(15), 8ULL * GIB);
    return 0;
}

/* e) Suffixes, fractional values, whitespace */
struct expectation {
    int dev;
    uint64_t bytes;
};

static int case_check_expectations(limit_fn_t fn, void *ctx) {
    const struct expectation *exps = (const struct expectation *)ctx;
    for (size_t i = 0; exps[i].dev >= -100; i++) {
        CHECK_EQ(exps[i].dev, fn(exps[i].dev), exps[i].bytes);
    }
    return 0;
}

static int case_dev0_expect(limit_fn_t fn, void *ctx) {
    uint64_t exp = *(const uint64_t *)ctx;
    CHECK_EQ(0, fn(0), exp);
    CHECK_EQ(1, fn(1), 0);
    return 0;
}

static int case_global_expect(limit_fn_t fn, void *ctx) {
    uint64_t exp = *(const uint64_t *)ctx;
    CHECK_EQ(0, fn(0), exp);
    CHECK_EQ(5, fn(5), exp);
    CHECK_EQ(-1, fn(-1), exp);
    return 0;
}

static int case_dev1_fallback_global(limit_fn_t fn, void *ctx) {
    (void)ctx;
    CHECK_EQ(0, fn(0), 6ULL * GIB);
    CHECK_EQ(1, fn(1), 6ULL * GIB);
    return 0;
}

/* g) Thread safety */
struct thread_arg {
    limit_fn_t fn;
    pthread_barrier_t *barrier;
    int tid;
    int failed;
};

static uint64_t expected_mt_limit(int d) {
    switch (d) {
    case 0: return 4ULL * GIB;
    case 3: return 2ULL * GIB;
    case 15: return 16ULL * GIB;
    default: return 10ULL * GIB; /* includes -1, 7 (invalid), 16 */
    }
}

static void *mt_worker(void *p) {
    struct thread_arg *arg = (struct thread_arg *)p;
    pthread_barrier_wait(arg->barrier);
    for (int iter = 0; iter < 1000; iter++) {
        for (int d = -1; d <= MAXDEV; d++) {
            uint64_t got = arg->fn(d);
            uint64_t exp = expected_mt_limit(d);
            if (got != exp) {
                fprintf(stderr, "  thread %d iter %d dev %d: got=%llu exp=%llu\n",
                        arg->tid, iter, d, (unsigned long long)got, (unsigned long long)exp);
                arg->failed = 1;
                return NULL;
            }
        }
    }
    return NULL;
}

static int case_thread_safety(limit_fn_t fn, void *ctx) {
    (void)ctx;
    enum { NTHREADS = 8 };
    pthread_t th[NTHREADS];
    struct thread_arg args[NTHREADS];
    pthread_barrier_t barrier;
    if (pthread_barrier_init(&barrier, NULL, NTHREADS) != 0) {
        fprintf(stderr, "  pthread_barrier_init failed\n");
        return 1;
    }
    for (int i = 0; i < NTHREADS; i++) {
        args[i] = (struct thread_arg){.fn = fn, .barrier = &barrier, .tid = i, .failed = 0};
        if (pthread_create(&th[i], NULL, mt_worker, &args[i]) != 0) {
            fprintf(stderr, "  pthread_create(%d) failed\n", i);
            pthread_barrier_destroy(&barrier);
            return 1;
        }
    }
    int failed = 0;
    for (int i = 0; i < NTHREADS; i++) {
        pthread_join(th[i], NULL);
        if (args[i].failed) failed = 1;
    }
    pthread_barrier_destroy(&barrier);
    return failed;
}

int main(int argc, char **argv) {
    if (argc > 1 && argv[1][0] != '\0') {
        g_so_path = argv[1];
    }

    /* a) All 16 ordinals + _16 ignored */
    {
        char keys[17][40];
        char vals[17][32];
        struct kv envs[18];
        for (int d = 0; d < MAXDEV; d++) {
            snprintf(keys[d], sizeof keys[d], "CUDA_DEVICE_MEMORY_LIMIT_%d", d);
            snprintf(vals[d], sizeof vals[d], "%dm", (d + 1) * 256);
            envs[d] = (struct kv){keys[d], vals[d]};
        }
        snprintf(keys[16], sizeof keys[16], "CUDA_DEVICE_MEMORY_LIMIT_16");
        snprintf(vals[16], sizeof vals[16], "999g");
        envs[16] = (struct kv){keys[16], vals[16]};
        envs[17] = (struct kv){NULL, NULL};
        run_case("all_16_ordinals", envs, case_all_16_ordinals);
    }

    /* b) Out-of-range ordinals */
    {
        const struct kv envs1[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT_0", "4g"},
            {NULL, NULL},
        };
        run_case("oor_no_global", envs1, case_oor_no_global);

        const struct kv envs2[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT", "8g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_0", "4g"},
            {NULL, NULL},
        };
        run_case("oor_with_global", envs2, case_oor_with_global);
    }

    /* c) Device-0 isolation & Device-3 isolation */
    {
        const struct kv envs1[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT_0", "4g"},
            {NULL, NULL},
        };
        run_case("dev0_isolation", envs1, case_dev0_isolation);

        const struct kv envs2[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT_3", "2g"},
            {NULL, NULL},
        };
        run_case("dev3_isolation", envs2, case_dev3_isolation);
    }

    /* d) Precedence */
    {
        const struct kv envs1[] = {
            {"VGPU_MEM_LIMIT_MB", "1024"},
            {"VGPU_MEM_LIMIT", "4g"},
            {"CUDA_DEVICE_MEMORY_LIMIT", "8g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_2", "3g"},
            {NULL, NULL},
        };
        run_case("precedence_all", envs1, case_precedence_all);

        const struct kv envs2[] = {
            {"VGPU_MEM_LIMIT", "4g"},
            {"CUDA_DEVICE_MEMORY_LIMIT", "8g"},
            {NULL, NULL},
        };
        run_case("precedence_vgpu_over_cuda", envs2, case_precedence_vgpu_over_cuda);

        const struct kv envs3[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT", "8g"},
            {NULL, NULL},
        };
        run_case("precedence_cuda_global", envs3, case_precedence_cuda_global);
    }

    /* e) Suffixes, fractional, whitespace */
    {
        const struct kv envs1[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT_0", "1048576"},
            {"CUDA_DEVICE_MEMORY_LIMIT_1", "2048b"},
            {"CUDA_DEVICE_MEMORY_LIMIT_2", "4096B"},
            {"CUDA_DEVICE_MEMORY_LIMIT_3", "16k"},
            {"CUDA_DEVICE_MEMORY_LIMIT_4", "32K"},
            {"CUDA_DEVICE_MEMORY_LIMIT_5", "64kb"},
            {"CUDA_DEVICE_MEMORY_LIMIT_6", "128KB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_7", "256ki"},
            {"CUDA_DEVICE_MEMORY_LIMIT_8", "512KiB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_9", "3m"},
            {"CUDA_DEVICE_MEMORY_LIMIT_10", "5MB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_11", "7mi"},
            {"CUDA_DEVICE_MEMORY_LIMIT_12", "9MiB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_13", "2g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_14", "3GB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_15", "4GiB"},
            {NULL, NULL},
        };
        const struct expectation exps1[] = {
            {0, 1048576ULL},
            {1, 2048ULL},
            {2, 4096ULL},
            {3, 16ULL * KIB},
            {4, 32ULL * KIB},
            {5, 64ULL * KIB},
            {6, 128ULL * KIB},
            {7, 256ULL * KIB},
            {8, 512ULL * KIB},
            {9, 3ULL * MIB},
            {10, 5ULL * MIB},
            {11, 7ULL * MIB},
            {12, 9ULL * MIB},
            {13, 2ULL * GIB},
            {14, 3ULL * GIB},
            {15, 4ULL * GIB},
            {-999, 0},
        };
        run_case_ctx("suffixes_bytes_k_m_g", envs1, case_check_expectations, (void *)exps1);

        const struct kv envs2[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT_0", "1t"},
            {"CUDA_DEVICE_MEMORY_LIMIT_1", "2T"},
            {"CUDA_DEVICE_MEMORY_LIMIT_2", "3tb"},
            {"CUDA_DEVICE_MEMORY_LIMIT_3", "4TB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_4", "5ti"},
            {"CUDA_DEVICE_MEMORY_LIMIT_5", "6TiB"},
            {"CUDA_DEVICE_MEMORY_LIMIT_6", "1.5g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_7", "0.5m"},
            {"CUDA_DEVICE_MEMORY_LIMIT_8", "2.25g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_9", "  4g  "},
            {"CUDA_DEVICE_MEMORY_LIMIT_10", "\t512MiB\n"},
            {"CUDA_DEVICE_MEMORY_LIMIT_11", " 8gi "},
            {NULL, NULL},
        };
        const struct expectation exps2[] = {
            {0, 1ULL * TIB},
            {1, 2ULL * TIB},
            {2, 3ULL * TIB},
            {3, 4ULL * TIB},
            {4, 5ULL * TIB},
            {5, 6ULL * TIB},
            {6, 1536ULL * MIB},
            {7, 512ULL * KIB},
            {8, 2304ULL * MIB},
            {9, 4ULL * GIB},
            {10, 512ULL * MIB},
            {11, 8ULL * GIB},
            {-999, 0},
        };
        run_case_ctx("suffixes_t_fractional_ws", envs2, case_check_expectations, (void *)exps2);

        const struct kv envs3[] = {
            {"VGPU_MEM_LIMIT_MB", "  2048 \t"},
            {NULL, NULL},
        };
        uint64_t exp3 = 2048ULL * MIB;
        run_case_ctx("vgpu_mem_limit_mb_ws", envs3, case_global_expect, &exp3);

        const struct kv envs4[] = {
            {"VGPU_MEM_LIMIT_MB", "1.5"},
            {NULL, NULL},
        };
        uint64_t exp4 = 1536ULL * KIB;
        run_case_ctx("vgpu_mem_limit_mb_fractional", envs4, case_global_expect, &exp4);
    }

    /* f) Invalid / edge values */
    {
        const char *invalid_vals[] = {
            "", "   ", "0", "-4g", "-512", "inf", "-inf", "nan",
            "1e30g", "999999999999t", "12foo", "12mx", "12g extra",
            "abc", "12 g", "12bb", "12kbi", "18446744073709551616",
        };
        uint64_t zero = 0;
        for (size_t i = 0; i < sizeof invalid_vals / sizeof invalid_vals[0]; i++) {
            char label[64];
            snprintf(label, sizeof label, "invalid_dev0_%zu", i);
            const struct kv envs[] = {
                {"CUDA_DEVICE_MEMORY_LIMIT_0", invalid_vals[i]},
                {NULL, NULL},
            };
            run_case_ctx(label, envs, case_dev0_expect, &zero);
        }

        const char *invalid_mb_vals[] = {
            "", "   ", "0", "-512", "abc", "nan", "inf", "-inf",
            "1e400", "1024m", "1024 extra", "1e20",
        };
        uint64_t exp_3g = 3ULL * GIB;
        for (size_t i = 0; i < sizeof invalid_mb_vals / sizeof invalid_mb_vals[0]; i++) {
            char label[64];
            snprintf(label, sizeof label, "invalid_mb_fallback_vgpu_%zu", i);
            const struct kv envs[] = {
                {"VGPU_MEM_LIMIT_MB", invalid_mb_vals[i]},
                {"VGPU_MEM_LIMIT", "3g"},
                {"CUDA_DEVICE_MEMORY_LIMIT", "5g"},
                {NULL, NULL},
            };
            run_case_ctx(label, envs, case_global_expect, &exp_3g);
        }

        const struct kv envs_fb_cuda[] = {
            {"VGPU_MEM_LIMIT_MB", "-10"},
            {"VGPU_MEM_LIMIT", "bogus"},
            {"CUDA_DEVICE_MEMORY_LIMIT", "5g"},
            {NULL, NULL},
        };
        uint64_t exp_5g = 5ULL * GIB;
        run_case_ctx("invalid_mb_and_vgpu_fallback_cuda", envs_fb_cuda, case_global_expect, &exp_5g);

        const struct kv envs_dev1_fb[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT", "6g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_1", "12foo"},
            {NULL, NULL},
        };
        run_case("invalid_dev1_fallback_global", envs_dev1_fb, case_dev1_fallback_global);
    }

    /* g) Thread safety */
    {
        const struct kv envs[] = {
            {"CUDA_DEVICE_MEMORY_LIMIT", "10g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_0", "4g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_3", "2g"},
            {"CUDA_DEVICE_MEMORY_LIMIT_7", "invalid"},
            {"CUDA_DEVICE_MEMORY_LIMIT_15", "16g"},
            {NULL, NULL},
        };
        run_case("thread_safety_8_pthreads", envs, case_thread_safety);
    }

    printf("test_env_limits: %d passed, %d failed\n", g_pass, g_fail);
    return g_fail == 0 ? 0 : 1;
}
