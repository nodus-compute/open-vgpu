"""CUDA graph memory through libopenvgpu.so against a tiny fake libcuda.so.1, so it runs on CPU-only CI."""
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
#include <string.h>
typedef unsigned long long P;
static P next = 1ULL << 32;
static P take(void) { return __atomic_fetch_add(&next, 1ULL << 32, __ATOMIC_RELAXED); }
struct params { int type, reserved[3]; char alloc[112]; P dptr; char rest[112]; };
_Static_assert(sizeof(struct params) == 256 - 8, "layout");
static int add(void **node, struct params *p) { *node = (void *)take(); if (p->type == 10) p->dptr = take(); return 0; }
int cuCtxGetDevice(int *d) { *d = 0; return 0; }
int cuMemAlloc_v2(P *p, size_t n) { *p = take(); return 0; }
int cuMemFree_v2(P p) { return 0; }
/* Each version checks an argument whose position differs, so calling the wrong one fails. */
int cuGraphAddNode(void **node, void *g, const void *deps, size_t n, struct params *p) { return n == 7 ? add(node, p) : 1; }
int cuGraphAddNode_v2(void **node, void *g, const void *deps, const void *data, size_t n, struct params *p) {
    return n == 7 && data == (void *)8 ? add(node, p) : 1;
}
int cuGraphInstantiate(void **exec, void *g, void **err, char *log, size_t n) { if (n != 9) return 1; *exec = (void *)take(); return 0; }
int cuGraphInstantiateWithFlags(void **exec, void *g, P flags) { if (flags != 5) return 1; *exec = (void *)take(); return 0; }
int cuGraphExecDestroy(void *exec) { return exec ? 0 : 1; }
int cuGraphDestroy(void *g) { return g ? 0 : 1; }
int cuGetProcAddress_v2(const char *sym, void **fn, int ver, P flags, void *status) {
    if (!strcmp(sym, "cuGraphAddNode")) *fn = ver >= 13000 ? (void *)cuGraphAddNode_v2 : (void *)cuGraphAddNode;
    else if (!strcmp(sym, "cuGraphAddNode_v2")) *fn = (void *)cuGraphAddNode_v2;
    /* This driver still returns the oldest version for 11.0, where the shim would guess _v2. */
    else if (!strcmp(sym, "cuGraphInstantiate")) *fn = ver >= 12000 ? (void *)cuGraphInstantiateWithFlags : (void *)cuGraphInstantiate;
    else return 500;
    return 0;
}
"""

DRIVER = r"""
#include <dlfcn.h>
#include <stdio.h>
#include <string.h>
typedef unsigned long long P;
#define MIB (1ULL << 20)
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "line %d: %s\n", __LINE__, #x); return 1; } } while (0)
static void *lib;
#define F(name, ...) ((int (*)(__VA_ARGS__))dlsym(lib, name))
struct params { int type, reserved[3]; union { struct { int props[22]; void *a; size_t n, bytes; P dptr; } alloc;
    struct { void *graph; int ownership; } child; char pad[232]; } u; long long reserved2; };
typedef int (*add1_t)(void **, void *, const void *, size_t, struct params *);
typedef int (*add2_t)(void **, void *, const void *, const void *, size_t, struct params *);
static void *node;
static struct params mem(size_t n) {
    struct params p = {.type = 10};
    p.u.alloc.props[0] = 1; p.u.alloc.props[2] = 1; p.u.alloc.bytes = n;
    return p;
}
static int fits(size_t n) {
    P p;
    if (F("cuMemAlloc_v2", P *, size_t)(&p, n)) return 0;
    F("cuMemFree_v2", P)(p);
    return 1;
}
static int add(void *g, size_t n, P *out) {
    struct params p = mem(n);
    int r = ((add2_t)dlsym(lib, "cuGraphAddNode_v2"))(&node, g, NULL, (void *)8, 7, &p);
    if (out) *out = p.u.alloc.dptr;
    return r;
}
static int instantiate(void **exec, void *g) { return F("cuGraphInstantiateWithFlags", void **, void *, P)(exec, g, 5); }
#define DESTROY(g) CHECK(F("cuGraphDestroy", void *)(g) == 0)
#define DESTROY_EXEC(e) CHECK(F("cuGraphExecDestroy", void *)(e) == 0)

