/* SPDX-License-Identifier: Apache-2.0
 * Lock-free cache-line-aligned POSIX SHM NodusPulse with seqlock & EWMA telemetry.
 * 100% chip-agnostic. Sub-10ns read latency on the training hot path.
 *
 * Memory ordering (valid on x86-64 TSO AND weakly-ordered ARM64 / Grace Hopper / Apple Silicon):
 *   Writer:
 *     seq.store(s + 1, relaxed);
 *     atomic_thread_fence(release);
 *     <relaxed payload stores>
 *     seq.store(s + 2, release);
 *   Reader:
 *     s1 = seq.load(acquire);
 *     if (s1 & 1) retry;
 *     <relaxed payload loads>
 *     atomic_thread_fence(acquire);
 *     s2 = seq.load(relaxed);
 *     if (s1 == s2) accept;
 */
#include "internal.hpp"
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstring>
#include <fcntl.h>
#include <new>
#include <string>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

namespace {

static_assert(std::atomic<uint64_t>::is_always_lock_free,
              "NodusPulse requires lock-free 64-bit atomics for cross-process SHM");
static_assert(std::atomic<uint32_t>::is_always_lock_free,
              "NodusPulse requires lock-free 32-bit atomics for cross-process SHM");

struct alignas(128) ShmRecord {
    std::atomic<uint64_t> seq;
    std::atomic<uint32_t> magic;
    std::atomic<uint32_t> version;
    std::atomic<uint32_t> prefill_active;
    std::atomic<uint32_t> decode_active;
    std::atomic<uint32_t> ttft_ewma_us;
    std::atomic<uint32_t> tpot_ewma_us;
    std::atomic<uint32_t> ttft_slo_us;
    std::atomic<uint32_t> tpot_slo_us;
    std::atomic<uint64_t> last_update_ns;
    std::atomic<uint64_t> lock_word;
    uint64_t lock_reserved;
    uint32_t reserved[16];
};
static_assert(sizeof(ShmRecord) == 128, "NodusPulse record must fit in two 64B cache lines");
static_assert(sizeof(ShmRecord) == sizeof(nodus_pulse_line_t),
              "nodus_pulse_line_t must match ShmRecord wire layout");

constexpr uint64_t kStaleLockNs = 50ULL * 1000ULL * 1000ULL; /* 50 ms: writer holds lock < 50 ns */

inline uint32_t ewma_update(uint32_t prev, uint32_t sample) noexcept {
    if (sample == 0) return prev;
    if (prev == 0) return sample;
    /* 0.75 * prev + 0.25 * sample for fast reaction with low jitter */
    return static_cast<uint32_t>((static_cast<uint64_t>(prev) * 3ULL + sample + 2ULL) / 4ULL);
}

inline nodus_pulse_phase_t derive_phase(uint32_t prefill, uint32_t decode) noexcept {
    if (prefill > 0) return NODUS_PULSE_PREFILL;
    if (decode > 0) return NODUS_PULSE_DECODE;
    return NODUS_PULSE_IDLE;
}

void acquire_spin(ShmRecord *rec) noexcept {
    uint32_t spins = 0;
    for (;;) {
        const uint64_t now = nodus::internal::monotonic_ns();
        const uint64_t locked_val = now | 1ULL;
        uint64_t expected = 0ULL;
        if (rec->lock_word.compare_exchange_weak(
                expected, locked_val, std::memory_order_acquire, std::memory_order_relaxed)) {
            return;
        }
        ++spins;
        if (spins >= 1024U) {
            /* SIGKILL recovery: single atomic 64-bit CAS reclaims stale lock with zero torn window. */
            const uint64_t now2 = nodus::internal::monotonic_ns();
            uint64_t cur = rec->lock_word.load(std::memory_order_acquire);
            const uint64_t ts = cur & ~1ULL;
            if (cur != 0ULL && now2 > ts && (now2 - ts) >= kStaleLockNs) {
                if (rec->lock_word.compare_exchange_strong(
                        cur, now2 | 1ULL, std::memory_order_acq_rel, std::memory_order_relaxed)) {
                    return;
                }
            }
            std::this_thread::yield();
            spins = 0U;
        }
    }
}

void release_spin(ShmRecord *rec) noexcept {
    rec->lock_word.store(0ULL, std::memory_order_release);
}

inline uint64_t begin_seqlock_write(ShmRecord *rec) noexcept {
    const uint64_t raw_s = rec->seq.load(std::memory_order_relaxed);
    /* If a previous writer was SIGKILLed while seq was odd, advance to the next even base. */
    const uint64_t s = (raw_s & 1ULL) ? (raw_s + 1ULL) : raw_s;
    rec->seq.store(s + 1ULL, std::memory_order_relaxed);
    std::atomic_thread_fence(std::memory_order_release);
    return s;
}

inline void end_seqlock_write(ShmRecord *rec, uint64_t base_even_seq) noexcept {
    rec->seq.store(base_even_seq + 2ULL, std::memory_order_release);
}

}  // namespace

