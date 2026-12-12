/* SPDX-License-Identifier: Apache-2.0
 * ABI-faithful mock libamdhip64.so for dlopen contract verification ONLY.
 * NOT physical hardware; verifies exact ROCm 6 enum indices, VMM structs,
 * hipExtStreamCreateWithCUMask upper-CU bitmask, DMA, peer copy, and scrub leak detection.
 */
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <mutex>
#include <new>
#include <sys/mman.h>
#include <vector>

namespace {

constexpr int kHipAttrAsyncEngineCount = 2;
constexpr int kHipAttrMultiprocessorCount = 63;
constexpr int kHipAttrVmmSupported = 89;

struct HipMemLocation { int type; int id; };
struct HipMemAllocationProp {
    int type;
    int requestedHandleTypes;
    HipMemLocation location;
    void *win32HandleMetaData;
    struct { unsigned char c; unsigned char r; unsigned short u; } allocFlags;
};
struct HipMemAccessDesc { HipMemLocation location; int flags; };

struct FakeStream {
    int dev{0};
    int prio{0};
    std::vector<uint32_t> cu_mask{};
};
struct FakeEvent {
    uint64_t seq{0};
};
struct FakePhysHandle {
    std::vector<uint8_t> backing{};
};

std::mutex g_mu;
int g_cur_dev = 0;
std::atomic<uint64_t> g_evt_seq{1};
std::atomic<uint32_t> g_cumask_calls{0};
std::atomic<uint32_t> g_last_cumask_popcount{0};
std::atomic<uint32_t> g_last_cumask_min_cu{0};
std::atomic<uint32_t> g_vmm_maps{0};
std::atomic<uint32_t> g_vmm_unmaps{0};
std::atomic<int> g_inject_scrub_leak{0};
std::map<void*, size_t> g_va_sizes;

}  // namespace

extern "C" {

/* Contract-test introspection hooks (not part of ROCm ABI) */
void fake_hip_set_inject_leak(int enable) { g_inject_scrub_leak.store(enable); }
uint32_t fake_hip_cumask_calls(void) { return g_cumask_calls.load(); }
uint32_t fake_hip_last_cumask_popcount(void) { return g_last_cumask_popcount.load(); }
uint32_t fake_hip_last_cumask_min_cu(void) { return g_last_cumask_min_cu.load(); }
uint32_t fake_hip_vmm_maps(void) { return g_vmm_maps.load(); }
uint32_t fake_hip_vmm_unmaps(void) { return g_vmm_unmaps.load(); }

int hipGetDeviceCount(int *count) {
    if (!count) return 1;
    *count = 2; /* 2 simulated CDNA3 devices for P2P + RCCL contract checks */
    return 0;
}

int hipSetDevice(int dev) {
    if (dev < 0 || dev >= 2) return 1;
    std::lock_guard<std::mutex> lk(g_mu);
    g_cur_dev = dev;
    return 0;
}

int hipDeviceGetName(char *name, int len, int dev) {
    if (!name || len <= 0 || dev < 0 || dev >= 2) return 1;
    std::snprintf(name, static_cast<size_t>(len), "FAKE-CONTRACT-MI300X-%d", dev);
    return 0;
}

int hipDeviceGetAttribute(int *pi, int attr, int dev) {
    if (!pi || dev < 0 || dev >= 2) return 1;
    if (attr == kHipAttrMultiprocessorCount) { *pi = 304; return 0; }
    if (attr == kHipAttrAsyncEngineCount)    { *pi = 4; return 0; }
    if (attr == kHipAttrVmmSupported)        { *pi = 1; return 0; }
    return 1;
}

int hipMemGetInfo(size_t *free_b, size_t *total_b) {
    if (free_b) *free_b = 180ULL << 30;
    if (total_b) *total_b = 192ULL << 30;
    return 0;
}

int hipDeviceGetStreamPriorityRange(int *least, int *greatest) {
    if (least) *least = 0;
    if (greatest) *greatest = -1;
    return 0;
}

int hipDeviceCanAccessPeer(int *can, int dev, int peer) {
    if (!can) return 1;
    *can = (dev != peer && dev >= 0 && dev < 2 && peer >= 0 && peer < 2) ? 1 : 0;
    return 0;
}

int hipDeviceEnablePeerAccess(int peer, unsigned int) {
    return (peer >= 0 && peer < 2) ? 0 : 1;
}

int hipStreamCreateWithPriority(void **st, unsigned int, int prio) {
    if (!st) return 1;
    *st = new (std::nothrow) FakeStream{g_cur_dev, prio, {}};
    return *st ? 0 : 2;
}

int hipExtStreamCreateWithCUMask(void **st, uint32_t cuMaskSize, const uint32_t *cuMask) {
    if (!st || cuMaskSize == 0 || !cuMask) return 1;
    auto *s = new (std::nothrow) FakeStream{};
    if (!s) return 2;
    s->dev = g_cur_dev;
    s->cu_mask.assign(cuMask, cuMask + cuMaskSize);
    uint32_t pop = 0;
    uint32_t min_cu = 0xFFFFFFFFU;
    for (uint32_t w = 0; w < cuMaskSize; ++w) {
        for (uint32_t b = 0; b < 32; ++b) {
            if (cuMask[w] & (1U << b)) {
                ++pop;
                const uint32_t cu = w * 32U + b;
                if (cu < min_cu) min_cu = cu;
            }
        }
    }
    g_cumask_calls.fetch_add(1);
    g_last_cumask_popcount.store(pop);
    g_last_cumask_min_cu.store(min_cu);
    *st = s;
    return 0;
}

int hipStreamDestroy(void *st) {
    delete reinterpret_cast<FakeStream *>(st);
    return 0;
}

int hipStreamSynchronize(void *st) {
    return st ? 0 : 1;
}

int hipEventCreate(void **ev) {
    if (!ev) return 1;
    *ev = new (std::nothrow) FakeEvent{0};
    return *ev ? 0 : 2;
}

int hipEventDestroy(void *ev) {
    delete reinterpret_cast<FakeEvent *>(ev);
    return 0;
}

int hipEventRecord(void *ev, void *) {
    if (!ev) return 1;
    reinterpret_cast<FakeEvent *>(ev)->seq = g_evt_seq.fetch_add(1);
    return 0;
}

int hipEventQuery(void *ev) {
    return ev ? 0 : 1;
}

int hipEventSynchronize(void *ev) {
    return ev ? 0 : 1;
}

int hipStreamWaitEvent(void *st, void *ev, unsigned int) {
    return (st && ev) ? 0 : 1;
}

int hipEventElapsedTime(float *ms, void *a, void *b) {
    if (!ms || !a || !b) return 1;
    const uint64_t sa = reinterpret_cast<FakeEvent *>(a)->seq;
    const uint64_t sb = reinterpret_cast<FakeEvent *>(b)->seq;
    *ms = (sb > sa) ? static_cast<float>(sb - sa) * 0.05f : 0.01f;
    return 0;
}

int hipMemGetAllocationGranularity(size_t *gran, const HipMemAllocationProp *prop, int) {
    if (!gran || !prop) return 1;
    if (prop->location.type != 1) return 1;
    *gran = 4096ULL; /* Small page-aligned gran for fast unit tests */
    return 0;
}

int hipMemAddressReserve(void **ptr, size_t size, size_t, void *, unsigned long long) {
    if (!ptr || size == 0) return 1;
    void *p = mmap(nullptr, size, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) return 2;
    std::lock_guard<std::mutex> lk(g_mu);
    g_va_sizes[p] = size;
    *ptr = p;
    return 0;
}

int hipMemAddressFree(void *ptr, size_t size) {
    if (!ptr) return 0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_va_sizes.erase(ptr);
    }
    return munmap(ptr, size) == 0 ? 0 : 1;
}

