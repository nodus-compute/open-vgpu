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
int cuMemAlloc_v2(P *p, size_t n) { *p = take(n); return 0; }
int cuMemFree_v2(P p) { return 0; }
int cuMemCreate(P *h, size_t n, const void *prop, P flags) { *h = take(0); return 0; }
int cuMemRelease(P h) { return 0; }
int cuMemMap(P p, size_t n, size_t off, P h, P flags) { return 0; }
int cuMemUnmap(P p, size_t n) { return 0; }
int cuDevicePrimaryCtxReset_v2(int dev) { return 0; }
"""

DRIVER = r"""
#define _GNU_SOURCE
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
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

int main(int argc, char **argv) {
    lib = dlopen("libcuda.so.1", RTLD_NOW);
    pthread_barrier_init(&start, NULL, 16);
    P p, h;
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
        return thread_admitted * 8 > 1024;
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
        return *admitted * 64 > 1024;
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
        (d / "driver.c").write_text(DRIVER)
        shim = Path(os.environ.get("OPENVGPU_SHIM", d / "libopenvgpu.so"))
        if "OPENVGPU_SHIM" not in os.environ:
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(d)], check=True, capture_output=True)
        subprocess.run(["gcc", "-shared", "-fPIC", "-o", str(d / "libcuda.so.1"), str(d / "fake.c")], check=True)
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

    def test_shared_cap_holds_across_threads_and_forked_workers(self) -> None:
        for case in ("threads", "fork"):
            for _ in range(30):
                with self.subTest(case=case), tempfile.TemporaryDirectory() as td:
                    result = self.run_case(case, VGPU_SHARED=str(Path(td) / "cap"))
                    self.assertEqual(result.returncode, 0, f"{case}: admitted {result.stdout.strip()} MiB")


if __name__ == "__main__":
    unittest.main()
