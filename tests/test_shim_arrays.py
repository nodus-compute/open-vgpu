"""CPU-runnable fake-libcuda verification of CUDA 2D/3D arrays, mipmaps, managed memory, and primary ctx reset."""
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
typedef unsigned long long P;
static P next_h = 0x100000ULL;
static P next_id(void) { return __atomic_fetch_add(&next_h, 0x1000ULL, __ATOMIC_RELAXED); }
int cuCtxGetDevice(int *d) { *d = 0; return 0; }
int cuMemAlloc_v2(P *p, size_t n) { *p = next_id(); return 0; }
int cuMemAllocManaged(P *p, size_t n, unsigned flags) { *p = next_id(); return 0; }
int cuMemFree_v2(P p) { return 0; }
int cuArrayCreate_v2(void **h, const void *d) { *h = (void *)(uintptr_t)next_id(); return 0; }
int cuArray3DCreate_v2(void **h, const void *d) { *h = (void *)(uintptr_t)next_id(); return 0; }
int cuArrayDestroy(void *h) { return 0; }
int cuMipmappedArrayCreate(void **h, const void *d, unsigned lv) { *h = (void *)(uintptr_t)next_id(); return 0; }
int cuMipmappedArrayDestroy(void *h) { return 0; }
int cuDevicePrimaryCtxReset_v2(int dev) { return 0; }
int cuMemGetInfo_v2(size_t *fr, size_t *tot) { *fr = 64ULL << 30; *tot = 80ULL << 30; return 0; }
"""

DRIVER = r"""
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef struct { size_t w, h; unsigned fmt, ch; } arr_desc;
typedef struct { size_t w, h, d; unsigned fmt, ch, flags; } arr3d_desc;

int main(int argc, char **argv) {
    (void)argc;
    void *lib = dlopen("libcuda.so.1", RTLD_NOW);
    int (*arr2d)(void **, const arr_desc *) = dlsym(lib, "cuArrayCreate_v2");
    int (*arr3d)(void **, const arr3d_desc *) = dlsym(lib, "cuArray3DCreate_v2");
    int (*arr_free)(void *) = dlsym(lib, "cuArrayDestroy");
    int (*mip_new)(void **, const arr3d_desc *, unsigned) = dlsym(lib, "cuMipmappedArrayCreate");
    int (*mip_free)(void *) = dlsym(lib, "cuMipmappedArrayDestroy");
    int (*managed)(unsigned long long *, size_t, unsigned) = dlsym(lib, "cuMemAllocManaged");
    int (*mfree)(unsigned long long) = dlsym(lib, "cuMemFree_v2");
    int (*reset)(int) = dlsym(lib, "cuDevicePrimaryCtxReset_v2");
    int (*meminfo)(size_t *, size_t *) = dlsym(lib, "cuMemGetInfo_v2");

    /* Cap is 64 MiB */
    if (!strcmp(argv[1], "array2d_and_destroy")) {
        /* 4096 x 2048 x 4ch float32 = 128 MiB -> MUST fail (CUDA_ERROR_OUT_OF_MEMORY == 2) */
        void *big = NULL;
        arr_desc d_big = {4096, 2048, 0x20, 4};
        if (arr2d(&big, &d_big) != 2) return 10;

        /* 2048 x 2048 x 4ch uint32/float32 = 64 MiB -> fits exactly! */
        void *ok = NULL;
        arr_desc d_ok = {2048, 2048, 0x20, 4};
        if (arr2d(&ok, &d_ok) != 0) return 11;

        size_t fr = 0, tot = 0;
        meminfo(&fr, &tot);
        if (tot != (64ULL << 20) || fr != 0) return 12;

        /* Any extra 1 MiB managed alloc must now OOM */
        unsigned long long mp = 0;
        if (managed(&mp, 1ULL << 20, 1) != 2) return 13;

        /* Destroy returns the entire 64 MiB */
        if (arr_free(ok) != 0) return 14;
        if (managed(&mp, 32ULL << 20, 1) != 0) return 15;
        if (mfree(mp) != 0) return 16;
        return 0;
    }
    if (!strcmp(argv[1], "mipmap_3d_and_ctx_reset")) {
        /* 1024 x 1024 x 4ch float32 mipmapped (2 levels: 16 MiB + 4 MiB = 20 MiB) + 32 MiB 3D array = 52 MiB */
        void *m = NULL, *a3 = NULL;
        arr3d_desc dm = {1024, 1024, 0, 0x20, 4, 0};
        if (mip_new(&m, &dm, 2) != 0) return 20;
        arr3d_desc d3 = {512, 512, 32, 0x01, 4, 0}; /* 512*512*32*4 = 32 MiB */
        if (arr3d(&a3, &d3) != 0) return 21;

        /* Another 32 MiB 3D array would hit 84 MiB > 64 MiB -> MUST fail */
        void *extra = NULL;
        if (arr3d(&extra, &d3) != 2) return 22;

        /* Primary context reset MUST reclaim both t_array and t_mipmap! */
        if (reset(0) != 0) return 23;
        size_t fr = 0, tot = 0;
        meminfo(&fr, &tot);
        if (fr != (64ULL << 20)) return 24;
        (void)mip_free;
        return 0;
    }
    if (!strcmp(argv[1], "sparse_and_bc7")) {
        /* Sparse arrays reserve VA only (bound later via cuMemCreate) -> 0 immediate charge */
        void *sp = NULL;
        arr3d_desc dsp = {16384, 16384, 0, 0x20, 4, 0x40};
        if (arr3d(&sp, &dsp) != 0) return 30;
        /* BC7 compressed 4096 x 4096 -> (1024 * 1024 blocks) * 16B = 16 MiB */
        void *bc = NULL;
        arr3d_desc dbc = {4096, 4096, 0, 0x9d, 4, 0};
        if (arr3d(&bc, &dbc) != 0) return 31;
        size_t fr = 0, tot = 0;
        meminfo(&fr, &tot);
        if (fr != (48ULL << 20)) return 32;
        return 0;
    }
    return 99;
}
"""


@unittest.skipUnless(platform.system() == "Linux", "ELF LD_PRELOAD runs on Linux")
class TestShimArraysAndManaged(unittest.TestCase):
    def test_cuda_arrays_3d_mipmaps_managed_and_ctx_reset(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "fake.c").write_text(FAKE_CUDA, encoding="utf-8")
            (d / "driver.c").write_text(DRIVER, encoding="utf-8")
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(d)], check=True)
            subprocess.run(["gcc", "-shared", "-fPIC", "-O2", "-o", str(d / "libcuda.so.1"), str(d / "fake.c")], check=True)
            subprocess.run(["gcc", "-O2", "-o", str(d / "driver"), str(d / "driver.c"), "-ldl"], check=True)
            env = {
                **os.environ,
                "LD_PRELOAD": str(d / "libopenvgpu.so"),
                "LD_LIBRARY_PATH": str(d),
                "VGPU_MEM_LIMIT_MB": "64",
            }
            for case in ("array2d_and_destroy", "mipmap_3d_and_ctx_reset", "sparse_and_bc7"):
                with self.subTest(case=case):
                    p = subprocess.run([str(d / "driver"), case], env=env, capture_output=True, text=True, timeout=30)
                    self.assertEqual(p.returncode, 0, f"{case} failed rc={p.returncode}: {p.stderr}")


if __name__ == "__main__":
    unittest.main()
