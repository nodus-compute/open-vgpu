/* SPDX-License-Identifier: Apache-2.0
 * Chip-agnostic CRC32C (Castagnoli, SSE4.2 + multi-threaded) and FIPS 180-4 SHA-256.
 * ZERO vendor accelerator headers. ZERO commercial dependencies.
 */
#include "internal.hpp"
#include <algorithm>
#include <cstring>
#include <mutex>
#include <thread>
#include <vector>

#if defined(__x86_64__) && (defined(__linux__) || defined(__APPLE__))
#include <nmmintrin.h>
#endif

namespace nodus::internal {

namespace {

uint32_t g_crc32c_table[256];
std::once_flag g_crc_once;

void init_crc32c_table() {
    for (uint32_t i = 0; i < 256U; ++i) {
        uint32_t c = i;
        for (int b = 0; b < 8; ++b) {
            c = (c & 1U) ? (0x82F63B78U ^ (c >> 1)) : (c >> 1);
        }
        g_crc32c_table[i] = c;
    }
}

#if defined(__x86_64__) && defined(__linux__)
__attribute__((target("sse4.2"))) uint32_t crc32c_sse42(const uint8_t *p, size_t len) noexcept {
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

uint32_t crc32c_scalar(const uint8_t *p, size_t len) noexcept {
    std::call_once(g_crc_once, init_crc32c_table);
    uint32_t crc = 0xFFFFFFFFU;
    for (size_t i = 0; i < len; ++i) {
        crc = (crc >> 8) ^ g_crc32c_table[(crc ^ p[i]) & 0xFFU];
    }
    return ~crc;
}

constexpr uint32_t K256[64] = {
    0x428a2f98U,0x71374491U,0xb5c0fbcfU,0xe9b5dba5U,0x3956c25bU,0x59f111f1U,0x923f82a4U,0xab1c5ed5U,
    0xd807aa98U,0x12835b01U,0x243185beU,0x550c7dc3U,0x72be5d74U,0x80deb1feU,0x9bdc06a7U,0xc19bf174U,
    0xe49b69c1U,0xefbe4786U,0x0fc19dc6U,0x240ca1ccU,0x2de92c6fU,0x4a7484aaU,0x5cb0a9dcU,0x76f988daU,
    0x983e5152U,0xa831c66dU,0xb00327c8U,0xbf597fc7U,0xc6e00bf3U,0xd5a79147U,0x06ca6351U,0x14292967U,
    0x27b70a85U,0x2e1b2138U,0x4d2c6dfcU,0x53380d13U,0x650a7354U,0x766a0abbU,0x81c2c92eU,0x92722c85U,
    0xa2bfe8a1U,0xa81a664bU,0xc24b8b70U,0xc76c51a3U,0xd192e819U,0xd6990624U,0xf40e3585U,0x106aa070U,
    0x19a4c116U,0x1e376c08U,0x2748774cU,0x34b0bcb5U,0x391c0cb3U,0x4ed8aa4aU,0x5b9cca4fU,0x682e6ff3U,
    0x748f82eeU,0x78a5636fU,0x84c87814U,0x8cc70208U,0x90befffaU,0xa4506cebU,0xbef9a3f7U,0xc67178f2U
};

inline uint32_t rotr(uint32_t x, uint32_t n) noexcept { return (x >> n) | (x << (32U - n)); }

void sha256_transform(uint32_t st[8], const uint8_t blk[64]) noexcept {
    uint32_t w[64];
    for (int i = 0; i < 16; ++i) {
        w[i] = (uint32_t(blk[4*i]) << 24) | (uint32_t(blk[4*i+1]) << 16) |
               (uint32_t(blk[4*i+2]) << 8) | uint32_t(blk[4*i+3]);
    }
    for (int i = 16; i < 64; ++i) {
        const uint32_t s0 = rotr(w[i-15], 7) ^ rotr(w[i-15], 18) ^ (w[i-15] >> 3);
        const uint32_t s1 = rotr(w[i-2], 17) ^ rotr(w[i-2], 19) ^ (w[i-2] >> 10);
        w[i] = w[i-16] + s0 + w[i-7] + s1;
    }
    uint32_t a=st[0], b=st[1], c=st[2], d=st[3], e=st[4], f=st[5], g=st[6], h=st[7];
    for (int i = 0; i < 64; ++i) {
        const uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const uint32_t ch = (e & f) ^ ((~e) & g);
        const uint32_t t1 = h + S1 + ch + K256[i] + w[i];
        const uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        const uint32_t t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    st[0]+=a; st[1]+=b; st[2]+=c; st[3]+=d; st[4]+=e; st[5]+=f; st[6]+=g; st[7]+=h;
}

}  // namespace

uint32_t crc32c_chunk(const void *data, size_t len) noexcept {
    const auto *p = static_cast<const uint8_t *>(data);
#if defined(__x86_64__) && defined(__linux__)
    if (__builtin_cpu_supports("sse4.2")) {
        return crc32c_sse42(p, len);
    }
#endif
    return crc32c_scalar(p, len);
}

void crc32c_chunks_parallel(const uint8_t *base, size_t total_bytes,
                            uint32_t num_chunks, uint32_t *out_crcs) {
    if (!base || !out_crcs || num_chunks == 0) return;
    const unsigned hw = std::max(1U, std::min(8U, std::thread::hardware_concurrency()));
    if (total_bytes < (4ULL << 20) || num_chunks < 2 || hw <= 1) {
        for (uint32_t c = 0; c < num_chunks; ++c) {
            const size_t from = (total_bytes * c) / num_chunks;
            const size_t to   = (total_bytes * (c + 1U)) / num_chunks;
            out_crcs[c] = crc32c_chunk(base + from, to - from);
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
                out_crcs[c] = crc32c_chunk(base + from, to - from);
            }
        });
    }
    for (auto &t : pool) t.join();
}

void sha256_bytes(const void *data, size_t len, uint8_t out[32]) noexcept {
    uint32_t st[8] = {
        0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
        0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U
    };
    const auto *p = static_cast<const uint8_t *>(data);
    size_t off = 0;
    while (off + 64 <= len) {
        sha256_transform(st, p + off);
        off += 64;
    }
    uint8_t tail[128]{};
    const size_t rem = len - off;
    if (rem > 0) std::memcpy(tail, p + off, rem);
    tail[rem] = 0x80U;
    const size_t total_blk = (rem < 56) ? 64 : 128;
    const uint64_t bit_len = static_cast<uint64_t>(len) * 8ULL;
    for (int i = 0; i < 8; ++i) {
        tail[total_blk - 1 - i] = static_cast<uint8_t>((bit_len >> (i * 8)) & 0xFFU);
    }
    sha256_transform(st, tail);
    if (total_blk == 128) sha256_transform(st, tail + 64);
    for (int i = 0; i < 8; ++i) {
        out[4*i]   = static_cast<uint8_t>((st[i] >> 24) & 0xFFU);
        out[4*i+1] = static_cast<uint8_t>((st[i] >> 16) & 0xFFU);
        out[4*i+2] = static_cast<uint8_t>((st[i] >> 8) & 0xFFU);
        out[4*i+3] = static_cast<uint8_t>(st[i] & 0xFFU);
    }
}

}  // namespace nodus::internal

extern "C" {

uint32_t nodus_crc32c_host(const void *data, size_t len) {
    if (!data && len > 0) return 0U;
    return nodus::internal::crc32c_chunk(data, len);
}

}  // extern "C"
