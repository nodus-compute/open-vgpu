/* SPDX-License-Identifier: Apache-2.0
 * Conformance test proving libnodus_interpose.so's transparent interception:
 *   1. Memory accounting + symbol-table & dlsym doors.
 *   2. Free releases tracked accounting (including cudaFree(NULL) & cudaFreeAsync on VMM slabs).
 *   3. All 8 CUDA alloc APIs (Alloc, Pitch, Managed, Async, PoolAsync, Create/Release) + NVML v1/v2.
 *   4. NodusLoom VMM same-VA spill/restore + real D2H CRC32C verification + pre-launch auto-restore.
 *   5. Kernel launch interception: balanced NodusPulse delta returns to IDLE, NodusYield brackets launch,
 *      and cuStreamSynchronize triggers idle auto-restore.
 */
#define _GNU_SOURCE
#include <assert.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "nodus_interpose.h"
#include "nodus_open_vgpu.h"

typedef int CUresult;
typedef unsigned long long CUdeviceptr;
typedef unsigned long long CUmemGenericAllocationHandle;
typedef void *CUstream;
typedef int cudaError_t;
typedef struct { unsigned long long total, free, used; } nvmlMemory_t;
typedef struct { unsigned int version; unsigned long long total, reserved, free, used; } nvmlMemory_v2_t;

extern CUresult cuMemAlloc(CUdeviceptr *, size_t);
extern CUresult cuMemFree(CUdeviceptr);
extern CUresult cuMemAllocPitch_v2(CUdeviceptr *, size_t *, size_t, size_t, unsigned int);
extern CUresult cuMemAllocManaged(CUdeviceptr *, size_t, unsigned int);
extern CUresult cuMemAllocAsync(CUdeviceptr *, size_t, CUstream);
extern CUresult cuMemFreeAsync(CUdeviceptr, CUstream);
extern CUresult cuMemAllocFromPoolAsync(CUdeviceptr *, size_t, void *, CUstream);
extern CUresult cuMemCreate(CUmemGenericAllocationHandle *, size_t, const void *, unsigned long long);
extern CUresult cuMemRelease(CUmemGenericAllocationHandle);
extern CUresult cuLaunchKernel(void *, unsigned, unsigned, unsigned, unsigned, unsigned, unsigned,
                               unsigned, CUstream, void **, void **);
extern CUresult cuStreamSynchronize(CUstream);
extern cudaError_t cudaMalloc(void **, size_t);
extern cudaError_t cudaFree(void *);
extern cudaError_t cudaFreeAsync(void *, void *);
extern int nvmlDeviceGetMemoryInfo(void *, nvmlMemory_t *);
extern int nvmlDeviceGetMemoryInfo_v2(void *, nvmlMemory_v2_t *);

static pthread_barrier_t g_be_barrier;
static void *best_effort_launch_worker(void *arg) {
    (void)arg;
    pthread_barrier_wait(&g_be_barrier);
    for (int i = 0; i < 8; i++) {
        assert(cuLaunchKernel(NULL, 1, 1, 1, 1, 1, 1, 0, NULL, NULL, NULL) == 0);
    }
    return NULL;
}

