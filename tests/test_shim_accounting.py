"""libopenvgpu.so accounting against a tiny fake libcuda.so.1, so it runs on CPU-only CI.

Each case is a way the real driver frees or places memory that the shim used to miss.
"""
from __future__ import annotations

import os
import platform
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CAP_MIB = 1024

FAKE_CUDA = r"""
#include <stddef.h>
typedef unsigned long long P;
static P next = 1ULL << 32;
static P take(size_t n) { return __atomic_fetch_add(&next, n + 4096, __ATOMIC_RELAXED); }
int cuCtxGetDevice(int *d) { *d = 0; return 0; }
int cuMemGetInfo_v2(size_t *free, size_t *total) { *free = *total = 4ULL << 30; return 0; }
int cuMemAlloc_v2(P *p, size_t n) { *p = take(n); return 0; }
int cuMemFree_v2(P p) { return 0; }
int cuMemCreate(P *h, size_t n, const void *prop, P flags) { *h = take(0); return 0; }
int cuMemRelease(P h) { return 0; }
int cuMemMap(P p, size_t n, size_t off, P h, P flags) { return 0; }
int cuMemUnmap(P p, size_t n) { return 0; }
int cuDevicePrimaryCtxReset_v2(int dev) { return 0; }
"""

FAKE_NVML = r"""
typedef struct { unsigned long long total, free, used; } Memory;
typedef struct { unsigned int version; unsigned long long total, reserved, free, used; } MemoryV2;
int nvmlDeviceGetIndex(void *dev, unsigned *index) { *index = 0; return 0; }
int nvmlDeviceGetMemoryInfo(void *dev, Memory *mem) {
    *mem = (Memory){4ULL << 30, 4ULL << 30, 0};
    return 0;
}
int nvmlDeviceGetMemoryInfo_v2(void *dev, MemoryV2 *mem) {
    *mem = (MemoryV2){mem->version, 4ULL << 30, 0, 4ULL << 30, 0};
    return 0;
}
"""


