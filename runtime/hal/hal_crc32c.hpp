/* SPDX-License-Identifier: Apache-2.0
 * Hardware-accelerated (x86_64 SSE4.2) + portable scalar Castagnoli CRC32C
 * and FIPS 180-4 SHA-256 helpers shared across non-NVIDIA HAL plugins.
 * Matches research/open_vgpu_fabric/core/attestation.cc bit-for-bit.
 */
#ifndef NODUS_NON_NVIDIA_CRC32C_HPP
#define NODUS_NON_NVIDIA_CRC32C_HPP

#include <algorithm>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <thread>
#include <vector>

#if defined(__x86_64__) && defined(__linux__)
#include <nmmintrin.h>
#endif

namespace nodus::hal_util {

inline uint64_t monotonic_ns() noexcept {
    const auto now = std::chrono::steady_clock::now().time_since_epoch();
    return static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::nanoseconds>(now).count());
}

inline uint32_t crc32c_scalar(const uint8_t *p, size_t len) noexcept {
    static uint32_t tbl[256];
    static std::once_flag once;
    std::call_once(once, []() {
        for (uint32_t i = 0; i < 256U; ++i) {
            uint32_t c = i;
            for (int b = 0; b < 8; ++b) {
                c = (c & 1U) ? (0x82F63B78U ^ (c >> 1)) : (c >> 1);
            }
            tbl[i] = c;
        }
    });
    uint32_t crc = 0xFFFFFFFFU;
    for (size_t i = 0; i < len; ++i) {
        crc = (crc >> 8) ^ tbl[(crc ^ p[i]) & 0xFFU];
    }
    return ~crc;
}

#if defined(__x86_64__) && defined(__linux__)
__attribute__((target("sse4.2")))
inline uint32_t crc32c_sse42(const uint8_t *p, size_t len) noexcept {
    uint64_t crc = 0xFFFFFFFFULL;
    size_t i = 0;
    for (; i + 8 <= len; i += 8) {
        uint64_t w;
        std::memcpy(&w, p + i, sizeof(w));
        crc = _mm_crc32_u64(crc, w);
    }
    for (; i < len; ++i) {
        crc = _mm_crc32_u8(static_cast<uint32_t>(crc), p[i]);
    }
    return static_cast<uint32_t>(~crc);
}
#endif

inline uint32_t crc32c_bytes(const void *data, size_t len) noexcept {
    if (!data || len == 0) return 0U;
    const auto *p = static_cast<const uint8_t *>(data);
#if defined(__x86_64__) && defined(__linux__)
    if (__builtin_cpu_supports("sse4.2")) {
        return crc32c_sse42(p, len);
    }
#endif
    return crc32c_scalar(p, len);
}

inline void crc32c_chunks_parallel(const uint8_t *base, size_t total_bytes,
                                   uint32_t num_chunks, uint32_t *out_crcs) {
    if (!base || !out_crcs || num_chunks == 0) return;
    const unsigned hw = std::max(1U, std::min(16U, std::thread::hardware_concurrency()));
    if (total_bytes < (4ULL << 20) || num_chunks < 2 || hw <= 1) {
        for (uint32_t c = 0; c < num_chunks; ++c) {
            const size_t from = (total_bytes * c) / num_chunks;
            const size_t to   = (total_bytes * (c + 1U)) / num_chunks;
            out_crcs[c] = crc32c_bytes(base + from, to - from);
        }
        return;
    }
    const uint32_t workers = std::min<uint32_t>(hw, num_chunks);
    std::vector<std::thread> pool;
    pool.reserve(workers);
    for (uint32_t w = 0; w < workers; ++w) {
        pool.emplace_back([=]() {
            for (uint32_t c = w; c < num_chunks; c += workers) {
                const size_t from = (total_bytes * c) / num_chunks;
                const size_t to   = (total_bytes * (c + 1U)) / num_chunks;
                out_crcs[c] = crc32c_bytes(base + from, to - from);
            }
        });
    }
    for (auto &t : pool) t.join();
}

inline uint64_t count_nonzero_bytes(const uint8_t *p, size_t len) noexcept {
    uint64_t nz = 0;
    size_t i = 0;
    for (; i + 8 <= len; i += 8) {
        uint64_t w;
        std::memcpy(&w, p + i, sizeof(w));
        if (w != 0ULL) {
            for (size_t b = 0; b < 8; ++b) {
                nz += (p[i + b] != 0U) ? 1ULL : 0ULL;
            }
        }
    }
    for (; i < len; ++i) {
        nz += (p[i] != 0U) ? 1ULL : 0ULL;
    }
    return nz;
}

}  // namespace nodus::hal_util
#endif /* NODUS_NON_NVIDIA_CRC32C_HPP */