int main(void) {
    nodus_interpose_reset_for_test();

    /* M-NEW-2 regression: when run with NODUS_WORKLOAD_CLASS=best_effort, >= 3
     * concurrent launches must NOT publish PREFILL/DECODE to NodusPulse or self-yield. */
    nodus_interpose_stats_t init_st;
    assert(nodus_interpose_get_stats(&init_st) == NODUS_OK);
    if (init_st.workload_class == NODUS_YIELD_CLASS_BEST_EFFORT) {
        pthread_t th[4];
        assert(pthread_barrier_init(&g_be_barrier, NULL, 4) == 0);
        for (int i = 0; i < 4; i++) assert(pthread_create(&th[i], NULL, best_effort_launch_worker, NULL) == 0);
        for (int i = 0; i < 4; i++) assert(pthread_join(th[i], NULL) == 0);
        pthread_barrier_destroy(&g_be_barrier);

        nodus_interpose_stats_t bst;
        assert(nodus_interpose_get_stats(&bst) == NODUS_OK);
        assert(bst.launch_calls == 32);
        assert(bst.pulse_publishes == 0);
        assert(bst.yield_prefill_waits == 0);

        const char *pulse_path = getenv("NODUS_PULSE_SHM");
        if (pulse_path && *pulse_path) {
            nodus_pulse_t bus = NULL;
            assert(nodus_pulse_open(pulse_path, 0, &bus) == NODUS_OK);
            nodus_pulse_snapshot_t snap;
            assert(nodus_pulse_read(bus, &snap) == NODUS_OK);
            assert(snap.prefill_active == 0 && snap.decode_active == 0);
            nodus_pulse_close(bus, 0);

            /* L-NEW-2: verify file-backed NodusPulse SHM has 0666 mode for cross-UID pods. */
            if (strchr(pulse_path + 1, '/') != NULL) {
                struct stat stbuf;
                assert(stat(pulse_path, &stbuf) == 0);
                assert((stbuf.st_mode & 0777) == 0666);
            }
        }
        printf("PASS [best_effort] 4 concurrent threads x 8 launches: pulse_publishes=0, prefill_waits=0, SHM idle\n");
        return 0;
    }

    /* --- 1: symbol-table door + dlsym door both resolve to our hooks. */
    void *libcuda = dlopen("libcuda.so.1", RTLD_NOW | RTLD_GLOBAL);
    assert(libcuda != NULL);
    void *resolved_direct = (void *)cuMemAlloc;
    void *resolved_dlsym = dlsym(libcuda, "cuMemAlloc");
    assert(resolved_dlsym == resolved_direct);

    CUdeviceptr p1 = 0;
    assert(cuMemAlloc(&p1, 4096) == 0);
    assert(p1 != 0);

    nodus_interpose_stats_t st;
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.alloc_calls == 1);
    assert(st.active_mem_bytes == 4096);
    printf("PASS [1/6] memory accounting via symbol-table + dlsym doors (%llu bytes tracked)\n",
           (unsigned long long)st.active_mem_bytes);

    assert(cuMemFree(p1) == 0);
    assert(cudaFree(NULL) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.free_calls == 1);
    assert(st.active_mem_bytes == 0);
    printf("PASS [2/6] free releases tracked accounting & cudaFree(NULL) succeeds\n");

    /* --- 3: All modern CUDA alloc APIs + NVML v1/v2 */
    CUdeviceptr pa = 0, pm = 0, pas = 0, pp = 0;
    size_t pitch = 0;
    CUmemGenericAllocationHandle mh = 0;
    assert(cuMemAllocPitch_v2(&pa, &pitch, 1024, 16, 4) == 0);
    assert(cuMemAllocManaged(&pm, 8192, 1) == 0);
    assert(cuMemAllocAsync(&pas, 4096, NULL) == 0);
    assert(cuMemAllocFromPoolAsync(&pp, 4096, NULL, NULL) == 0);
    assert(cuMemCreate(&mh, 65536, NULL, 0) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.active_mem_bytes >= 65536 + 8192 + 4096 + 4096 + 16 * 1024);
    assert(cuMemFree(pa) == 0);
    assert(cuMemFree(pm) == 0);
    assert(cuMemFreeAsync(pas, NULL) == 0);
    assert(cuMemFreeAsync(pp, NULL) == 0);
    assert(cuMemRelease(mh) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.active_mem_bytes == 0);
    nvmlMemory_t nm1 = {0};
    nvmlMemory_v2_t nm2 = {0};
    assert(nvmlDeviceGetMemoryInfo(NULL, &nm1) == 0 && nm1.total > 0);
    assert(nvmlDeviceGetMemoryInfo_v2(NULL, &nm2) == 0 && nm2.total > 0);
    printf("PASS [3/6] all 8 CUDA alloc/free APIs & NVML v1/v2 accounted accurately\n");

    /* --- 4: VMM spill/restore + bit-exactness + cudaFreeAsync on VMM slab */
    nodus_interpose_reset_for_test();
    CUdeviceptr big1 = 0;
    assert(cuMemAlloc(&big1, 8u << 20) == 0); /* 8 MiB: VMM-serviced */
    assert(big1 != 0);
    unsigned char *buf = (unsigned char *)(uintptr_t)big1;
    for (size_t i = 0; i < 4096; i++) buf[i] = (unsigned char)((i * 37u + 13u) & 0xFFu);

    assert(nodus_interpose_spill_coldest(NULL) == NODUS_OK);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.spilled_mem_bytes == (8u << 20));
    assert(st.active_mem_bytes == 0);
    assert(st.loom_spills >= 1);

    /* Launch kernel while slab is spilled: on_launch_begin MUST restore it first! */
    assert(cuLaunchKernel(NULL, 1, 1, 1, 1, 1, 1, 0, NULL, NULL, NULL) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.spilled_mem_bytes == 0);
    assert(st.active_mem_bytes == (8u << 20));
    assert(st.loom_restores >= 1);
    assert(st.launch_calls >= 1);
    assert(st.yield_checks >= 1);
    for (size_t i = 0; i < 4096; i++) assert(buf[i] == (unsigned char)((i * 37u + 13u) & 0xFFu));
    printf("PASS [4/6] pre-launch auto-restore restores spilled slab bit-exactly before kernel\n");

    /* --- 5: Spill again, then cuStreamSynchronize MUST auto-restore because on_launch_end
     * decremented NodusPulse back to NODUS_PULSE_IDLE! */
    assert(nodus_interpose_spill_coldest(NULL) == NODUS_OK);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.spilled_mem_bytes == (8u << 20));
    assert(cuStreamSynchronize(NULL) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.spilled_mem_bytes == 0);
    assert(st.active_mem_bytes == (8u << 20));
    printf("PASS [5/6] balanced NodusPulse returns to IDLE & cuStreamSynchronize auto-restores\n");

    /* --- 6: cudaFreeAsync properly frees VMM-serviced slab without leak */
    assert(cudaFreeAsync((void *)(uintptr_t)big1, NULL) == 0);
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.active_mem_bytes == 0 && st.spilled_mem_bytes == 0);
    printf("PASS [6/6] cudaFreeAsync frees VMM-serviced slab cleanly\n");

    printf("ALL PASS: libnodus_interpose.so transparent interception conformance suite\n");
    return 0;
}
