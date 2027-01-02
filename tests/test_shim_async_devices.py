"""CPU-only regression coverage for stream-ordered per-device allocation accounting."""
from __future__ import annotations

import os
import platform
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

FAKE_CUDA = r"""
#include <stddef.h>
#include <stdint.h>
#include <string.h>

typedef unsigned long long P;
static _Thread_local void *current, *saved;
static P next = 1;
static int fail_next, capturing, capture_broken;

void set_context(void *ctx) { current = ctx; }
void *get_context(void) { return current; }
void fail_allocation(void) { fail_next = 1; }
void set_capturing(int on) { capturing = on; capture_broken = 0; }

int cuCtxGetDevice(int *dev) {
    if (!current) return 201;
    *dev = (uintptr_t)current - 1;
    return 0;
}
int cuCtxPushCurrent_v2(void *ctx) { saved = current; current = ctx; return 0; }
int cuCtxPopCurrent_v2(void **ctx) { *ctx = current; current = saved; return 0; }
int cuStreamGetCtx(void *stream, void **ctx) {
    if (stream != (void *)3) return 400;
    *ctx = (void *)2;
    return 0;
}
#if defined(MODERN) || defined(LOCATION_GETTERS)
int cuStreamGetDevice(void *stream, int *dev) {
    if (stream != (void *)3) return 400;
    if (capturing) { capture_broken = 1; return 900; } /* As the NVIDIA driver does. */
    *dev = 1;
    return 0;
}
#endif
#if defined(MODERN) || defined(LOCATION_GETTERS)
int cuMemPoolGetAttribute(void *pool, int attr, int *value) {
#ifndef MODERN
    return 1;
#else
    if (pool != (void *)9) return 1;
    if (attr == 11) *value = 1;
    else if (attr == 12) *value = 1;
    else return 1;
    return 0;
#endif
}
int cuMemGetDefaultMemPool(void **pool, int *loc, int type) {
    *pool = (void *)(uintptr_t)(30 + loc[1]);
    return 0;
}
int cuMemGetMemPool(void **pool, int *loc, int type) {
    *pool = (void *)(uintptr_t)(32 + loc[1]);
    return 0;
}
#endif
int cuDeviceGetDefaultMemPool(void **pool, int dev) { *pool = (void *)(uintptr_t)(10 + dev); return 0; }
int cuDeviceGetMemPool(void **pool, int dev) { *pool = (void *)(uintptr_t)(12 + dev); return 0; }
int cuMemPoolCreate(void **pool, const void *props) { *pool = (void *)20; return 0; }
int cuMemPoolDestroy(void *pool) { return 0; }

int cuMemAllocAsync(P *ptr, size_t size, void *stream) {
    if (fail_next) { fail_next = 0; return 999; }
    if (capture_broken) return 901;
    if ((uintptr_t)stream <= 2 && !current) return 201;
    *ptr = next++;
    return 0;
}
int cuMemAllocAsync_ptsz(P *ptr, size_t size, void *stream) {
    return cuMemAllocAsync(ptr, size, stream);
}
int cuMemAllocFromPoolAsync(P *ptr, size_t size, void *pool, void *stream) {
    return cuMemAllocAsync(ptr, size, stream);
}
int cuMemAllocFromPoolAsync_ptsz(P *ptr, size_t size, void *pool, void *stream) {
    return cuMemAllocAsync(ptr, size, stream);
}
int cuMemFreeAsync(P ptr, void *stream) { return 0; }

int cuGetProcAddress(const char *name, void **fn, int version, unsigned long long flags) {
    if (!strcmp(name, "cuMemAllocAsync"))
        *fn = flags & 2 ? cuMemAllocAsync_ptsz : cuMemAllocAsync;
    else if (!strcmp(name, "cuMemAllocFromPoolAsync"))
        *fn = flags & 2 ? cuMemAllocFromPoolAsync_ptsz : cuMemAllocFromPoolAsync;
    else if (!strcmp(name, "cuMemPoolCreate")) *fn = cuMemPoolCreate;
    else return 500;
    return 0;
}
"""

