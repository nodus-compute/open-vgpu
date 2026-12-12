/* SPDX-License-Identifier: Apache-2.0
 * Proves hard VRAM cap enforcement in both NODUS_LOOM_ENABLE=0 and
 * NODUS_LOOM_ENABLE=1 modes, including:
 *   - H-NEW-1: cuLaunchKernel / cudaLaunchKernel / cuStreamSynchronize NEVER
 *     breach NODUS_MEM_LIMIT_MB when restoring spilled slabs, and launch
 *     returns CUDA_ERROR_OUT_OF_MEMORY (cudaErrorMemoryAllocation) if live
 *     spilled slabs cannot all fit within the hard cap.
 *   - M-NEW-1: Multi-GPU cuMemCreate(location_id = 1) enforces NODUS_SHARED
 *     per-device quota.
 */
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "nodus_interpose.h"

typedef int CUresult;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemGenericAllocationHandle;
typedef void *CUstream;
typedef int cudaError_t;
typedef struct { unsigned int x, y, z; } dim3_t;
typedef struct {
    int type, requestedHandleTypes, location_type, location_id;
    void *win32HandleMetaData;
    unsigned char compressionType, usage;
    unsigned char reserved[6];
} cu_mem_alloc_prop_t;

extern CUresult cuMemAlloc(CUdeviceptr *, size_t);
extern CUresult cuMemFree(CUdeviceptr);
extern CUresult cuMemCreate(CUmemGenericAllocationHandle *, size_t, const cu_mem_alloc_prop_t *, unsigned long long);
extern CUresult cuMemRelease(CUmemGenericAllocationHandle);
extern CUresult cuLaunchKernel(void *, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned,
                               unsigned, CUstream, void **, void **);
extern CUresult cuStreamSynchronize(CUstream);
extern cudaError_t cudaMalloc(void **, size_t);
extern cudaError_t cudaFree(void *);
extern cudaError_t cudaLaunchKernel(const void *, dim3_t, dim3_t, void **, size_t, void *);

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
        printf("PASS [1/3] cuMemAlloc hard cap enforcement (loom=0, alloc_denied=%llu)\n",
               (unsigned long long)st.alloc_denied);

        assert(cuMemFree(p1) == 0);

        void *dp1 = NULL;
        assert(cudaMalloc(&dp1, 8u << 20) == 0);
        void *dp2 = NULL;
        cudaError_t cover = cudaMalloc(&dp2, 8u << 20);
        assert(cover != 0);
        printf("PASS [2/3] cudaMalloc hard cap enforcement (loom=0)\n");
        assert(cudaFree(NULL) == 0);
        assert(cudaFree(dp1) == 0);

        /* M-NEW-1: Multi-GPU cuMemCreate on location_id=1 must enforce NODUS_SHARED quota. */
        cu_mem_alloc_prop_t prop;
        memset(&prop, 0, sizeof prop);
        prop.location_type = 1; /* CU_MEM_LOCATION_TYPE_DEVICE */
        prop.location_id = 1;   /* GPU 1 */
        CUmemGenericAllocationHandle h1 = 0, h2 = 0;
        assert(cuMemCreate(&h1, 8u << 20, &prop, 0) == 0);
        CUresult over_gpu1 = cuMemCreate(&h2, 8u << 20, &prop, 0);
        assert(over_gpu1 == 2 /* CUDA_ERROR_OUT_OF_MEMORY */);
        assert(cuMemRelease(h1) == 0);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.active_mem_bytes == 0);
        printf("PASS [3/3] multi-GPU cuMemCreate(location_id=1) enforces NODUS_SHARED hard cap\n");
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
        printf("PASS [1/4] cuMemAlloc VMM hard cap + cold-slab eviction (loom=1, spills=%llu, denied=%llu)\n",
               (unsigned long long)st.loom_spills, (unsigned long long)st.alloc_denied);

        /* H-NEW-1: Launching a kernel when 16 MiB of live slabs cannot fit inside the 10 MiB cap
         * MUST fail cleanly with CUDA_ERROR_OUT_OF_MEMORY and NEVER breach the 10 MiB cap! */
        CUresult lrc = cuLaunchKernel(NULL, 1, 1, 1, 1, 1, 1, 0, NULL, NULL, NULL);
        assert(lrc == 2 /* CUDA_ERROR_OUT_OF_MEMORY */);
        dim3_t g1 = {1, 1, 1}, b1 = {1, 1, 1};
        cudaError_t clrc = cudaLaunchKernel(NULL, g1, b1, NULL, 0, NULL);
        assert(clrc == 2 /* cudaErrorMemoryAllocation */);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.active_mem_bytes <= (10u << 20));
        assert(st.peak_mem_bytes <= (10u << 20));
        assert(st.spilled_mem_bytes == (8u << 20));

        /* H-NEW-1: cuStreamSynchronize MUST NOT restore p1 if doing so would exceed 10 MiB. */
        assert(cuStreamSynchronize(NULL) == 0);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.active_mem_bytes <= (10u << 20));
        assert(st.peak_mem_bytes <= (10u << 20));
        assert(st.spilled_mem_bytes == (8u << 20));
        printf("PASS [2/4] H-NEW-1: launch fails with OOM & sync refuses cap-breaching restore (peak=%llu MiB)\n",
               (unsigned long long)(st.peak_mem_bytes >> 20));

        /* Once p2 is freed, p1 fits inside 10 MiB again: sync restores p1 and launch succeeds. */
        assert(cuMemFree(p2) == 0);
        assert(cuStreamSynchronize(NULL) == 0);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.active_mem_bytes == (8u << 20));
        assert(st.spilled_mem_bytes == 0);
        assert(cuLaunchKernel(NULL, 1, 1, 1, 1, 1, 1, 0, NULL, NULL, NULL) == 0);
        printf("PASS [3/4] after freeing p2, sync restores p1 within cap & launch succeeds\n");

        assert(cuMemFree(p1) == 0);
        assert(nodus_interpose_get_stats(&st) == NODUS_OK);
        assert(st.active_mem_bytes == 0 && st.spilled_mem_bytes == 0);
        printf("PASS [4/4] cuMemFree cleans up both resident and spilled VMM slabs\n");
    }

    printf("ALL PASS: libnodus_interpose.so hard VRAM cap conformance suite\n");
    return 0;
}
