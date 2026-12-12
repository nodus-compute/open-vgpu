/* SPDX-License-Identifier: Apache-2.0 */
/*
 * test_pulse_bridge.c — Conformance, concurrency, PROT_READ security,
 * POSIX SHM fallback, and read-latency microbenchmark for nodus_os_bridge.
 */
#define _GNU_SOURCE
#include "nodus_os_bridge.h"

#include <assert.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static uint64_t now_ns(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

/* Test 1: Missing /sys/fs/bpf/... cleanly falls back to POSIX SHM */
static void test_bpf_to_shm_fallback(void)
{
    char shm_name[64];
    snprintf(shm_name, sizeof(shm_name), "/nodus_os_test_fb_%d", (int)getpid());

    nodus_os_pulse_handle_t *h = NULL;
    nodus_os_status_t st = nodus_os_pulse_open(
        "/sys/fs/bpf/nodus/nonexistent_test_map_999",
        shm_name, 2, 1, &h);
    assert(st == NODUS_OS_OK);
    assert(h != NULL);
    assert(nodus_os_pulse_backend(h) == NODUS_OS_BACKEND_POSIX_SHM);
    assert(nodus_os_pulse_is_kernel_backed(h) == 0);

    st = nodus_os_pulse_publish_shm(h, 1, 0, 1200, 0, 5000, 20000);
    assert(st == NODUS_OS_OK);

    nodus_os_pulse_snapshot_t snap;
    st = nodus_os_pulse_read(h, &snap);
    assert(st == NODUS_OS_OK);
    assert(snap.valid == 1U);
    assert(snap.phase == NODUS_OS_PHASE_PREFILL);
    assert(snap.prefill_active == 1U);
    assert(snap.ttft_ewma_us == 1200U);
    assert(snap.tpot_slo_us == 20000U);
    assert(nodus_os_should_throttle_best_effort(&snap, 1, 1) == 1);

    /* Switch to decode within SLO -> no throttle */
    st = nodus_os_pulse_publish_shm(h, 0, 3, 0, 14000, 5000, 20000);
    assert(st == NODUS_OS_OK);
    st = nodus_os_pulse_read(h, &snap);
    assert(st == NODUS_OS_OK);
    assert(snap.phase == NODUS_OS_PHASE_DECODE);
    assert(snap.tpot_ewma_us == 14000U);
    assert(nodus_os_should_throttle_best_effort(&snap, 1, 1) == 0);

    /* Push TPOT above SLO -> throttle! */
    st = nodus_os_pulse_publish_shm(h, 0, 3, 0, 60000, 5000, 20000);
    assert(st == NODUS_OS_OK);
    st = nodus_os_pulse_read(h, &snap);
    assert(st == NODUS_OS_OK);
    assert(snap.tpot_ewma_us > snap.tpot_slo_us);
    assert(nodus_os_should_throttle_best_effort(&snap, 1, 1) == 1);

    nodus_os_pulse_close(h, 1);
    printf("PASS: test_bpf_to_shm_fallback\n");
}

