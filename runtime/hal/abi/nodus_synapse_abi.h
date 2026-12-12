/* SPDX-License-Identifier: MIT
 * Adapted from HabanaLabs SynapseAI Core (Copyright (c) 2016-2021 HabanaLabs, Ltd.).
 * No SynapseAI SDK headers needed.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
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
