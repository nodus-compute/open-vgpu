"""CUDA arrays count against the VRAM cap. Runs the shim next to a fake driver, no GPU needed."""

from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIB = 1 << 20
OOM = 2

# Every handle the fake driver returns is unique; creating one costs nothing.
FAKE_DRIVER = r"""
#include <stddef.h>
#include <string.h>
static unsigned long long next_handle = 0x1000;
static int fail_destroy;
static int make(void **h) { *h = (void *)(next_handle += 16); return 0; }
void fake_fail_destroy(int on) { fail_destroy = on; }
int cuCtxGetDevice(int *d) { *d = 0; return 0; }
int cuArrayCreate_v2(void **h, const void *d) { return make(h); }
int cuArray3DCreate_v2(void **h, const void *d) { return make(h); }
int cuMipmappedArrayCreate(void **h, const void *d, unsigned levels) { return make(h); }
int cuArrayDestroy(void *h) { return fail_destroy ? 1 : 0; }
int cuMipmappedArrayDestroy(void *h) { return fail_destroy ? 1 : 0; }
int cuMemGetInfo_v2(size_t *f, size_t *t) { *f = *t = 16ULL << 30; return 0; }
int cuGetProcAddress_v2(const char *s, void **p, int ver, unsigned long long flags, void *st) {
    if (!strcmp(s, "cuArrayCreate")) *p = (void *)cuArrayCreate_v2;
    else if (!strcmp(s, "cuArray3DCreate")) *p = (void *)cuArray3DCreate_v2;
    else if (!strcmp(s, "cuArrayDestroy")) *p = (void *)cuArrayDestroy;
    else if (!strcmp(s, "cuMipmappedArrayCreate")) *p = (void *)cuMipmappedArrayCreate;
    else if (!strcmp(s, "cuMipmappedArrayDestroy")) *p = (void *)cuMipmappedArrayDestroy;
    else return 500;
    return 0;
}
"""

# Runs inside the preloaded process: helpers shared by every scenario.
PRELUDE = r"""
import ctypes as C

cuda = C.CDLL("libcuda.so.1")
UINT8, FLOAT, BC1 = 0x01, 0x20, 0x91
LAYERED, CUBEMAP, SPARSE, DEFERRED = 0x01, 0x04, 0x40, 0x80

class D2(C.Structure):
    _fields_ = [("w", C.c_size_t), ("h", C.c_size_t), ("fmt", C.c_uint), ("ch", C.c_uint)]

class D3(C.Structure):
    _fields_ = [("w", C.c_size_t), ("h", C.c_size_t), ("d", C.c_size_t),
                ("fmt", C.c_uint), ("ch", C.c_uint), ("flags", C.c_uint)]

def used():
    free, total = C.c_size_t(), C.c_size_t()
    cuda.cuMemGetInfo_v2(C.byref(free), C.byref(total))
    return total.value - free.value

def array(w, h, fmt=FLOAT, ch=4):
    out = C.c_void_p()
    return cuda.cuArrayCreate_v2(C.byref(out), C.byref(D2(w, h, fmt, ch))), out

def array3d(w, h, d, fmt=FLOAT, ch=4, flags=0):
    out = C.c_void_p()
    return cuda.cuArray3DCreate_v2(C.byref(out), C.byref(D3(w, h, d, fmt, ch, flags))), out

def mipmap(w, h, d, levels, fmt=FLOAT, ch=4, flags=0):
    out = C.c_void_p()
    return cuda.cuMipmappedArrayCreate(C.byref(out), C.byref(D3(w, h, d, fmt, ch, flags)), levels), out
"""


