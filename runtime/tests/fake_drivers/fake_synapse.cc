/* SPDX-License-Identifier: Apache-2.0
 * ABI-faithful mock libSynapse.so (Intel Gaudi) for dlopen contract verification ONLY.
 */
#include "../../hal/abi/nodus_synapse_abi.h"
#include <atomic>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <new>
#include <vector>

struct InternalStreamHandle { synDeviceId dev; synStreamType type; };

namespace {
std::mutex g_mu;
uint64_t g_next_dram = 0x10000000ULL;
std::map<uint64_t, std::vector<uint8_t>> g_dram;
std::atomic<int> g_init_refs{0};
std::atomic<int> g_inject_leak{0};

uint8_t* resolve_dram_locked(uint64_t addr, size_t sz) {
    auto it = g_dram.upper_bound(addr);
    if (it == g_dram.begin()) return nullptr;
    --it;
    const uint64_t off = addr - it->first;
    if (off > it->second.size() || sz > it->second.size() - off) return nullptr;
    return it->second.data() + off;
}
}  // namespace

extern "C" {

void fake_syn_set_inject_leak(int enable) { g_inject_leak.store(enable); }
int fake_syn_init_refs(void) { return g_init_refs.load(); }

synStatus synInitialize(void) {
    g_init_refs.fetch_add(1);
    return synSuccess;
}
synStatus synDestroy(void) {
    g_init_refs.fetch_sub(1);
    return synSuccess;
}
synStatus synDeviceGetCount(uint32_t *out) {
    if (!out) return synInvalidArgument;
    *out = 2U;
    return synSuccess;
}
synStatus synDeviceAcquire(synDeviceId *id, const char *) {
    if (!id) return synInvalidArgument;
    *id = 0U;
    return synSuccess;
}
synStatus synDeviceRelease(synDeviceId) { return synSuccess; }
synStatus synDeviceGetMemoryInfo(synDeviceId, uint64_t *free_b, uint64_t *total_b) {
    if (free_b) *free_b = 90ULL << 30;
    if (total_b) *total_b = 96ULL << 30;
    return synSuccess;
}
synStatus synStreamCreate(synStreamHandle *st, synDeviceId dev, synStreamType type, uint32_t) {
    if (!st) return synInvalidArgument;
    *st = new (std::nothrow) InternalStreamHandle{dev, type};
    return *st ? synSuccess : synFail;
}
synStatus synStreamDestroy(synStreamHandle st) {
    delete st;
    return synSuccess;
}
synStatus synStreamSynchronize(synStreamHandle st) {
    return st ? synSuccess : synInvalidArgument;
}
synStatus synDeviceMalloc(synDeviceId, uint64_t size, uint64_t, uint32_t, uint64_t *out_addr) {
    if (!out_addr || size == 0) return synInvalidArgument;
    std::lock_guard<std::mutex> lk(g_mu);
    const uint64_t addr = g_next_dram;
    g_next_dram += ((size + 4095ULL) & ~4095ULL) + 4096ULL;
    g_dram[addr] = std::vector<uint8_t>(static_cast<size_t>(size), 0U);
    *out_addr = addr;
    return synSuccess;
}
synStatus synDeviceFree(synDeviceId, uint64_t addr, uint32_t) {
    std::lock_guard<std::mutex> lk(g_mu);
    g_dram.erase(addr);
    return synSuccess;
}
synStatus synHostMalloc(synDeviceId, uint64_t size, uint32_t, void **out_ptr) {
    if (!out_ptr || size == 0) return synInvalidArgument;
    *out_ptr = std::malloc(static_cast<size_t>(size));
    return *out_ptr ? synSuccess : synFail;
}
synStatus synHostFree(synDeviceId, const void *ptr, uint32_t) {
    std::free(const_cast<void *>(ptr));
    return synSuccess;
}
synStatus synMemCopyAsync(synStreamHandle st, uint64_t src, uint64_t size, uint64_t dst, synDmaDir dir) {
    if (!st || size == 0) return synInvalidArgument;
    std::lock_guard<std::mutex> lk(g_mu);
    if (dir == HOST_TO_DRAM) {
        uint8_t *d = resolve_dram_locked(dst, static_cast<size_t>(size));
        if (!d) return synInvalidArgument;
        std::memcpy(d, reinterpret_cast<const void *>(src), static_cast<size_t>(size));
        return synSuccess;
    }
    if (dir == DRAM_TO_HOST) {
        uint8_t *s = resolve_dram_locked(src, static_cast<size_t>(size));
        if (!s) return synInvalidArgument;
        std::memcpy(reinterpret_cast<void *>(dst), s, static_cast<size_t>(size));
        return synSuccess;
    }
    uint8_t *s = resolve_dram_locked(src, static_cast<size_t>(size));
    uint8_t *d = resolve_dram_locked(dst, static_cast<size_t>(size));
    if (!s || !d) return synInvalidArgument;
    std::memcpy(d, s, static_cast<size_t>(size));
    return synSuccess;
}
synStatus synMemsetD8Async(uint64_t dst, unsigned char val, size_t size, synStreamHandle st) {
    if (!st || size == 0) return synInvalidArgument;
    std::lock_guard<std::mutex> lk(g_mu);
    uint8_t *d = resolve_dram_locked(dst, size);
    if (!d) return synInvalidArgument;
    std::memset(d, val, size);
    if (val == 0U && g_inject_leak.load() != 0) {
        d[size / 2] = 0x33U;
    }
    return synSuccess;
}

}  // extern "C"
