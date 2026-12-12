/* SPDX-License-Identifier: MIT
 * Adapted from HabanaLabs SynapseAI Core (Copyright 2016-2021 HabanaLabs, Ltd.).
 * See README for the pinned ABI and check. No SynapseAI SDK headers needed.
 */
#ifndef NODUS_SYNAPSE_ABI_H
#define NODUS_SYNAPSE_ABI_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

typedef uint32_t synDeviceId;
typedef struct InternalStreamHandle* synStreamHandle;
typedef struct InternalRecipeHandle* synRecipeHandle;
// The public C ABI passes these enums as 32-bit values. Only values used here
// are named. Keep vendor failures opaque rather than guessing their meaning.
typedef enum { synSuccess = 0, synInvalidArgument = 1, synFail = 26, NODUS_SYN_STATUS_MAX = 2147483647 } synStatus;
typedef enum { STREAM_TYPE_COPY_DEVICE_TO_HOST = 0, STREAM_TYPE_COMPUTE = 3 } synStreamType;
typedef enum { HOST_TO_DRAM = 0, DRAM_TO_HOST = 1, DRAM_TO_DRAM = 2 } synDmaDir;
typedef enum { DATA_TENSOR = 0, TENSOR_TYPE_MAX = 5 } synTensorType;
enum { SYN_MAX_TENSOR_DIM = 5 };
typedef struct {
    const char* tensorName;
    uint64_t pTensorAddress;
    synTensorType tensorType;
    uint32_t tensorSize[SYN_MAX_TENSOR_DIM];
} synLaunchTensorInfo;

synStatus synInitialize(void);
synStatus synDestroy(void);
synStatus synDeviceAcquire(synDeviceId*, const char*);
synStatus synDeviceRelease(synDeviceId);
synStatus synStreamCreate(synStreamHandle*, synDeviceId, synStreamType, uint32_t);
synStatus synStreamDestroy(synStreamHandle);
synStatus synStreamSynchronize(synStreamHandle);
synStatus synLaunch(synStreamHandle, const synLaunchTensorInfo*, uint32_t, uint64_t, synRecipeHandle);
synStatus synDeviceMalloc(synDeviceId, uint64_t, uint64_t, uint32_t, uint64_t*);
synStatus synDeviceFree(synDeviceId, uint64_t, uint32_t);
synStatus synMemsetD8Async(uint64_t, unsigned char, size_t, synStreamHandle);
synStatus synMemCopyAsync(synStreamHandle, uint64_t, uint64_t, uint64_t, synDmaDir);
synStatus synHostMalloc(synDeviceId, uint64_t, uint32_t, void**);
synStatus synHostFree(synDeviceId, const void*, uint32_t);

#ifdef __cplusplus
}
#endif
#endif
