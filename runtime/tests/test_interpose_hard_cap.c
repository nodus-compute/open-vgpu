/* SPDX-License-Identifier: Apache-2.0
 * Proves hard VRAM cap enforcement in both NODUS_LOOM_ENABLE=0 and
 * NODUS_LOOM_ENABLE=1 modes:
 *   - NODUS_LOOM_ENABLE=0: once NODUS_MEM_LIMIT_MB (10 MiB) is exhausted,
 *     further cuMemAlloc / cudaMalloc fails with CUDA_ERROR_OUT_OF_MEMORY.
 *   - NODUS_LOOM_ENABLE=1: VMM allocations >= NODUS_LOOM_MIN_ALLOC_MB spill
 *     cold slabs to stay under the 10 MiB active cap, and any allocation
 *     exceeding the 10 MiB cap (even after spilling all slabs) is refused
 *     with CUDA_ERROR_OUT_OF_MEMORY.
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
    nodus_interpose_stats_t st;
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);

    if (!st.loom_enabled) {
        CUdeviceptr p1 = 0, p2 = 0;
        assert(cuMemAlloc(&p1, 8u << 20) == 0); /* 8 MiB: fits under the 10 MiB test cap */
        CUresult over = cuMemAlloc(&p2, 8u << 20); /* 16 MiB total > 10 MiB cap: must be refused */
        assert(over == 2 /* CUDA_ERROR_OUT_OF_MEMORY */);

        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.alloc_denied >= 1);
        printf("PASS [1/2] cuMemAlloc hard cap enforcement (loom=0, alloc_denied=%llu)\n",
               (unsigned long long)st.alloc_denied);

        assert(cuMemFree(p1) == 0);

        void *dp1 = NULL;
        assert(cudaMalloc(&dp1, 8u << 20) == 0);
        void *dp2 = NULL;
        cudaError_t cover = cudaMalloc(&dp2, 8u << 20);
        assert(cover != 0);
        printf("PASS [2/2] cudaMalloc hard cap enforcement (loom=0)\n");
        assert(cudaFree(NULL) == 0);
        assert(cudaFree(dp1) == 0);
    } else {
        /* NODUS_LOOM_ENABLE=1 with 10 MiB cap: 8 MiB + 8 MiB must spill p1 to stay <= 10 MiB! */
        CUdeviceptr p1 = 0, p2 = 0, p3 = 0;
        assert(cuMemAlloc(&p1, 8u << 20) == 0);
        assert(cuMemAlloc(&p2, 8u << 20) == 0);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.loom_spills >= 1);
        assert(st.active_mem_bytes <= (10u << 20));
        assert(st.spilled_mem_bytes == (8u << 20));

        /* A 12 MiB allocation exceeds the 10 MiB hard cap even after evicting everything. */
        CUresult over = cuMemAlloc(&p3, 12u << 20);
        assert(over == 2 /* CUDA_ERROR_OUT_OF_MEMORY */);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.alloc_denied >= 1);
        printf("PASS [1/2] cuMemAlloc VMM hard cap + cold-slab eviction (loom=1, spills=%llu, denied=%llu)\n",
               (unsigned long long)st.loom_spills, (unsigned long long)st.alloc_denied);

        assert(cuMemFree(p1) == 0);
        assert(cuMemFree(p2) == 0);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.active_mem_bytes == 0 && st.spilled_mem_bytes == 0);
        printf("PASS [2/2] cuMemFree cleans up both resident and spilled VMM slabs\n");
    }

    printf("ALL PASS: libnodus_interpose.so hard VRAM cap conformance suite\n");
    return 0;
}
