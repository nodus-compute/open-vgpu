"""A driver can give a destroyed handle to another thread before the destroying call returns to the shim.

The fake driver below makes that happen every time: it frees the handle, waits until another thread has got it
again, and only then returns.
"""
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
#include <unistd.h>
typedef unsigned long long P;
static P next = 1ULL << 32, last;          /* last is the handle freed most recently, 0 once it is handed out again */
int freed, reused, fail;                   /* set and read by the test */
static P take(void) {
    P p = __atomic_exchange_n(&last, 0, __ATOMIC_SEQ_CST);
    if (!p) return __atomic_fetch_add(&next, 1ULL << 32, __ATOMIC_SEQ_CST);
    return p;
}
static int destroy(P p) {
    if (fail) return 1;
    __atomic_store_n(&last, p, __ATOMIC_SEQ_CST);
    __atomic_store_n(&freed, 1, __ATOMIC_SEQ_CST);
    for (int i = 0; i < 5000 && !__atomic_load_n(&reused, __ATOMIC_SEQ_CST); i++) usleep(1000);
    return 0;
}
int cuCtxGetDevice(int *d) { *d = 0; return 0; }
int cuMemAlloc_v2(P *p, size_t n) { *p = __atomic_fetch_add(&next, 1ULL << 32, __ATOMIC_SEQ_CST); return 0; }
int cuMemFree_v2(P p) { return 0; }
int cuMemCreate(P *h, size_t n, const void *prop, P flags) { *h = take(); return 0; }
int cuMemRelease(P h) { return destroy(h); }
int cuCtxCreate_v2(void **c, unsigned flags, int dev) { *c = (void *)take(); return 0; }
int cuCtxDestroy_v2(void *c) { return destroy((P)c); }
struct ipc { size_t size; char pad[56]; };
static size_t ipc_size;
int cuIpcOpenMemHandle_v2(P *p, struct ipc h, unsigned flags) { *p = take(); ipc_size = h.size; return 0; }
int cuIpcCloseMemHandle(P p) { return destroy(p); }
int cuMemGetAddressRange_v2(P *base, size_t *size, P p) { *base = p; *size = ipc_size; return 0; }
"""

DRIVER = r"""
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
typedef unsigned long long P;
#define MIB (1ULL << 20)
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "line %d: %s\n", __LINE__, #x); return 1; } } while (0)
static void *lib;
static const char *kind;
#define F(name, ...) ((int (*)(__VA_ARGS__))dlsym(lib, name))
#define FLAG(name) (*(int *)dlsym(lib, name))
struct ipc { size_t size; char pad[56]; };

static int fits(size_t n) {
    P p;
    return !F("cuMemAlloc_v2", P *, size_t)(&p, n) && !F("cuMemFree_v2", P)(p);
}
/* Makes a handle of this kind that n bytes are charged for. */
static int make(P *h, size_t n) {
    P p;
    if (!strcmp(kind, "vmm")) return F("cuMemCreate", P *, size_t, const void *, P)(h, n, NULL, 0);
    if (!strcmp(kind, "ipc")) return F("cuIpcOpenMemHandle_v2", P *, struct ipc, unsigned)(h, (struct ipc){n}, 0);
    return F("cuCtxCreate_v2", P *, unsigned, int)(h, 0, 0) || F("cuMemAlloc_v2", P *, size_t)(&p, n);
}
static int destroy(P h) {
    return F(!strcmp(kind, "vmm") ? "cuMemRelease" : !strcmp(kind, "ipc") ? "cuIpcCloseMemHandle" : "cuCtxDestroy_v2", P)(h);
}
static P second;
static void *other_thread(void *arg) {
    while (!__atomic_load_n(&FLAG("freed"), __ATOMIC_SEQ_CST)) usleep(100);
    void *failed = make(&second, 900 * MIB) ? arg : NULL;
    __atomic_store_n(&FLAG("reused"), 1, __ATOMIC_SEQ_CST);
    return failed;
}

int main(int argc, char **argv) {
    kind = argv[1];
    lib = dlopen("libcuda.so.1", RTLD_NOW);
    P first;
    CHECK(!make(&first, 64 * MIB));
    FLAG("fail") = 1;                                /* a call that fails gives nothing back */
    CHECK(destroy(first) != 0);
    CHECK(fits(960 * MIB) && !fits(961 * MIB));
    FLAG("fail") = 0;

    pthread_t t;
    void *failed;
    CHECK(!pthread_create(&t, NULL, other_thread, &t));
    CHECK(!destroy(first));
    pthread_join(t, &failed);
    CHECK(!failed && second == first);
    CHECK(fits(124 * MIB) && !fits(125 * MIB));      /* the other thread's 900 MiB are still charged, and only they */
    CHECK(!destroy(second));
    CHECK(fits(1024 * MIB));
    return 0;
}
"""


@unittest.skipUnless(platform.system() == "Linux", "LD_PRELOAD shim runs on Linux")
class TestShimHandleReuse(unittest.TestCase):
    def test_a_reused_handle_keeps_its_new_owners_charge(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "fake.c").write_text(FAKE_CUDA)
            (d / "driver.c").write_text(DRIVER)
            shim = Path(os.environ.get("OPENVGPU_SHIM", d / "libopenvgpu.so"))
            if "OPENVGPU_SHIM" not in os.environ:
                subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(d)], check=True, capture_output=True)
            subprocess.run(["gcc", "-shared", "-fPIC", "-o", str(d / "libcuda.so.1"), str(d / "fake.c")], check=True)
            subprocess.run(["gcc", "-o", str(d / "driver"), str(d / "driver.c"), "-ldl", "-lpthread"], check=True)
            env = {**os.environ, "LD_PRELOAD": str(shim), "LD_LIBRARY_PATH": str(d), "VGPU_MEM_LIMIT_MB": "1024"}
            for kind in ("vmm", "ipc", "ctx"):
                with self.subTest(kind=kind):
                    result = subprocess.run([str(d / "driver"), kind], env=env, capture_output=True, text=True, timeout=60)
                    self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
