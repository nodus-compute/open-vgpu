/* SPDX-License-Identifier: Apache-2.0 */
#ifndef NODUS_OPEN_VGPU_INTERNAL_HPP
#define NODUS_OPEN_VGPU_INTERNAL_HPP

#include "../include/nodus_open_vgpu.h"
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

struct nodus_ctx {
    const nodus_bind_vtable_t *hal;
    nodus_bind_device_t dev;
    nodus_device_info_t info;
};

namespace nodus::internal {

inline uint64_t monotonic_ns() noexcept {
    const auto now = std::chrono::steady_clock::now().time_since_epoch();
    return static_cast<uint64_t>(
        std::chrono::duration_cast<std::chrono::nanoseconds>(now).count());
}

inline double elapsed_ms(uint64_t start_ns, uint64_t end_ns) noexcept {
    if (end_ns <= start_ns) return 0.0;
    return static_cast<double>(end_ns - start_ns) / 1.0e6;
}

/* Portable + SSE4.2 hardware-accelerated CRC32C (Castagnoli) */
uint32_t crc32c_chunk(const void *data, size_t len) noexcept;
void crc32c_chunks_parallel(const uint8_t *base, size_t total_bytes,
                            uint32_t num_chunks, uint32_t *out_crcs);

/* Pure-C++20 FIPS 180-4 SHA-256 */
void sha256_bytes(const void *data, size_t len, uint8_t out[32]) noexcept;

}  // namespace nodus::internal

#endif /* NODUS_OPEN_VGPU_INTERNAL_HPP */
