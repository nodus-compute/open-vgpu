/* SPDX-License-Identifier: Apache-2.0
 * ABI-faithful mock libnrt.so (AWS Neuron) for dlopen contract verification ONLY.
 * Exercises real-silicon fast-path symbols: nrt_tensor_memset, nrt_tensor_copy,
 * nrt_pinned_malloc/free, nrt_get_instance_info, and nrt_get_vnc_memory_stats.
 */
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

namespace {
struct FakeTensor {
    int vnc{0};
    std::vector<uint8_t> hbm{};
};
struct NrtInstanceInfo {
    uint32_t family;
    uint32_t size;
    char arch_name[16];
    char device_revision[8];
};
struct NrtVncMemStats {
    size_t bytes_used;
    size_t bytes_limit;
};
std::atomic<int> g_init_count{0};
std::atomic<int> g_inject_leak{0};
std::atomic<uint32_t> g_memset_calls{0};
std::atomic<uint32_t> g_copy_calls{0};
std::atomic<uint32_t> g_pinned_calls{0};
std::atomic<size_t> g_bytes_used{0};
}

extern "C" {

void fake_nrt_set_inject_leak(int enable) { g_inject_leak.store(enable); }
int fake_nrt_init_count(void) { return g_init_count.load(); }
uint32_t fake_nrt_memset_calls(void) { return g_memset_calls.load(); }
uint32_t fake_nrt_copy_calls(void) { return g_copy_calls.load(); }
uint32_t fake_nrt_pinned_calls(void) { return g_pinned_calls.load(); }

int nrt_init(int, const char *, const char *) {
    g_init_count.fetch_add(1);
    return 0;
}

void nrt_close(void) {
    g_init_count.fetch_sub(1);
}

int nrt_get_total_nc_count(uint32_t *out) {
    if (!out) return 2;
    *out = 2U; /* trn1.2xlarge has 2 NeuronCores */
    return 0;
}

int nrt_get_visible_nc_count(uint32_t *out) {
    if (!out) return 2;
    *out = 2U;
    return 0;
}

int nrt_get_instance_info(NrtInstanceInfo *info, size_t sz) {
    if (!info || sz < sizeof(NrtInstanceInfo)) return 2;
    std::memset(info, 0, sizeof(*info));
    info->family = 2U; /* Trainium1 */
    info->size = 2U;
    std::snprintf(info->arch_name, sizeof(info->arch_name), "neuroncore-v2");
    std::snprintf(info->device_revision, sizeof(info->device_revision), "v2");
    return 0;
}

int nrt_get_vnc_memory_stats(uint32_t, NrtVncMemStats *stats, size_t sz, size_t *out_sz) {
    if (!stats || sz < sizeof(NrtVncMemStats)) return 2;
    stats->bytes_used = g_bytes_used.load();
    stats->bytes_limit = 16ULL << 30;
    if (out_sz) *out_sz = sizeof(NrtVncMemStats);
    return 0;
}

int nrt_tensor_allocate(int placement, int vnc, size_t size, const char *, void **out_tensor) {
    if (placement != 0 || size == 0 || !out_tensor) return 2;
    auto *t = new (std::nothrow) FakeTensor{};
    if (!t) return 4;
    t->vnc = vnc;
    t->hbm.resize(size, 0U);
    g_bytes_used.fetch_add(size);
    *out_tensor = t;
    return 0;
}

void nrt_tensor_free(void **tensor) {
    if (!tensor || !*tensor) return;
    auto *t = reinterpret_cast<FakeTensor *>(*tensor);
    g_bytes_used.fetch_sub(t->hbm.size());
    delete t;
    *tensor = nullptr;
}

int nrt_tensor_write(void *tensor, const void *buf, size_t offset, size_t size) {
    if (!tensor || !buf) return 2;
    auto *t = reinterpret_cast<FakeTensor *>(tensor);
    if (offset > t->hbm.size() || size > t->hbm.size() - offset) return 2;
    std::memcpy(t->hbm.data() + offset, buf, size);
    if (g_inject_leak.load() != 0 && size > 0) {
        const auto *b = static_cast<const uint8_t *>(buf);
        if (b[0] == 0U) t->hbm[offset + size / 2] = 0xA5U;
    }
    return 0;
}

int nrt_tensor_read(const void *tensor, void *buf, size_t offset, size_t size) {
    if (!tensor || !buf) return 2;
    const auto *t = reinterpret_cast<const FakeTensor *>(tensor);
    if (offset > t->hbm.size() || size > t->hbm.size() - offset) return 2;
    std::memcpy(buf, t->hbm.data() + offset, size);
    return 0;
}

int nrt_tensor_copy(const void *src_tensor, size_t src_off, void *dst_tensor, size_t dst_off, size_t size) {
    if (!src_tensor || !dst_tensor) return 2;
    const auto *s = reinterpret_cast<const FakeTensor *>(src_tensor);
    auto *d = reinterpret_cast<FakeTensor *>(dst_tensor);
    if (src_off > s->hbm.size() || size > s->hbm.size() - src_off) return 2;
    if (dst_off > d->hbm.size() || size > d->hbm.size() - dst_off) return 2;
    std::memcpy(d->hbm.data() + dst_off, s->hbm.data() + src_off, size);
    g_copy_calls.fetch_add(1U);
    return 0;
}

int nrt_tensor_memset(void *tensor, uint64_t offset, int value, size_t size) {
    if (!tensor) return 2;
    auto *t = reinterpret_cast<FakeTensor *>(tensor);
    if (offset > t->hbm.size() || size > t->hbm.size() - offset) return 2;
    std::memset(t->hbm.data() + offset, value, size);
    if (g_inject_leak.load() != 0 && value == 0 && size > 0) {
        t->hbm[offset + size / 2] = 0xA5U;
    }
    g_memset_calls.fetch_add(1U);
    return 0;
}

void* nrt_pinned_malloc(size_t size, int) {
    if (size == 0) return nullptr;
    g_pinned_calls.fetch_add(1U);
    return std::calloc(1, size);
}

void nrt_pinned_free(void *ptr) {
    std::free(ptr);
}

}  // extern "C"