int main(void) {
    lib = dlopen("libcuda.so.1", RTLD_NOW);
    void *a = (void *)0xa0, *b = (void *)0xb0, *e1, *e2;
    P p;

    /* Every version of the generic call, found every way, is charged. */
    struct params big = mem(2048 * MIB), ok = mem(600 * MIB);
    CHECK(((add1_t)dlsym(lib, "cuGraphAddNode"))(&node, a, NULL, 7, &big) == 2);
    CHECK(add(a, 2048 * MIB, NULL) == 2);
    int (*proc)(const char *, void **, int, P, void *) = dlsym(lib, "cuGetProcAddress_v2");
    void *fn;
    CHECK(proc("cuGraphAddNode", &fn, 12020, 0, NULL) == 0 && ((add1_t)fn)(&node, a, NULL, 7, &big) == 2);
    CHECK(((add1_t)fn)(&node, a, NULL, 7, &ok) == 0 && !fits(600 * MIB));
    DESTROY(a);
    CHECK(proc("cuGraphAddNode", &fn, 13000, 0, NULL) == 0 && ((add2_t)fn)(&node, a, NULL, (void *)8, 7, &ok) == 0);
    CHECK(!fits(600 * MIB));
    DESTROY(a);
    CHECK(proc("cuGraphAddNode_v2", &fn, 12030, 0, NULL) == 0 && ((add2_t)fn)(&node, a, NULL, (void *)8, 7, &ok) == 0);
    DESTROY(a);
    CHECK(fits(1024 * MIB));

    /* Other node types pass through. */
    struct params kernel = {.type = 0};
    CHECK(((add1_t)dlsym(lib, "cuGraphAddNode"))(&node, a, NULL, 7, &kernel) == 0);

    /* An executable graph keeps the memory after its graph is destroyed. */
    CHECK(add(a, 600 * MIB, NULL) == 0);
    CHECK(instantiate(&e1, a) == 0);
    DESTROY(a);
    CHECK(!fits(600 * MIB));
    /* The driver may reuse the graph's handle: the new graph has its own memory. */
    CHECK(add(a, 300 * MIB, NULL) == 0);
    DESTROY(a);
    CHECK(!fits(600 * MIB) && fits(424 * MIB));
    DESTROY_EXEC(e1);
    CHECK(fits(1024 * MIB));

    /* Destroying the executable first is fine too. */
    CHECK(add(a, 600 * MIB, NULL) == 0 && instantiate(&e1, a) == 0);
    DESTROY_EXEC(e1);
    CHECK(!fits(600 * MIB));
    DESTROY(a);
    CHECK(fits(1024 * MIB));

    /* An allocation the app frees is refunded once. */
    CHECK(add(a, 600 * MIB, &p) == 0 && F("cuMemFree_v2", P)(p) == 0 && fits(1024 * MIB));
    CHECK(add(b, 1024 * MIB, NULL) == 0);
    DESTROY(a);
    CHECK(!fits(MIB));
    DESTROY(b);

    /* A child graph moved into its parent is destroyed with it. */
    CHECK(add(b, 600 * MIB, NULL) == 0);
    struct params child = {.type = 4};
    child.u.child.graph = b; child.u.child.ownership = 1;
    CHECK(((add2_t)dlsym(lib, "cuGraphAddNode_v2"))(&node, a, NULL, (void *)8, 7, &child) == 0);
    CHECK(!fits(600 * MIB));
    DESTROY(a);
    CHECK(fits(1024 * MIB));

    /* The driver's own choice of version wins over the shim's guess. */
    CHECK(add(a, 600 * MIB, NULL) == 0);
    CHECK(proc("cuGraphInstantiate", &fn, 11000, 0, NULL) == 0);
    CHECK(((int (*)(void **, void *, void **, char *, size_t))fn)(&e1, a, NULL, NULL, 9) == 0);
    DESTROY_EXEC(e1);                            /* a graph with allocations has one executable at a time */
    CHECK(proc("cuGraphInstantiate", &fn, 12000, 0, NULL) == 0);
    CHECK(((int (*)(void **, void *, P))fn)(&e2, a, 5) == 0);
    DESTROY(a);
    CHECK(!fits(600 * MIB));
    DESTROY_EXEC(e2);
    CHECK(fits(1024 * MIB));
    CHECK(F("cuGraphDestroy", void *)(NULL) == 1);
    return 0;
}
"""


@unittest.skipUnless(platform.system() == "Linux", "LD_PRELOAD shim runs on Linux")
class TestShimGraphs(unittest.TestCase):
    def test_graph_memory_is_charged_while_it_can_be_used(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            d = Path(temp)
            (d / "fake.c").write_text(FAKE_CUDA)
            (d / "driver.c").write_text(DRIVER)
            shim = os.environ.get("OPENVGPU_SHIM")
            if not shim:
                subprocess.run(["sh", str(ROOT / "shim/build.sh"), temp], check=True, capture_output=True)
                shim = str(d / "libopenvgpu.so")
            subprocess.run(["gcc", "-shared", "-fPIC", "-o", str(d / "libcuda.so.1"), str(d / "fake.c")], check=True)
            subprocess.run(["gcc", "-o", str(d / "driver"), str(d / "driver.c"), "-ldl"], check=True)
            env = {**os.environ, "LD_PRELOAD": shim, "LD_LIBRARY_PATH": temp, "VGPU_MEM_LIMIT_MB": "1024"}
            result = subprocess.run([str(d / "driver")], env=env, capture_output=True, text=True, timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