/* Test 2: Read-only mmap rejects writes via API AND triggers SIGSEGV on raw tenant write */
static void test_readonly_enforcement_and_hw_fence_fields(void)
{
    char tmpl[] = "/tmp/nodus_pulse_ro_XXXXXX";
    int fd = mkstemp(tmpl);
    assert(fd >= 0);

    size_t sz = NODUS_OS_MAX_GPUS * sizeof(nodus_pulse_line_t);
    assert(ftruncate(fd, (off_t)sz) == 0);

    nodus_pulse_line_t *rw = mmap(NULL, sz, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    assert(rw != MAP_FAILED);
    memset(rw, 0, sz);

    /* Simulate kernel nodus_pulse_kern writing GPU 1 hardware fence telemetry */
    rw[1].seq = 42ULL;
    rw[1].magic = NODUS_PULSE_MAGIC;
    rw[1].version = NODUS_PULSE_ABI_VERSION;
    rw[1].prefill_active = 0U;
    rw[1].decode_active = 2U;
    rw[1].tpot_ewma_us = 18500U;
    rw[1].tpot_slo_us = 25000U;
    rw[1].last_update_ns = 123456789ULL;
    rw[1].reserved[NODUS_PULSE_RSVD_SOURCE_FLAGS] =
        NODUS_PULSE_SRC_KERNEL_BPF | NODUS_PULSE_SRC_DMA_FENCE;
    rw[1].reserved[NODUS_PULSE_RSVD_INFLIGHT_FENCES] = 7U;
    rw[1].reserved[NODUS_PULSE_RSVD_FENCE_EWMA_US] = 410U;
    rw[1].reserved[NODUS_PULSE_RSVD_FENCE_DONE_LO] = 0x12345678U;
    rw[1].reserved[NODUS_PULSE_RSVD_FENCE_DONE_HI] = 0x00000001U;
    rw[1].reserved[NODUS_PULSE_RSVD_GPU_ID] = 1U;

    char url[128];
    snprintf(url, sizeof(url), "file://%s", tmpl);

    nodus_os_pulse_handle_t *ro = NULL;
    assert(nodus_os_pulse_open(url, NULL, 1, 0, &ro) == NODUS_OS_OK);
    assert(nodus_os_pulse_backend(ro) == NODUS_OS_BACKEND_FILE_MMAP);

    /* API must refuse publishing on read-only mapping */
    assert(nodus_os_pulse_publish_shm(ro, 1, 0, 0, 0, 0, 0) == NODUS_OS_ERR_PERM);

    nodus_os_pulse_snapshot_t snap;
    assert(nodus_os_pulse_read(ro, &snap) == NODUS_OS_OK);
    assert(snap.valid == 1U);
    assert(snap.seq == 42ULL);
    assert(snap.inflight_fences == 7U);
    assert(snap.fence_ewma_us == 410U);
    assert(snap.fences_completed == 0x112345678ULL);
    assert((snap.source_flags & NODUS_PULSE_SRC_DMA_FENCE) != 0U);
    assert(snap.gpu_id == 1U);

    /* Verify tenant raw write to PROT_READ mapping triggers SIGSEGV */
    pid_t pid = fork();
    assert(pid >= 0);
    if (pid == 0) {
        volatile uint32_t *evil = (volatile uint32_t *)nodus_os_pulse_raw_line(ro);
        *evil = 0xDEADBEEFU; /* Must fault with SIGSEGV */
        _exit(0);
    }
    int status = 0;
    assert(waitpid(pid, &status, 0) == pid);
    assert(WIFSIGNALED(status) && WTERMSIG(status) == SIGSEGV);

    /* Microbenchmark read latency on PROT_READ mapping */
    const int iters = 1000000;
    uint64_t t0 = now_ns();
    uint64_t acc = 0;
    for (int i = 0; i < iters; ++i) {
        nodus_os_pulse_read(ro, &snap);
        acc += snap.seq;
    }
    uint64_t elapsed = now_ns() - t0;
    double ns_per_read = (double)elapsed / (double)iters;
    assert(acc == (uint64_t)iters * 42ULL);
    printf("PASS: test_readonly_enforcement_and_hw_fence_fields (read_latency=%.2f ns/op)\n",
           ns_per_read);

    nodus_os_pulse_close(ro, 0);
    munmap(rw, sz);
    close(fd);
    unlink(tmpl);
}

/* Test 3: Multi-threaded seqlock stress test (ASan/UBSan + TSan clean) */
struct stress_ctx {
    nodus_os_pulse_handle_t *writer;
    nodus_os_pulse_handle_t *reader;
    _Atomic int stop;
    _Atomic uint64_t reads_ok;
    _Atomic uint64_t torn_errors;
};

static void *writer_thread(void *arg)
{
    struct stress_ctx *c = (struct stress_ctx *)arg;
    for (uint32_t i = 1; i <= 25000U; ++i) {
        /* Publish invariant: prefill_active == i && decode_active == i * 2 */
        nodus_os_pulse_publish_shm(c->writer, i, i * 2U, 1000U, 2000U, 5000U, 10000U);
    }
    atomic_store_explicit(&c->stop, 1, memory_order_release);
    return NULL;
}

static void *reader_thread(void *arg)
{
    struct stress_ctx *c = (struct stress_ctx *)arg;
    uint64_t last_seq = 0;
    uint64_t local_ok = 0;
    while (!atomic_load_explicit(&c->stop, memory_order_acquire) || local_ok < 10000ULL) {
        nodus_os_pulse_snapshot_t snap;
        if (nodus_os_pulse_read(c->reader, &snap) == NODUS_OS_OK && snap.valid) {
            if (snap.seq < last_seq)
                atomic_fetch_add(&c->torn_errors, 1ULL);
            if (snap.decode_active != snap.prefill_active * 2U)
                atomic_fetch_add(&c->torn_errors, 1ULL);
            last_seq = snap.seq;
            local_ok++;
        }
    }
    atomic_fetch_add(&c->reads_ok, local_ok);
    return NULL;
}

static void test_seqlock_concurrency(void)
{
    char shm_name[64];
    snprintf(shm_name, sizeof(shm_name), "/nodus_os_test_seq_%d", (int)getpid());

    struct stress_ctx ctx;
    memset(&ctx, 0, sizeof(ctx));
    assert(nodus_os_pulse_open(shm_name, NULL, 0, 1, &ctx.writer) == NODUS_OS_OK);
    assert(nodus_os_pulse_open(shm_name, NULL, 0, 0, &ctx.reader) == NODUS_OS_OK);

    pthread_t wt, rt[4];
    assert(pthread_create(&wt, NULL, writer_thread, &ctx) == 0);
    for (int i = 0; i < 4; ++i)
        assert(pthread_create(&rt[i], NULL, reader_thread, &ctx) == 0);

    pthread_join(wt, NULL);
    for (int i = 0; i < 4; ++i)
        pthread_join(rt[i], NULL);

    assert(atomic_load(&ctx.torn_errors) == 0ULL);
    assert(atomic_load(&ctx.reads_ok) >= 40000ULL);
    printf("PASS: test_seqlock_concurrency (reads=%llu, torn=0)\n",
           (unsigned long long)atomic_load(&ctx.reads_ok));

    nodus_os_pulse_close(ctx.reader, 0);
    nodus_os_pulse_close(ctx.writer, 1);
}

static void test_host_probe(void)
{
    nodus_os_host_caps_t caps;
    assert(nodus_os_probe_host(&caps) == NODUS_OS_OK);
    assert(caps.kernel_major >= 4U);
    printf("PASS: test_host_probe (kernel=%u.%u.%u btf=%u lsm=%u scx=%u cap_bpf=%u)\n",
           caps.kernel_major, caps.kernel_minor, caps.kernel_patch,
           caps.has_btf, caps.has_bpf_lsm, caps.has_sched_ext, caps.has_cap_bpf);
}

int main(void)
{
    test_bpf_to_shm_fallback();
    test_readonly_enforcement_and_hw_fence_fields();
    test_seqlock_concurrency();
    test_host_probe();
    return 0;
}