DRIVER = r"""
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>

typedef unsigned long long P;
typedef int (*async_fn)(P *, size_t, void *);
typedef int (*pool_fn)(P *, size_t, void *, void *);
typedef int (*create_fn)(void **, const void *);
typedef int (*proc_fn)(const char *, void **, int, unsigned long long);
#define MIB (1UL << 20)
#define F(name, ...) ((int (*)(__VA_ARGS__))dlsym(lib, name))
#define CHECK(expr) do { if (!(expr)) { fprintf(stderr, "line %d: %s\n", __LINE__, #expr); return 1; } } while (0)

int main(int argc, char **argv) {
    void *lib = dlopen("libcuda.so.1", RTLD_NOW);
    CHECK(lib);
    void (*set_context)(void *) = dlsym(lib, "set_context");
    void *(*get_context)(void) = dlsym(lib, "get_context");
    void (*fail_allocation)(void) = dlsym(lib, "fail_allocation");
    int ptsz = !strcmp(argv[1], "ptsz");
    async_fn alloc;
    pool_fn alloc_pool;
    create_fn create_pool;
    if (ptsz) {
        proc_fn get = dlsym(lib, "cuGetProcAddress");
        CHECK(get("cuMemAllocAsync", (void **)&alloc, 12000, 2) == 0);
        CHECK(get("cuMemAllocFromPoolAsync", (void **)&alloc_pool, 12000, 2) == 0);
        CHECK(get("cuMemPoolCreate", (void **)&create_pool, 12000, 2) == 0);
    } else {
        alloc = dlsym(lib, "cuMemAllocAsync");
        alloc_pool = dlsym(lib, "cuMemAllocFromPoolAsync");
        create_pool = dlsym(lib, "cuMemPoolCreate");
    }
    void *stream = (void *)3; /* GPU 1 */
    P ptr, unused;
    CHECK(alloc(&ptr, 64 * MIB, stream) == 0); /* No current context */
    CHECK(get_context() == NULL);
    CHECK(alloc(&unused, MIB, NULL) == 201);
    CHECK(alloc(&unused, MIB, stream) == 2);
    CHECK(F("cuMemFreeAsync", P, void *)(ptr, stream) == 0);

    set_context((void *)1); /* GPU 0 */
    fail_allocation();
    CHECK(alloc(&ptr, 64 * MIB, stream) == 999);
    CHECK(get_context() == (void *)1);
    CHECK(alloc(&ptr, 64 * MIB, stream) == 0);
    CHECK(get_context() == (void *)1);
    for (size_t i = 0; i <= 2; i++)
        CHECK(alloc(&unused, 128 * MIB, (void *)i) == 0); /* Default streams use GPU 0 */
    CHECK(F("cuMemFreeAsync", P, void *)(ptr, stream) == 0);

    /* An allocation recorded into a graph (cudaMallocAsync during a capture). */
    void (*set_capturing)(int) = dlsym(lib, "set_capturing");
    set_capturing(1);
    CHECK(alloc(&ptr, 64 * MIB, stream) == 0);
    CHECK(get_context() == (void *)1);
    CHECK(alloc(&unused, MIB, stream) == 2); /* Still charged to GPU 1 */
    CHECK(F("cuMemFreeAsync", P, void *)(ptr, stream) == 0);
    set_capturing(0);

    /* Run allocations from GPU 1 pools on GPU 0's default stream. */
    void *pools[6];
    int props[] = {1, 0, 1, 1};
    CHECK(create_pool(&pools[0], props) == 0);
    CHECK(F("cuDeviceGetDefaultMemPool", void **, int)(&pools[1], 1) == 0);
    CHECK(F("cuDeviceGetMemPool", void **, int)(&pools[2], 1) == 0);
    int pool_count = 3;
    if (strcmp(argv[2], "legacy")) {
        int loc[] = {1, 1};
        CHECK(F("cuMemGetDefaultMemPool", void **, int *, int)(&pools[pool_count++], loc, 1) == 0);
        CHECK(F("cuMemGetMemPool", void **, int *, int)(&pools[pool_count++], loc, 1) == 0);
    }
    if (!strcmp(argv[2], "modern")) pools[pool_count++] = (void *)9; /* Location attributes available. */
    for (int i = 0; i < pool_count; i++) {
        CHECK(alloc_pool(&ptr, 64 * MIB, pools[i], NULL) == 0);
        CHECK(alloc_pool(&unused, MIB, pools[i], NULL) == 2);
        CHECK(F("cuMemFreeAsync", P, void *)(ptr, NULL) == 0);
    }
    CHECK(F("cuMemPoolDestroy", void *)(pools[0]) == 0);
    return 0;
}
"""


@unittest.skipUnless(platform.system() == "Linux", "LD_PRELOAD shim runs on Linux")
class TestShimAsyncDevices(unittest.TestCase):
    def test_charges_the_allocation_owner(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            (directory / "fake.c").write_text(FAKE_CUDA)
            (directory / "driver.c").write_text(DRIVER)
            shim = os.environ.get("OPENVGPU_SHIM")
            if not shim:
                subprocess.run(["sh", str(ROOT / "shim/build.sh"), temp], check=True, capture_output=True)
                shim = str(directory / "libopenvgpu.so")
            subprocess.run(["gcc", "-o", str(directory / "driver"), str(directory / "driver.c"), "-ldl"], check=True)
            env = {
                **os.environ,
                "LD_PRELOAD": shim,
                "LD_LIBRARY_PATH": temp,
                "VGPU_SHARED": "none",
                "VGPU_RESERVE": "0",
                "CUDA_DEVICE_MEMORY_LIMIT_0": "384m",
                "CUDA_DEVICE_MEMORY_LIMIT_1": "64m",
            }
            for mode, flags in (("legacy", []), ("cuda13", ["-DLOCATION_GETTERS"]), ("modern", ["-DMODERN"])):
                subprocess.run(
                    ["gcc", *flags, "-shared", "-fPIC", "-Wl,-Bsymbolic-functions", "-o", str(directory / "libcuda.so.1"),
                     str(directory / "fake.c")],
                    check=True,
                )
                for variant in ("legacy", "ptsz"):
                    with self.subTest(mode=mode, variant=variant):
                        result = subprocess.run(
                            [str(directory / "driver"), variant, mode],
                            env=env, capture_output=True, text=True, timeout=20,
                        )
                        self.assertEqual(result.returncode, 0, result.stderr)