@unittest.skipUnless(sys.platform == "linux" and shutil.which("gcc"), "needs Linux and gcc")
class ShimArrayAccountingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        tmp = Path(cls.tmp.name)
        (tmp / "fake.c").write_text(FAKE_DRIVER)
        subprocess.run(["gcc", "-shared", "-fPIC", "-o", tmp / "libcuda.so.1", tmp / "fake.c"], check=True)
        cls.shim = os.environ.get("OPENVGPU_SHIM")
        if not cls.shim:
            subprocess.run(["sh", ROOT / "shim" / "build.sh", tmp], check=True, capture_output=True)
            cls.shim = str(tmp / "libopenvgpu.so")

    def scenario(self, body: str) -> None:
        env = dict(os.environ, LD_PRELOAD=self.shim, LD_LIBRARY_PATH=self.tmp.name, VGPU_MEM_LIMIT_MB="64")
        env.pop("VGPU_SHARED", None)
        done = subprocess.run([sys.executable, "-c", PRELUDE + textwrap.dedent(body)],
                              env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_2d_array_is_capped_and_returned_on_destroy(self):
        self.scenario("""
            rc, first = array(2048, 2048)          # 64 MiB of 4 x float
            assert rc == 0 and used() == 64 << 20, (rc, used())
            assert array(1, 1)[0] == 2, "over the cap"
            assert cuda.cuArrayDestroy(first) == 0 and used() == 0, used()
        """)

    def test_oversized_array_is_refused(self):
        self.scenario("""
            assert array(4096, 4096)[0] == 2       # 256 MiB
            assert array3d(1 << 40, 1 << 40, 1 << 40)[0] == 2, "size must not wrap around"
            assert used() == 0
        """)

    def test_3d_and_1d_shapes(self):
        self.scenario("""
            assert array3d(256, 256, 16)[0] == 0 and used() == 16 << 20, used()
            assert array3d(1 << 20, 0, 0)[0] == 0 and used() == 32 << 20, used()
        """)

    def test_mipmap_chain_is_counted(self):
        self.scenario("""
            rc, mm = mipmap(1024, 1024, 0, 11)
            want = sum(max(1, 1024 >> i) ** 2 * 16 for i in range(11))
            assert rc == 0 and used() == want, (used(), want)
            assert cuda.cuMipmappedArrayDestroy(mm) == 0 and used() == 0, used()
        """)

    def test_mip_levels_are_clamped_like_the_driver(self):
        self.scenario("""
            assert mipmap(4, 4, 0, 99)[0] == 0 and used() == (16 + 4 + 1) * 16, used()
        """)

    def test_layers_do_not_shrink_with_mip_level(self):
        self.scenario("""
            assert mipmap(4, 4, 6, 3, flags=CUBEMAP)[0] == 0 and used() == (16 + 4 + 1) * 6 * 16, used()
        """)

    def test_block_compressed_format(self):
        self.scenario("""
            assert array(1024, 1024, BC1, 4)[0] == 0 and used() == 256 * 256 * 8, used()
        """)

    def test_sparse_and_deferred_arrays_have_no_backing_memory(self):
        self.scenario("""
            assert array3d(4096, 4096, 0, flags=SPARSE)[0] == 0
            assert mipmap(4096, 4096, 0, 4, flags=DEFERRED)[0] == 0
            assert used() == 0, used()
        """)

    def test_failed_destroy_keeps_the_charge(self):
        self.scenario("""
            rc, a = array(1024, 1024)
            cuda.fake_fail_destroy(1)
            assert cuda.cuArrayDestroy(a) == 1 and used() == 16 << 20, used()
        """)

    def test_get_proc_address_is_covered(self):
        self.scenario("""
            def proc(name, *args):
                p = C.c_void_p()
                assert cuda.cuGetProcAddress_v2(name, C.byref(p), 12000, C.c_ulonglong(0), None) == 0
                return C.CFUNCTYPE(C.c_int, *args)(p.value)
            create = proc(b"cuArrayCreate", C.c_void_p, C.c_void_p)
            destroy = proc(b"cuArrayDestroy", C.c_void_p)
            out = C.c_void_p()
            assert create(C.byref(out), C.byref(D2(4096, 4096, FLOAT, 4))) == 2
            assert create(C.byref(out), C.byref(D2(1024, 1024, FLOAT, 4))) == 0 and used() == 16 << 20
            assert destroy(out) == 0 and used() == 0
        """)


if __name__ == "__main__":
    unittest.main()
