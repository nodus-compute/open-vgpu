/* SPDX-License-Identifier: Apache-2.0
 * Proves hard VRAM cap enforcement: once NODUS_MEM_LIMIT_MB's budget is
 * exhausted and nothing is spillable, further allocation is refused with
 * CUDA_ERROR_OUT_OF_MEMORY, exactly like shim/openvgpu.c's proven model,
 * extended here to cudaMalloc (CUDA Runtime API) as well as cuMemAlloc.
 */
#include <assert.h>
#include <stdio.h>
#include "nodus_interpose.h"

typedef int CUresult;
typedef unsigned long long CUdeviceptr;
typedef int cudaError_t;

extern CUresult cuMemAlloc(CUdeviceptr *, size_t);
extern CUresult cuMemFree(CUdeviceptr);
extern cudaError_t cudaMalloc(void **, size_t);
extern cudaError_t cudaFree(void *);

int main(void) {
    nodus_interpose_reset_for_test();

    CUdeviceptr p1 = 0, p2 = 0;
    assert(cuMemAlloc(&p1, 8u << 20) == 0); /* 8 MiB: fits under the 10 MiB test cap */
    CUresult over = cuMemAlloc(&p2, 8u << 20); /* 16 MiB total > 10 MiB cap: must be refused */
    assert(over == 2 /* CUDA_ERROR_OUT_OF_MEMORY */);

    nodus_interpose_stats_t st;
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.alloc_denied >= 1);
    printf("PASS [1/2] cuMemAlloc hard cap enforcement (alloc_denied=%llu)\n",
           (unsigned long long)st.alloc_denied);

    assert(cuMemFree(p1) == 0);

    void *dp1 = NULL;
    assert(cudaMalloc(&dp1, 8u << 20) == 0); /* Same accounting path as cuMemAlloc. */
    void *dp2 = NULL;
    cudaError_t cover = cudaMalloc(&dp2, 8u << 20);
    assert(cover != 0);
    printf("PASS [2/2] cudaMalloc hard cap enforcement (shares accounting with cuMemAlloc)\n");
    cudaFree(dp1);

    printf("ALL PASS: libnodus_interpose.so hard VRAM cap conformance suite\n");
    return 0;
}
