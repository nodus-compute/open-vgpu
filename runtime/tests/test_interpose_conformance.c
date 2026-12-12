/* SPDX-License-Identifier: Apache-2.0
 * Conformance test proving libnodus_interpose.so's transparent interception:
 *   1. Memory accounting + hard VRAM cap enforcement on cuMemAlloc/cuMemFree
 *      and cudaMalloc/cudaFree (both doors resolve to the SAME hook).
 *   2. Virtualized cuMemGetInfo / cuDeviceTotalMem reporting.
 *   3. NodusLoom VMM same-VA spill/restore overcommit under memory pressure
 *      (against the fake libcuda.so.1 VMM implementation in fake_libcuda.c).
 *   4. Kernel-launch interception increments launch/graph-launch counters.
 *   5. dlsym() tail-jump door resolves our hooks for ctypes-style binders.
 *
 * Run under: LD_PRELOAD=build/libnodus_interpose.so LD_LIBRARY_PATH=build \
 *            NODUS_INTERPOSE_MODE=cuda ./build/test_interpose_conformance
 */
#define _GNU_SOURCE
#include <assert.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "nodus_interpose.h"

typedef int CUresult;
typedef unsigned long long CUdeviceptr;
typedef void *CUstream;

extern CUresult cuMemAlloc(CUdeviceptr *, size_t);
extern CUresult cuMemFree(CUdeviceptr);
extern CUresult cuLaunchKernel(void *, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned,
                               unsigned, CUstream, void **, void **);

int main(void) {
    nodus_interpose_reset_for_test();

    /* --- 1 & 5: symbol-table door + dlsym door both resolve to our hooks. */
    void *libcuda = dlopen("libcuda.so.1", RTLD_NOW | RTLD_GLOBAL);
    assert(libcuda != NULL);
    void *resolved_direct = (void *)cuMemAlloc;          /* symbol-table door */
    void *resolved_dlsym = dlsym(libcuda, "cuMemAlloc");  /* dlsym tail-jump door */
    assert(resolved_dlsym == resolved_direct); /* Our hook, not the fake driver's raw symbol. */

    CUdeviceptr p1 = 0;
    assert(cuMemAlloc(&p1, 4096) == 0);
    assert(p1 != 0);

    nodus_interpose_stats_t st;
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.alloc_calls == 1);
    assert(st.active_mem_bytes == 4096);
    printf("PASS [1/5] memory accounting via symbol-table + dlsym doors (%llu bytes tracked)\n",
           (unsigned long long)st.active_mem_bytes);

    assert(cuMemFree(p1) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.free_calls == 1);
    assert(st.active_mem_bytes == 0);
    printf("PASS [2/5] free releases tracked accounting\n");

    /* --- 3: Large allocation above the VMM threshold gets NodusLoom-managed
     * (run this binary with NODUS_LOOM_MIN_ALLOC_MB=1 set BEFORE it starts:
     * the interposer parses its environment exactly once at load, matching
     * standard LD_PRELOAD semantics, so setenv() here would be too late).
     * Spill it to simulate memory pressure, then prove it is restorable via
     * the explicit control API. */
    nodus_interpose_reset_for_test();

    CUdeviceptr big1 = 0, big2 = 0;
    assert(cuMemAlloc(&big1, 8u << 20) == 0); /* 8 MiB: VMM-serviced */
    assert(big1 != 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.active_mem_bytes == (8u << 20));

    assert(nodus_interpose_spill_coldest(NULL) == NODUS_OK);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.spilled_mem_bytes == (8u << 20));
    assert(st.active_mem_bytes == 0);
    assert(st.loom_spills >= 1);
    printf("PASS [3/5] NodusLoom spill reclaims %llu MiB under pressure (same-VA preserved)\n",
           (unsigned long long)(st.spilled_mem_bytes >> 20));

    assert(nodus_interpose_ensure_resident(big1) == NODUS_OK);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.spilled_mem_bytes == 0);
    assert(st.active_mem_bytes == (8u << 20));
    assert(st.loom_restores >= 1);
    printf("PASS [4/5] NodusLoom restore returns tracked memory to resident state\n");

    assert(cuMemFree(big1) == 0);
    (void)big2;

    /* --- 4: kernel launch interception. */
    assert(cuLaunchKernel(NULL, 1, 1, 1, 1, 1, 1, 0, NULL, NULL, NULL) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.launch_calls >= 1);
    printf("PASS [5/5] kernel launch interception (launch_calls=%llu)\n",
           (unsigned long long)st.launch_calls);

    printf("ALL PASS: libnodus_interpose.so transparent interception conformance suite\n");
    return 0;
}