DRIVER = r"""
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
typedef unsigned long long P;
#define MIB (1ULL << 20)
static void *lib;
#define F(name, ...) ((int (*)(__VA_ARGS__))dlsym(lib, name))
static int alloc(P *p, size_t n) { return F("cuMemAlloc_v2", P *, size_t)(p, n); }
static int fits(size_t n) { P p; return alloc(&p, n) == 0; }
static pthread_barrier_t start;
static int thread_admitted;
static void *worker(void *arg) {
    pthread_barrier_wait(&start);
    for (int k = 0; k < 32; k++)               /* small steps: many check-then-add windows */
        if (fits(8 * MIB)) __atomic_fetch_add(&thread_admitted, 1, __ATOMIC_SEQ_CST);
    return arg;
}

typedef struct { P total, free, used; } Memory;
typedef struct { unsigned int version; P total, reserved, free, used; } MemoryV2;

static int check_report(void *nvml, size_t expected_used) {
    size_t total = 0, free = 0;
    Memory mem = {0};
    MemoryV2 mem_v2 = {.version = sizeof(MemoryV2) | (2U << 24)};
    int (*get_nvml)(void *, Memory *) = dlsym(nvml, "nvmlDeviceGetMemoryInfo");
    int (*get_nvml_v2)(void *, MemoryV2 *) = dlsym(nvml, "nvmlDeviceGetMemoryInfo_v2");
    int ret = 0;
    if (F("cuMemGetInfo_v2", size_t *, size_t *)(&free, &total) ||
        total != 1024 * MIB || free != total - expected_used) {
        fprintf(stderr, "CUDA: total=%zu free=%zu, expected used=%zu bytes\n", total, free, expected_used);
        ret = 1;
    }
    if (get_nvml(NULL, &mem) || mem.total != 1024 * MIB ||
        mem.free != mem.total - expected_used || mem.used != expected_used) {
        fprintf(stderr, "NVML v1: used=%llu, expected used=%zu bytes\n", mem.used, expected_used);
        ret = 1;
    }
    if (get_nvml_v2(NULL, &mem_v2) || mem_v2.total != 1024 * MIB ||
        mem_v2.free != mem_v2.total - expected_used || mem_v2.used != expected_used) {
        fprintf(stderr, "NVML v2: used=%llu, expected used=%zu bytes\n", mem_v2.used, expected_used);
        ret = 1;
    }
    return ret;
}

static int check_after_sigkill(void) {
    void *nvml = dlopen("libnvidia-ml.so.1", RTLD_NOW);
    int ready[2];
    if (!nvml || socketpair(AF_UNIX, SOCK_STREAM, 0, ready)) return 2;
    pid_t child = fork();
    if (child < 0) return 2;
    if (!child) {
        close(ready[0]);
        if (!fits(768 * MIB) || write(ready[1], "1", 1) != 1) _exit(2);
        char byte;
        /* EOF also lets the child exit if the reporting process fails. */
        _exit(read(ready[1], &byte, 1) < 0 ? 2 : 0);
    }
    close(ready[1]);
    char byte;
    int result = read(ready[0], &byte, 1) == 1 ? check_report(nvml, 832 * MIB) : 2;
    int killed = kill(child, SIGKILL);
    close(ready[0]);
    if (killed) return 2;
    int status;
    if (waitpid(child, &status, 0) != child || !WIFSIGNALED(status) || WTERMSIG(status) != SIGKILL) return 2;

    /* Query first, before any allocation can clean the shared ledger. */
    return result | check_report(nvml, 64 * MIB);
}

/* A child that takes 768 MiB and is still running when this returns. */
static pid_t holder(void) {
    int ready[2];
    if (pipe(ready)) return -1;
    pid_t child = fork();
    if (!child) {
        if (!fits(768 * MIB) || write(ready[1], "1", 1) != 1) _exit(2);
        for (;;) pause();
    }
    close(ready[1]);
    char byte;
    int ok = child > 0 && read(ready[0], &byte, 1) == 1;
    close(ready[0]);
    return ok ? child : -1;
}

/* The worker is dead but its parent has not waited for it, so kill() still finds its PID. */
static int check_unreaped(void) {
    void *nvml = dlopen("libnvidia-ml.so.1", RTLD_NOW);
    pid_t child = holder();
    siginfo_t info;
    if (!nvml || child < 0 || check_report(nvml, 768 * MIB)) return 2;
    if (kill(child, SIGKILL) || waitid(P_PID, child, &info, WEXITED | WNOWAIT)) return 2;
    int result = check_report(nvml, 0);
    if (!fits(1024 * MIB)) {
        fprintf(stderr, "a full-cap allocation was refused\n");
        result = 1;
    }
    waitpid(child, NULL, 0);
    return result;
}

/* Threads can still allocate while their process exits, so its slot must not go to another process before it
 * is gone. The memory comes back all the same. */
static int check_exit(void) {
    pid_t child = fork();
    if (!child) exit(!fits(768 * MIB));
    siginfo_t info;
    if (child < 0 || waitid(P_PID, child, &info, WEXITED | WNOWAIT) || info.si_status) return 2;
    int fd = open(getenv("VGPU_SHARED"), O_RDWR);
    int *slot_pid = mmap(NULL, 4096, PROT_READ, MAP_SHARED, fd, 0);
    if (slot_pid == MAP_FAILED) return 2;
    int result = 0;
    if (slot_pid[4] != child) {
        fprintf(stderr, "the slot was given up before the process was gone\n");
        result = 1;
    }
    if (!fits(1024 * MIB)) {
        fprintf(stderr, "a full-cap allocation was refused\n");
        result = 1;
    }
    waitpid(child, NULL, 0);
    return result;
}

/* The worker is dead and a live process now has its slot. Either an unrelated process was given its PID, or
 * one with a shim that does not write the tag took the slot over. Only the second still holds the memory. */
static int check_new_owner(int same_pid) {
    void *nvml = dlopen("libnvidia-ml.so.1", RTLD_NOW);
    pid_t worker_pid = holder();
    if (!nvml || worker_pid < 0) return 2;
    struct { int pid; unsigned tag; P used[16]; } *slot;   /* the ledger's slots follow a 16-byte header */
    int fd = open(getenv("VGPU_SHARED"), O_RDWR);
    char *base = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (base == MAP_FAILED) return 2;
    slot = (void *)(base + 16);
    if (slot->pid != worker_pid || slot->used[0] != 768 * MIB) return 2;
    kill(worker_pid, SIGKILL);
    waitpid(worker_pid, NULL, 0);
    usleep(50000);                               /* start times count in 10 ms ticks */
    pid_t other = fork();
    if (!other) for (;;) pause();
    slot->pid = other;
    if (same_pid) slot->tag = (slot->tag & ~(0x3ffu << 20)) | (other & 0x3ff) << 20;
    int result = check_report(nvml, same_pid ? 0 : 768 * MIB);
    if (fits(1024 * MIB) != same_pid) {
        fprintf(stderr, "a full-cap allocation was %s\n", same_pid ? "refused" : "allowed");
        result = 1;
    }
    kill(other, SIGKILL);
    waitpid(other, NULL, 0);
    return result;
}

/* Containers can share the ledger but not their PIDs. The owner's PID then means nothing here: it can be
 * free, another process, or even our own. The owner is alive, so its memory stays charged. */
static int check_other_pid_namespace(void) {
    pid_t owner = holder(), dead = fork(), other;
    if (!dead) _exit(0);
    waitpid(dead, NULL, 0);
    usleep(50000);
    if (!(other = fork())) for (;;) pause();
    int fd = open(getenv("VGPU_SHARED"), O_RDWR), result = 0;
    int *slot_pid = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (owner < 0 || slot_pid == MAP_FAILED || slot_pid[4] != owner) return 2;
    int pids[] = {dead, other, getpid()};
    for (int i = 0; i < 3; i++) {
        slot_pid[4] = pids[i];
        pid_t child = fork();                    /* a process with no slot of its own yet */
        if (!child) {
            if (i == 2) slot_pid[4] = getpid();
            _exit(fits(512 * MIB));
        }
        int status;
        waitpid(child, &status, 0);
        if (status) {
            fprintf(stderr, "case %d: the owner's memory was given away\n", i);
            result = 1;
        }
    }
    kill(owner, SIGKILL);
    waitpid(owner, NULL, 0);
    if (!fits(1024 * MIB)) {
        fprintf(stderr, "the memory did not come back after the owner died\n");
        result = 1;
    }
    kill(other, SIGKILL);
    waitpid(other, NULL, 0);
    return result;
}

/* A live worker keeps its memory charged, also when its main thread has exited. */
static void *hold_forever(void *arg) { for (;;) pause(); return arg; }
static int check_live_owner(void) {
    int ready[2];
    if (pipe(ready)) return 2;
    pid_t child = fork();
    if (!child) {
        pthread_t t;
        if (!fits(768 * MIB) || pthread_create(&t, NULL, hold_forever, NULL)) _exit(2);
        if (write(ready[1], "1", 1) != 1) _exit(2);
        pthread_exit(NULL);
    }
    char byte;
    if (child < 0 || read(ready[0], &byte, 1) != 1) return 2;
    usleep(100000);
    int result = fits(512 * MIB) || !fits(256 * MIB);
    kill(child, SIGKILL);
    waitpid(child, NULL, 0);
    return result;
}

int main(int argc, char **argv) {
    lib = dlopen("libcuda.so.1", RTLD_NOW);
    pthread_barrier_init(&start, NULL, 16);
    P p, h;
    if (!strcmp(argv[1], "sigkill")) return check_after_sigkill();
    if (!strcmp(argv[1], "unreaped")) return check_unreaped();
    if (!strcmp(argv[1], "exit")) return check_exit();
    if (!strcmp(argv[1], "pid-reuse")) return check_new_owner(1);
    if (!strcmp(argv[1], "old-shim")) return check_new_owner(0);
    if (!strcmp(argv[1], "other-namespace")) return check_other_pid_namespace();
    if (!strcmp(argv[1], "live-owner")) return check_live_owner();
    if (!strcmp(argv[1], "reset")) {             /* the reset frees cuMemAlloc memory, not VMM handles */
        alloc(&p, 512 * MIB);
        F("cuMemCreate", P *, size_t, const void *, P)(&h, 512 * MIB, NULL, 0);
        F("cuDevicePrimaryCtxReset_v2", int)(0);
        return !(fits(512 * MIB) && !fits(64 * MIB));
    }
    if (!strcmp(argv[1], "unmap")) {             /* one unmap of four adjacent 256 MiB mappings */
        P va = 1ULL << 40;
        for (int i = 0; i < 4; i++) {
            F("cuMemCreate", P *, size_t, const void *, P)(&h, 256 * MIB, NULL, 0);
            F("cuMemMap", P, size_t, size_t, P, P)(va + i * 256 * MIB, 256 * MIB, 0, h, 0);
            F("cuMemRelease", P)(h);
        }
        F("cuMemUnmap", P, size_t)(va, 1024 * MIB);
        return !fits(1024 * MIB);
    }
    if (!strcmp(argv[1], "host")) {              /* CUmemAllocationProp with location.type = HOST */
        int prop[8] = {1, 0, 2, 0};
        F("cuMemCreate", P *, size_t, const void *, P)(&h, 1024 * MIB, prop, 0);
        return !fits(1024 * MIB);
    }
    if (!strcmp(argv[1], "unmap-gap")) {         /* host mapping between device mappings, one unmap */
        P va = 1ULL << 40;
        int host[8] = {1, 0, 2, 0};
        for (int i = 0; i < 4; i++) {
            F("cuMemCreate", P *, size_t, const void *, P)(&h, 256 * MIB, i == 1 ? host : NULL, 0);
            F("cuMemMap", P, size_t, size_t, P, P)(va + i * 256 * MIB, 256 * MIB, 0, h, 0);
            F("cuMemRelease", P)(h);
        }
        F("cuMemUnmap", P, size_t)(va, 1024 * MIB);
        return !fits(1024 * MIB);
    }
    if (!strcmp(argv[1], "threads")) {           /* 16 threads race for 8 MiB steps */
        pthread_t t[16];
        for (int i = 0; i < 16; i++) pthread_create(&t[i], NULL, worker, NULL);
        for (int i = 0; i < 16; i++) pthread_join(t[i], NULL);
        printf("%d\n", thread_admitted * 8);
        return thread_admitted * 8 != 1024;     /* not over the cap, and nothing refused that fits */
    }
    if (!strcmp(argv[1], "churn")) {             /* workers allocate and free near the cap, and the first 4 are killed */
        struct { P held; } *all = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
        int *over = (int *)(all + 1), *stop = over + 1;
        pid_t w[16];
        for (int i = 0; i < 16; i++)
            if (!(w[i] = fork())) {
                for (unsigned k = i; !__atomic_load_n(stop, __ATOMIC_SEQ_CST); k++) {
                    size_t n = (64 + k * 37 % 5 * 64) * MIB;
                    if (alloc(&p, n)) continue;
                    if (i >= 4) {                /* counted inside the charge, and only by workers nobody kills */
                        if (__atomic_add_fetch(&all->held, n, __ATOMIC_SEQ_CST) > 1024 * MIB) *over = 1;
                        __atomic_sub_fetch(&all->held, n, __ATOMIC_SEQ_CST);
                    }
                    F("cuMemFree_v2", P)(p);
                }
                _exit(0);
            }
        usleep(100000);
        for (int i = 0; i < 4; i++) { kill(w[i], SIGKILL); usleep(2000); }
        usleep(20000);
        __atomic_store_n(stop, 1, __ATOMIC_SEQ_CST);
        while (wait(NULL) > 0) {}
        if (*over) fprintf(stderr, "over the cap\n");
        return *over || !fits(1024 * MIB);
    }
    if (!strcmp(argv[1], "fork")) {              /* 16 forked workers race for 64 MiB steps */
        pthread_barrier_t *b = mmap(NULL, 4096, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
        int *admitted = (int *)(b + 1);
        pthread_barrierattr_t at;
        pthread_barrierattr_init(&at);
        pthread_barrierattr_setpshared(&at, PTHREAD_PROCESS_SHARED);
        pthread_barrier_init(b, &at, 16);
        for (int i = 0; i < 16; i++)
            if (!fork()) {
                pthread_barrier_wait(b);
                for (int k = 0; k < 4; k++)
                    if (fits(64 * MIB)) __atomic_fetch_add(admitted, 1, __ATOMIC_SEQ_CST);
                pthread_barrier_wait(b);
                _exit(0);
            }
        while (wait(NULL) > 0) {}
        printf("%d\n", *admitted * 64);
        return *admitted * 64 != 1024;
    }
    return 2;
}
"""