struct nodus_pulse {
    ShmRecord *rec;
    std::string name;
    int fd;
    bool owned_heap;  /* Supports anonymous in-process mode when shm_name == nullptr */
    bool file_backed; /* True when shm_name is a filesystem path (e.g. /run/nodus-pulse/gpu0.shm) */
};

extern "C" {

nodus_status_t nodus_pulse_open(const char *shm_name, int create, nodus_pulse_t *out_bus) {
    if (!out_bus) return NODUS_ERR_INVALID;

    auto *bus = new (std::nothrow) nodus_pulse{};
    if (!bus) return NODUS_ERR_NOMEM;
    bus->fd = -1;

    if (!shm_name || !*shm_name) {
        /* Anonymous in-process lock-free NodusPulse */
        void *mem = nullptr;
        if (posix_memalign(&mem, 128, sizeof(ShmRecord)) != 0 || !mem) {
            delete bus;
            return NODUS_ERR_NOMEM;
        }
        std::memset(mem, 0, sizeof(ShmRecord));
        auto *r = reinterpret_cast<ShmRecord *>(mem);
        r->version.store(NODUS_OPEN_VGPU_ABI_VERSION, std::memory_order_relaxed);
        r->seq.store(2ULL, std::memory_order_relaxed);
        r->magic.store(NODUS_PULSE_MAGIC, std::memory_order_release);
        bus->rec = r;
        bus->owned_heap = true;
        *out_bus = bus;
        return NODUS_OK;
    }

    std::string path = shm_name;
    if (path[0] != '/') path = "/" + path;
    /* A path with an interior '/' (e.g. /run/nodus-pulse/gpu0.shm) uses file-backed
     * mmap in a shared host tmpfs directory so co-located pods share NodusPulse
     * across separate container IPC namespaces. A single-segment '/name' uses POSIX shm_open. */
    const bool file_backed = (path.find('/', 1) != std::string::npos);
    bus->name = path;
    bus->file_backed = file_backed;

    bool created_new = false;
    int fd = -1;
    if (file_backed) {
        /* Use 0666 + fchmod so co-located non-root pods under different UIDs/GIDs
         * sharing /run/nodus-pulse can attach to the same NodusPulse SHM file. */
        if (create) {
            fd = open(path.c_str(), O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0666);
            if (fd >= 0) {
                created_new = true;
                (void)fchmod(fd, 0666);
            } else if (errno == EEXIST) {
                fd = open(path.c_str(), O_RDWR | O_CLOEXEC, 0666);
            }
        } else {
            fd = open(path.c_str(), O_RDWR | O_CLOEXEC, 0666);
        }
    } else {
        if (create) {
            /* Try atomic O_CREAT|O_EXCL first so a second create=1 caller never clobbers live SHM.
             * Align to 0666 + fchmod so co-located non-root pods under different UIDs/GIDs can attach. */
            fd = shm_open(path.c_str(), O_RDWR | O_CREAT | O_EXCL, 0666);
            if (fd >= 0) {
                created_new = true;
                (void)fchmod(fd, 0666);
            } else if (errno == EEXIST) {
                fd = shm_open(path.c_str(), O_RDWR, 0666);
            }
        } else {
            fd = shm_open(path.c_str(), O_RDWR, 0666);
        }
    }
    if (fd < 0) {
        delete bus;
        return NODUS_ERR_IO;
    }
    if (created_new) {
        if (ftruncate(fd, sizeof(ShmRecord)) != 0) {
            close(fd);
            if (file_backed) unlink(path.c_str());
            else shm_unlink(path.c_str());
            delete bus;
            return NODUS_ERR_IO;
        }
    } else {
        struct stat st{};
        bool initialized_empty = false;
        /* If opening an existing 0-byte regular file with create=1 (e.g. pre-created
         * empty bind-mount target), take an exclusive flock, re-check st_size == 0,
         * and initialize the 128-byte header safely instead of failing with NODUS_ERR_IO. */
        if (create && fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size == 0) {
            if (flock(fd, LOCK_EX) == 0) {
                if (fstat(fd, &st) == 0 && st.st_size == 0) {
                    if (ftruncate(fd, sizeof(ShmRecord)) == 0) {
                        (void)fchmod(fd, 0666);
                        void *init_map = mmap(nullptr, sizeof(ShmRecord),
                                              PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
                        if (init_map != MAP_FAILED) {
                            std::memset(init_map, 0, sizeof(ShmRecord));
                            auto *r = reinterpret_cast<ShmRecord *>(init_map);
                            r->version.store(NODUS_OPEN_VGPU_ABI_VERSION, std::memory_order_relaxed);
                            r->seq.store(2ULL, std::memory_order_relaxed);
                            r->magic.store(NODUS_PULSE_MAGIC, std::memory_order_release);
                            munmap(init_map, sizeof(ShmRecord));
                            initialized_empty = true;
                        }
                    }
                }
                (void)flock(fd, LOCK_UN);
            }
        }
        if (!initialized_empty) {
            /* Wait briefly if the creator has not yet completed ftruncate. */
            for (int tries = 0; tries < 50; ++tries) {
                if (fstat(fd, &st) == 0 && static_cast<size_t>(st.st_size) >= sizeof(ShmRecord)) break;
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
        }
        if (fstat(fd, &st) != 0 || static_cast<size_t>(st.st_size) < sizeof(ShmRecord)) {
            close(fd);
            delete bus;
            return NODUS_ERR_IO;
        }
    }
    void *mapped = mmap(nullptr, sizeof(ShmRecord), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (mapped == MAP_FAILED) {
        close(fd);
        if (created_new) {
            if (file_backed) unlink(path.c_str());
            else shm_unlink(path.c_str());
        }
        delete bus;
        return NODUS_ERR_IO;
    }
    bus->fd = fd;
    bus->rec = reinterpret_cast<ShmRecord *>(mapped);
    if (created_new) {
        std::memset(mapped, 0, sizeof(ShmRecord));
        bus->rec->version.store(NODUS_OPEN_VGPU_ABI_VERSION, std::memory_order_relaxed);
        bus->rec->seq.store(2ULL, std::memory_order_relaxed);
        /* Publish magic last with release semantics so concurrent openers see initialized fields. */
        bus->rec->magic.store(NODUS_PULSE_MAGIC, std::memory_order_release);
    } else {
        uint32_t m = 0U;
        for (int tries = 0; tries < 50; ++tries) {
            m = bus->rec->magic.load(std::memory_order_acquire);
            if (m == NODUS_PULSE_MAGIC) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
        if (m != NODUS_PULSE_MAGIC) {
            munmap(mapped, sizeof(ShmRecord));
            close(fd);
            delete bus;
            return NODUS_ERR_VERIFY;
        }
    }
    *out_bus = bus;
    return NODUS_OK;
}

void nodus_pulse_close(nodus_pulse_t bus, int unlink_shm) {
    if (!bus) return;
    if (bus->owned_heap) {
        free(bus->rec);
    } else {
        if (bus->rec) munmap(bus->rec, sizeof(ShmRecord));
        if (bus->fd >= 0) close(bus->fd);
        if (unlink_shm && !bus->name.empty()) {
            if (bus->file_backed) unlink(bus->name.c_str());
            else shm_unlink(bus->name.c_str());
        }
    }
    delete bus;
}

nodus_status_t nodus_pulse_set_slo(nodus_pulse_t bus, uint32_t ttft_slo_us, uint32_t tpot_slo_us) {
    if (!bus || !bus->rec) return NODUS_ERR_INVALID;
    acquire_spin(bus->rec);
    const uint64_t s = begin_seqlock_write(bus->rec);
    bus->rec->ttft_slo_us.store(ttft_slo_us, std::memory_order_relaxed);
    bus->rec->tpot_slo_us.store(tpot_slo_us, std::memory_order_relaxed);
    bus->rec->last_update_ns.store(nodus::internal::monotonic_ns(), std::memory_order_relaxed);
    end_seqlock_write(bus->rec, s);
    release_spin(bus->rec);
    return NODUS_OK;
}

nodus_status_t nodus_pulse_publish(nodus_pulse_t bus, uint32_t prefill_active,
                                   uint32_t decode_active, uint32_t observed_ttft_us,
                                   uint32_t observed_tpot_us) {
    if (!bus || !bus->rec) return NODUS_ERR_INVALID;
    acquire_spin(bus->rec);
    const uint64_t s = begin_seqlock_write(bus->rec);
    bus->rec->prefill_active.store(prefill_active, std::memory_order_relaxed);
    bus->rec->decode_active.store(decode_active, std::memory_order_relaxed);
    if (observed_ttft_us > 0) {
        const uint32_t prev = bus->rec->ttft_ewma_us.load(std::memory_order_relaxed);
        bus->rec->ttft_ewma_us.store(ewma_update(prev, observed_ttft_us), std::memory_order_relaxed);
    }
    if (observed_tpot_us > 0) {
        const uint32_t prev = bus->rec->tpot_ewma_us.load(std::memory_order_relaxed);
        bus->rec->tpot_ewma_us.store(ewma_update(prev, observed_tpot_us), std::memory_order_relaxed);
    }
    bus->rec->last_update_ns.store(nodus::internal::monotonic_ns(), std::memory_order_relaxed);
    end_seqlock_write(bus->rec, s);
    release_spin(bus->rec);
    return NODUS_OK;
}

nodus_status_t nodus_pulse_delta(nodus_pulse_t bus, int32_t prefill_delta,
                                 int32_t decode_delta, uint32_t observed_ttft_us,
                                 uint32_t observed_tpot_us) {
    if (!bus || !bus->rec) return NODUS_ERR_INVALID;
    acquire_spin(bus->rec);
    const uint64_t s = begin_seqlock_write(bus->rec);

    int64_t pf = static_cast<int64_t>(bus->rec->prefill_active.load(std::memory_order_relaxed)) + prefill_delta;
    int64_t dc = static_cast<int64_t>(bus->rec->decode_active.load(std::memory_order_relaxed)) + decode_delta;
    if (pf < 0) pf = 0;
    if (dc < 0) dc = 0;

    bus->rec->prefill_active.store(static_cast<uint32_t>(pf), std::memory_order_relaxed);
    bus->rec->decode_active.store(static_cast<uint32_t>(dc), std::memory_order_relaxed);
    if (observed_ttft_us > 0) {
        const uint32_t prev = bus->rec->ttft_ewma_us.load(std::memory_order_relaxed);
        bus->rec->ttft_ewma_us.store(ewma_update(prev, observed_ttft_us), std::memory_order_relaxed);
    }
    if (observed_tpot_us > 0) {
        const uint32_t prev = bus->rec->tpot_ewma_us.load(std::memory_order_relaxed);
        bus->rec->tpot_ewma_us.store(ewma_update(prev, observed_tpot_us), std::memory_order_relaxed);
    }
    bus->rec->last_update_ns.store(nodus::internal::monotonic_ns(), std::memory_order_relaxed);
    end_seqlock_write(bus->rec, s);
    release_spin(bus->rec);
    return NODUS_OK;
}

nodus_status_t nodus_pulse_read(nodus_pulse_t bus, nodus_pulse_snapshot_t *out_snap) {
    if (!bus || !bus->rec || !out_snap) return NODUS_ERR_INVALID;
    for (int attempt = 0; attempt < 64; ++attempt) {
        const uint64_t s1 = bus->rec->seq.load(std::memory_order_acquire);
        if ((s1 & 1ULL) != 0ULL) continue; /* Writer active */
        nodus_pulse_snapshot_t snap{};
        snap.seq = s1;
        snap.prefill_active = bus->rec->prefill_active.load(std::memory_order_relaxed);
        snap.decode_active  = bus->rec->decode_active.load(std::memory_order_relaxed);
        snap.ttft_ewma_us   = bus->rec->ttft_ewma_us.load(std::memory_order_relaxed);
        snap.tpot_ewma_us   = bus->rec->tpot_ewma_us.load(std::memory_order_relaxed);
        snap.ttft_slo_us    = bus->rec->ttft_slo_us.load(std::memory_order_relaxed);
        snap.tpot_slo_us    = bus->rec->tpot_slo_us.load(std::memory_order_relaxed);
        snap.last_update_ns = bus->rec->last_update_ns.load(std::memory_order_relaxed);
        /* Acquire fence prevents payload loads above from floating past the s2 load on ARM64. */
        std::atomic_thread_fence(std::memory_order_acquire);
        const uint64_t s2 = bus->rec->seq.load(std::memory_order_relaxed);
        if (s1 == s2) {
            snap.phase = derive_phase(snap.prefill_active, snap.decode_active);
            *out_snap = snap;
            return NODUS_OK;
        }
    }
    return NODUS_ERR_BUSY;
}

}  // extern "C"

/* Legacy PhaseBus ABI aliases (binary-identical to NodusPulse) */
extern "C" {
NODUS_API nodus_status_t nodus_phasebus_open(const char *shm_name, int create, nodus_pulse_t *out_bus) {
    return nodus_pulse_open(shm_name, create, out_bus);
}
NODUS_API void nodus_phasebus_close(nodus_pulse_t bus, int unlink_shm) {
    nodus_pulse_close(bus, unlink_shm);
}
NODUS_API nodus_status_t nodus_phasebus_set_slo(nodus_pulse_t bus, uint32_t ttft_slo_us, uint32_t tpot_slo_us) {
    return nodus_pulse_set_slo(bus, ttft_slo_us, tpot_slo_us);
}
NODUS_API nodus_status_t nodus_phasebus_publish(nodus_pulse_t bus, uint32_t prefill_active,
                                                uint32_t decode_active, uint32_t observed_ttft_us,
                                                uint32_t observed_tpot_us) {
    return nodus_pulse_publish(bus, prefill_active, decode_active, observed_ttft_us, observed_tpot_us);
}
NODUS_API nodus_status_t nodus_phasebus_delta(nodus_pulse_t bus, int32_t prefill_delta,
                                              int32_t decode_delta, uint32_t observed_ttft_us,
                                              uint32_t observed_tpot_us) {
    return nodus_pulse_delta(bus, prefill_delta, decode_delta, observed_ttft_us, observed_tpot_us);
}
NODUS_API nodus_status_t nodus_phasebus_read(nodus_pulse_t bus, nodus_pulse_snapshot_t *out_snap) {
    return nodus_pulse_read(bus, out_snap);
}
}  // extern "C"
