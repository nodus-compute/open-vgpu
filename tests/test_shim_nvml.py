"""NVML memory reports through libopenvgpu.so must describe the GPU the cap belongs to.

NVML numbers GPUs in bus order and ignores CUDA_VISIBLE_DEVICES; the shim keeps caps and usage per CUDA
ordinal. Here the host has two GPUs and the workload runs on physical GPU 1 with CUDA_VISIBLE_DEVICES=1,
so CUDA calls it device 0 while NVML calls it index 1.
"""
from __future__ import annotations

import os
import platform
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HOST_MIB = 81920
CAP_MIB = 1024
USED_MIB = 512

FAKE_CUDA = r"""
#include <stddef.h>
#include <string.h>
typedef unsigned long long P;
static int up;
static P next = 1ULL << 32;
int cuInit(unsigned flags) { up = 1; return 0; }
int cuDeviceGetCount(int *n) { if (!up) return 3; *n = 1; return 0; }
int cuDeviceGet(int *d, int i) { if (!up) return 3; if (i) return 101; *d = 0; return 0; }
int cuDeviceGetUuid(unsigned char *b, int d) { if (!up) return 3; memset(b, 0x11, 16); return 0; } /* physical GPU 1 */
int cuCtxGetDevice(int *d) { *d = 0; return 0; }
int cuMemAlloc_v2(P *p, size_t n) { *p = next; next += n + 4096; return 0; }
"""

FAKE_NVML = r"""
#include <stdio.h>
typedef struct { unsigned long long total, free, used; } mem_t;
int nvmlDeviceGetIndex(void *d, unsigned *i) { *i = (unsigned)(size_t)d - 1; return 0; }
int nvmlDeviceGetUUID(void *d, char *s, unsigned n) {
    snprintf(s, n, (size_t)d == 1 ? "GPU-00000000-0000-0000-0000-000000000000" : "GPU-11111111-1111-1111-1111-111111111111");
    return 0;
}
int nvmlDeviceGetMemoryInfo(void *d, mem_t *m) {
    m->total = m->free = 81920ULL << 20;
    m->used = 0;
    return 0;
}
"""

DRIVER = r"""
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>
typedef unsigned long long P;
typedef struct { unsigned long long total, free, used; } mem_t;
int main(int argc, char **argv) {
    if (!strcmp(argv[1], "cuda")) {                 /* a CUDA app that also reads NVML (PyTorch, vLLM) */
        void *cuda = dlopen("libcuda.so.1", RTLD_NOW);
        ((int (*)(unsigned))dlsym(cuda, "cuInit"))(0);
        P p;
        if (((int (*)(P *, size_t))dlsym(cuda, "cuMemAlloc_v2"))(&p, 512ULL << 20)) return 2;
    }
    void *nvml = dlopen("libnvidia-ml.so.1", RTLD_NOW);   /* nvidia-smi, pynvml */
    int (*info)(void *, mem_t *) = (int (*)(void *, mem_t *))dlsym(nvml, "nvmlDeviceGetMemoryInfo");
    for (size_t h = 1; h <= 2; h++) {
        mem_t m;
        if (info((void *)h, &m)) return 3;
        printf("%llu %llu\n", m.total >> 20, m.used >> 20);
    }
    return 0;
}
"""


@unittest.skipUnless(platform.system() == "Linux", "LD_PRELOAD shim runs on Linux")
class TestShimNvmlOrdinal(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        d = Path(cls.tmp.name)
        for name, src in (("cuda.c", FAKE_CUDA), ("nvml.c", FAKE_NVML), ("driver.c", DRIVER)):
            (d / name).write_text(src)
        shim = Path(os.environ.get("OPENVGPU_SHIM", d / "libopenvgpu.so"))
        if "OPENVGPU_SHIM" not in os.environ:
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(d)], check=True, capture_output=True)
        subprocess.run(["gcc", "-shared", "-fPIC", "-o", str(d / "libcuda.so.1"), str(d / "cuda.c")], check=True)
        subprocess.run(["gcc", "-shared", "-fPIC", "-o", str(d / "libnvidia-ml.so.1"), str(d / "nvml.c")], check=True)
        subprocess.run(["gcc", "-o", str(d / "driver"), str(d / "driver.c"), "-ldl"], check=True)
        env = {k: v for k, v in os.environ.items() if k != "CUDA_VISIBLE_DEVICES"}
        cls.env = {**env, "LD_PRELOAD": str(shim), "LD_LIBRARY_PATH": str(d), "CUDA_DEVICE_MEMORY_LIMIT_0": f"{CAP_MIB}m"}
        cls.driver = str(d / "driver")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp.cleanup()

    def report(self, mode: str, **env: str) -> list[tuple[int, int]]:
        result = subprocess.run([self.driver, mode], env={**self.env, **env}, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return [tuple(int(x) for x in line.split()) for line in result.stdout.split("\n") if line]

    def test_cuda_app_sees_its_cap_and_usage_on_the_gpu_it_runs_on(self) -> None:
        gpu0, gpu1 = self.report("cuda", CUDA_VISIBLE_DEVICES="1")
        self.assertEqual(gpu1, (CAP_MIB, USED_MIB), "physical GPU 1 holds this process's cap and allocation")
        self.assertEqual(gpu0, (HOST_MIB, 0), "physical GPU 0 is not visible to CUDA here")

    def test_nvml_only_process_maps_through_cuda_visible_devices(self) -> None:
        for vis in ("1", " 1 ", "GPU-11111111", "GPU-11111111-1111-1111-1111-111111111111"):
            with self.subTest(vis=vis):
                # GPU 0 is left alone: inside a container NVML renumbers the GPUs it can see, so an index the
                # list does not name is not proof the GPU is someone else's. Only CUDA's own UUIDs prove that.
                _, gpu1 = self.report("nvml", CUDA_VISIBLE_DEVICES=vis)
                self.assertEqual(gpu1, (CAP_MIB, 0))

    def test_without_cuda_visible_devices_the_nvml_index_is_the_ordinal(self) -> None:
        gpu0, gpu1 = self.report("nvml")
        self.assertEqual(gpu0, (CAP_MIB, 0))
        self.assertEqual(gpu1, (HOST_MIB, 0))


if __name__ == "__main__":
    unittest.main()