@unittest.skipUnless(platform.system() == "Linux", "LD_PRELOAD shim runs on Linux")
class TestShimAccounting(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        d = Path(cls.tmp.name)
        (d / "fake.c").write_text(FAKE_CUDA)
        (d / "fake_nvml.c").write_text(FAKE_NVML)
        (d / "driver.c").write_text(DRIVER)
        shim = Path(os.environ.get("OPENVGPU_SHIM", d / "libopenvgpu.so"))
        if "OPENVGPU_SHIM" not in os.environ:
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(d)], check=True, capture_output=True)
        subprocess.run(["gcc", "-shared", "-fPIC", "-o", str(d / "libcuda.so.1"), str(d / "fake.c")], check=True)
        subprocess.run(
            ["gcc", "-shared", "-fPIC", "-o", str(d / "libnvidia-ml.so.1"), str(d / "fake_nvml.c")],
            check=True,
        )
        subprocess.run(["gcc", "-o", str(d / "driver"), str(d / "driver.c"), "-ldl", "-lpthread"], check=True)
        cls.env = {**os.environ, "LD_PRELOAD": str(shim), "LD_LIBRARY_PATH": str(d), "VGPU_MEM_LIMIT_MB": str(CAP_MIB)}
        cls.driver = str(d / "driver")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def run_case(self, case: str, **env: str) -> subprocess.CompletedProcess:
        return subprocess.run([self.driver, case], env={**self.env, **env}, capture_output=True, text=True, timeout=60)

    def test_freed_memory_returns_to_the_cap(self) -> None:
        for case in ("reset", "unmap", "unmap-gap", "host"):
            with self.subTest(case=case):
                self.assertEqual(self.run_case(case).returncode, 0, f"{case}: a full-cap allocation was refused afterwards")

    def test_shared_memory_reports_recover_after_sigkill(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            result = self.run_case("sigkill", VGPU_SHARED=str(Path(td) / "cap"), VGPU_RESERVE="64m")
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_shared_cap_drops_only_owners_that_are_gone(self) -> None:
        for case in ("unreaped", "exit", "pid-reuse", "old-shim", "live-owner", "other-namespace"):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as td:
                result = self.run_case(case, VGPU_SHARED=str(Path(td) / "cap"))
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_shared_cap_holds_across_threads_and_forked_workers(self) -> None:
        for case in ("threads", "fork", "churn"):
            for _ in range(30):
                with self.subTest(case=case), tempfile.TemporaryDirectory() as td:
                    result = self.run_case(case, VGPU_SHARED=str(Path(td) / "cap"))
                    self.assertEqual(result.returncode, 0, f"{case}: admitted {result.stdout.strip()} MiB {result.stderr}")


if __name__ == "__main__":
    unittest.main()