int hipMemCreate(void **handle, size_t size, const HipMemAllocationProp *prop, unsigned long long) {
    if (!handle || size == 0 || !prop) return 1;
    if (prop->type != 1 || prop->location.type != 1) return 1;
    auto *h = new (std::nothrow) FakePhysHandle{};
    if (!h) return 2;
    h->backing.resize(size, 0U);
    *handle = h;
    return 0;
}

int hipMemRelease(void *handle) {
    delete reinterpret_cast<FakePhysHandle *>(handle);
    return 0;
}

int hipMemMap(void *ptr, size_t size, size_t, void *handle, unsigned long long) {
    if (!ptr || !handle || size == 0) return 1;
    void *mapped = mmap(ptr, size, PROT_READ | PROT_WRITE,
                        MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
    if (mapped != ptr) return 1;
    g_vmm_maps.fetch_add(1);
    return 0;
}

int hipMemSetAccess(void *ptr, size_t size, const HipMemAccessDesc *desc, size_t count) {
    if (!ptr || !desc || count == 0 || size == 0) return 1;
    if (desc[0].location.type != 1 || desc[0].flags != 3) return 1;
    return mprotect(ptr, size, PROT_READ | PROT_WRITE) == 0 ? 0 : 1;
}

int hipMemUnmap(void *ptr, size_t size) {
    if (!ptr || size == 0) return 1;
    void *guard = mmap(ptr, size, PROT_NONE,
                       MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED, -1, 0);
    if (guard != ptr) return 1;
    g_vmm_unmaps.fetch_add(1);
    return 0;
}

int hipHostMalloc(void **ptr, size_t size, unsigned int) {
    if (!ptr || size == 0) return 1;
    *ptr = std::malloc(size);
    return *ptr ? 0 : 2;
}

int hipHostFree(void *ptr) {
    std::free(ptr);
    return 0;
}

int hipMemcpyAsync(void *dst, const void *src, size_t size, int, void *st) {
    if (!dst || !src || !st) return 1;
    std::memcpy(dst, src, size);
    return 0;
}

int hipMemcpyPeerAsync(void *dst, int, const void *src, int, size_t size, void *st) {
    if (!dst || !src || !st) return 1;
    std::memcpy(dst, src, size);
    return 0;
}

int hipMemsetAsync(void *dst, int val, size_t size, void *st) {
    if (!dst || !st) return 1;
    std::memset(dst, val, size);
    if (val == 0 && g_inject_scrub_leak.load() != 0 && size > 0) {
        static_cast<uint8_t *>(dst)[size / 2] = 0x5AU;
    }
    return 0;
}

}  // extern "C"
