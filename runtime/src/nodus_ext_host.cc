/* SPDX-License-Identifier: Apache-2.0
 * nodus_ext_v1 (ABI v1.1) — Dynamic Plugin Host / Loader for open-vgpu.
 *
 * Strictly zero compile-time or link-time references to any commercial plugin.
 * On Linux, snapshots every plugin DSO into an immutable F_ADD_SEALS-sealed
 * memfd, verifies its SHA-256 / sealed fd BEFORE dlopen("/proc/self/fd/<mfd>"),
 * rejects unsigned nodus_bind_hal_vtable_v1 DSOs whenever a verifier or
 * preverifier is installed, cross-checks live manifest fields after dlopen,
 * and cleans up slot/HAL registrations and dlclose on unload.
 */
#include "internal.hpp"
#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <dlfcn.h>
#include <fcntl.h>
#include <memory>
#include <mutex>
#include <new>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

#ifdef __linux__
#include <sys/mman.h>
#ifndef MFD_CLOEXEC
#define MFD_CLOEXEC 0x0001U
#endif
#ifndef MFD_ALLOW_SEALING
#define MFD_ALLOW_SEALING 0x0002U
#endif
#ifndef F_ADD_SEALS
#define F_ADD_SEALS 1033
#endif
#ifndef F_SEAL_SEAL
#define F_SEAL_SEAL   0x0001
#define F_SEAL_SHRINK 0x0002
#define F_SEAL_GROW   0x0004
#define F_SEAL_WRITE  0x0008
#endif
#endif

struct nodus_ext_handle {
    void *dl_handle{nullptr};
    const nodus_ext_plugin_v1_t *plugin{nullptr};
    void *plugin_state{nullptr};
    const nodus_bind_vtable_t *registered_hal{nullptr};
    nodus_ext_manifest_v1_t manifest{};
    uint8_t file_sha256[32]{};
    bool active{false};
};

namespace {

struct SlotEntry {
    const void *vtable{nullptr};
    uint32_t vtable_size{0};
};

struct ScopedFd {
    int fd{-1};
    ~ScopedFd() {
        if (fd >= 0) close(fd);
    }
    ScopedFd() = default;
    explicit ScopedFd(int f) : fd(f) {}
    ScopedFd(const ScopedFd &) = delete;
    ScopedFd &operator=(const ScopedFd &) = delete;
    void reset(int f = -1) {
        if (fd >= 0) close(fd);
        fd = f;
    }
};

std::mutex g_ext_mu;
std::array<SlotEntry, NODUS_EXT_SLOT_MAX> g_slots{};
nodus_ext_verifier_fn g_verifier = nullptr;
void *g_verifier_ctx = nullptr;
nodus_ext_preverify_fn g_preverifier = nullptr;
void *g_preverifier_ctx = nullptr;
uint32_t g_loaded_count = 0;
std::vector<std::unique_ptr<nodus_ext_handle>> g_detached_handles;

const nodus_bind_vtable_t* host_ctx_get_hal(nodus_ctx_t ctx) {
    return ctx ? ctx->hal : nullptr;
}

nodus_bind_device_t host_ctx_get_device(nodus_ctx_t ctx) {
    return ctx ? ctx->dev : nullptr;
}

nodus_status_t host_ctx_get_info(nodus_ctx_t ctx, nodus_device_info_t *out_info) {
    return nodus_ctx_device_info(ctx, out_info);
}

nodus_status_t host_register_slot(nodus_ext_slot_kind_t slot, const void *vtable, uint32_t vtable_size) {
    if (slot <= NODUS_EXT_SLOT_NONE || slot >= NODUS_EXT_SLOT_MAX || !vtable || vtable_size == 0) {
        return NODUS_ERR_INVALID;
    }
    std::lock_guard<std::mutex> lk(g_ext_mu);
    auto &entry = g_slots[static_cast<size_t>(slot)];
    if (entry.vtable != nullptr) {
        return NODUS_ERR_BUSY;
    }
    entry = SlotEntry{vtable, vtable_size};
    return NODUS_OK;
}

nodus_status_t host_unregister_slot(nodus_ext_slot_kind_t slot, const void *vtable) {
    if (slot <= NODUS_EXT_SLOT_NONE || slot >= NODUS_EXT_SLOT_MAX) {
        return NODUS_ERR_INVALID;
    }
    std::lock_guard<std::mutex> lk(g_ext_mu);
    auto &e = g_slots[static_cast<size_t>(slot)];
    if (!vtable || e.vtable == vtable) {
        e = SlotEntry{};
        return NODUS_OK;
    }
    return NODUS_ERR_NOT_FOUND;
}

const void* host_query_slot(nodus_ext_slot_kind_t slot) {
    if (slot <= NODUS_EXT_SLOT_NONE || slot >= NODUS_EXT_SLOT_MAX) return nullptr;
    std::lock_guard<std::mutex> lk(g_ext_mu);
    return g_slots[static_cast<size_t>(slot)].vtable;
}

void host_sha256(const void *data, size_t len, uint8_t out[32]) {
    nodus::internal::sha256_bytes(data, len, out);
}

uint64_t host_monotonic_ns(void) {
    return nodus::internal::monotonic_ns();
}

const nodus_ext_host_api_v1_t g_host_api = {
    NODUS_EXT_ABI_VERSION_MAJOR,
    NODUS_EXT_ABI_VERSION_MINOR,
    static_cast<uint32_t>(sizeof(nodus_ext_host_api_v1_t)),
    nodus_bind_register,
    nodus_bind_find,
    nodus_bind_find_by_name,
    host_register_slot,
    host_unregister_slot,
    host_query_slot,
    host_ctx_get_hal,
    host_ctx_get_device,
    host_ctx_get_info,
    nodus_crc32c_host,
    host_sha256,
    host_monotonic_ns,
    nodus_loom_spill_slab,
    nodus_loom_restore_slab,
    nodus_pulse_read,
    nodus_loom_get_scrub_receipt_v2
};

nodus_status_t validate_manifest(const nodus_ext_manifest_v1_t &m) {
    if (m.magic != NODUS_EXT_ABI_MAGIC) return NODUS_ERR_ABI_MISMATCH;
    if (m.abi_major != NODUS_EXT_ABI_VERSION_MAJOR) return NODUS_ERR_ABI_MISMATCH;
    if (m.abi_minor > NODUS_EXT_ABI_VERSION_MINOR) return NODUS_ERR_ABI_MISMATCH;
    if (m.struct_size != sizeof(nodus_ext_manifest_v1_t)) return NODUS_ERR_ABI_MISMATCH;
    if (m.plugin_id[0] == '\0') return NODUS_ERR_INVALID;
    if (strnlen(m.plugin_id, sizeof(m.plugin_id)) >= sizeof(m.plugin_id)) return NODUS_ERR_INVALID;
    if (strnlen(m.plugin_version, sizeof(m.plugin_version)) >= sizeof(m.plugin_version)) return NODUS_ERR_INVALID;
    if (strnlen(m.license, sizeof(m.license)) >= sizeof(m.license)) return NODUS_ERR_INVALID;
    if (m.sig_len != 0U && m.sig_len != sizeof(m.signature)) return NODUS_ERR_INVALID;
    return NODUS_OK;
}

constexpr size_t kMaxPluginBytes = 256ULL * 1024ULL * 1024ULL;

/* Hash an on-disk regular file into out_sha256[32]. Used both on non-Linux hosts
 * and to bracket legacy path-based nodus_ext_verifier_fn calls against TOCTOU. */
nodus_status_t hash_disk_file_sha256(const char *plugin_path, uint8_t out_sha256[32]) {
    ScopedFd src(open(plugin_path, O_RDONLY | O_CLOEXEC));
    if (src.fd < 0) {
        return (errno == ENOENT || errno == ENOTDIR) ? NODUS_ERR_NOT_FOUND : NODUS_ERR_IO;
    }
    struct stat st{};
    if (fstat(src.fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 ||
        static_cast<uint64_t>(st.st_size) > kMaxPluginBytes) {
        return NODUS_ERR_INVALID;
    }
    const size_t total = static_cast<size_t>(st.st_size);
    std::vector<uint8_t> buf(total);
    size_t got = 0;
    while (got < total) {
        const ssize_t n = read(src.fd, buf.data() + got, total - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            return NODUS_ERR_IO;
        }
        if (n == 0) return NODUS_ERR_IO;
        got += static_cast<size_t>(n);
    }
    nodus::internal::sha256_bytes(buf.data(), buf.size(), out_sha256);
    return NODUS_OK;
}

#ifdef __linux__
/* Snapshot plugin_path into an immutable, kernel-sealed memfd and compute its
 * SHA-256 digest before any dlopen() executes. Eliminates path TOCTOU races. */
nodus_status_t snapshot_to_sealed_memfd(const char *plugin_path,
                                        ScopedFd &out_mfd,
                                        uint8_t out_sha256[32],
                                        size_t *out_size) {
    ScopedFd src(open(plugin_path, O_RDONLY | O_CLOEXEC));
    if (src.fd < 0) {
        return (errno == ENOENT || errno == ENOTDIR) ? NODUS_ERR_NOT_FOUND : NODUS_ERR_IO;
    }
    struct stat st{};
    if (fstat(src.fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size <= 0 ||
        static_cast<uint64_t>(st.st_size) > kMaxPluginBytes) {
        return NODUS_ERR_INVALID;
    }
    const size_t total = static_cast<size_t>(st.st_size);
    std::vector<uint8_t> buf(total);
    size_t got = 0;
    while (got < total) {
        const ssize_t n = read(src.fd, buf.data() + got, total - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            return NODUS_ERR_IO;
        }
        if (n == 0) return NODUS_ERR_IO;
        got += static_cast<size_t>(n);
    }
    src.reset();

    nodus::internal::sha256_bytes(buf.data(), buf.size(), out_sha256);

    ScopedFd mfd(memfd_create("nodus_ext_plugin", MFD_CLOEXEC | MFD_ALLOW_SEALING));
    if (mfd.fd < 0) return NODUS_ERR_IO;

    size_t put = 0;
    while (put < total) {
        const ssize_t n = write(mfd.fd, buf.data() + put, total - put);
        if (n < 0) {
            if (errno == EINTR) continue;
            return NODUS_ERR_IO;
        }
        put += static_cast<size_t>(n);
    }
    if (lseek(mfd.fd, 0, SEEK_SET) != 0) return NODUS_ERR_IO;

    const int seals = F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL;
    if (fcntl(mfd.fd, F_ADD_SEALS, seals) != 0) {
        return NODUS_ERR_IO;
    }
    out_mfd.reset(mfd.fd);
    mfd.fd = -1;
    if (out_size) *out_size = total;
    return NODUS_OK;
}
#endif

}  // namespace

extern "C" {

const nodus_ext_host_api_v1_t* nodus_ext_host_api(void) {
    return &g_host_api;
}

nodus_status_t nodus_ext_set_verifier(nodus_ext_verifier_fn fn, void *user_ctx) {
    std::lock_guard<std::mutex> lk(g_ext_mu);
    g_verifier = fn;
    g_verifier_ctx = user_ctx;
    return NODUS_OK;
}

void nodus_ext_set_preverifier(nodus_ext_preverify_fn fn, void *user_ctx) {
    std::lock_guard<std::mutex> lk(g_ext_mu);
    g_preverifier = fn;
    g_preverifier_ctx = user_ctx;
}

const void* nodus_ext_query_slot(nodus_ext_slot_kind_t slot) {
    return host_query_slot(slot);
}

const void* nodus_ext_query_slot_checked(nodus_ext_slot_kind_t slot, uint32_t min_vtable_size) {
    if (slot <= NODUS_EXT_SLOT_NONE || slot >= NODUS_EXT_SLOT_MAX) return nullptr;
    std::lock_guard<std::mutex> lk(g_ext_mu);
    const auto &e = g_slots[static_cast<size_t>(slot)];
    if (!e.vtable || e.vtable_size < min_vtable_size) return nullptr;
    return e.vtable;
}

uint32_t nodus_ext_loaded_count(void) {
    std::lock_guard<std::mutex> lk(g_ext_mu);
    return g_loaded_count;
}

nodus_status_t nodus_ext_load(const char *plugin_path, nodus_ext_handle_t *out_handle) {
    if (!plugin_path || !*plugin_path) return NODUS_ERR_INVALID;

    /* Snapshot verifier & preverifier hooks BEFORE touching the file or calling dlopen(). */
    nodus_ext_verifier_fn verifier = nullptr;
    void *vctx = nullptr;
    nodus_ext_preverify_fn preverifier = nullptr;
    void *pre_ctx = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_ext_mu);
        verifier = g_verifier;
        vctx = g_verifier_ctx;
        preverifier = g_preverifier;
        pre_ctx = g_preverifier_ctx;
    }

    uint8_t sealed_sha256[32]{};
    const char *dlopen_target = plugin_path;

#ifdef __linux__
    ScopedFd sealed_mfd;
    size_t file_size = 0;
    char fd_path[64]{};
    const nodus_status_t snap_rc = snapshot_to_sealed_memfd(plugin_path, sealed_mfd, sealed_sha256, &file_size);
    if (snap_rc != NODUS_OK) {
        return snap_rc;
    }
    /* Phase 1 (pre-dlopen): canonical TOCTOU-free preverifier receives sealed_sha256 with manifest == NULL. */
    if (preverifier) {
        if (preverifier(plugin_path, sealed_sha256, nullptr, pre_ctx) != 0) {
            return NODUS_ERR_VERIFY;
        }
    }
    /* Legacy path-based verifier: bracket with on-disk SHA-256 checks against sealed_sha256 to fail closed on TOCTOU. */
    if (verifier) {
        uint8_t disk_before[32]{};
        if (hash_disk_file_sha256(plugin_path, disk_before) != NODUS_OK ||
            std::memcmp(disk_before, sealed_sha256, sizeof(sealed_sha256)) != 0) {
            return NODUS_ERR_VERIFY;
        }
        if (verifier(plugin_path, nullptr, vctx) != NODUS_OK) {
            return NODUS_ERR_VERIFY;
        }
        uint8_t disk_after[32]{};
        if (hash_disk_file_sha256(plugin_path, disk_after) != NODUS_OK ||
            std::memcmp(disk_after, sealed_sha256, sizeof(sealed_sha256)) != 0) {
            return NODUS_ERR_VERIFY;
        }
    }
    std::snprintf(fd_path, sizeof(fd_path), "/proc/self/fd/%d", sealed_mfd.fd);
    dlopen_target = fd_path;
#else
    const nodus_status_t hash_rc = hash_disk_file_sha256(plugin_path, sealed_sha256);
    if (hash_rc != NODUS_OK) {
        return hash_rc;
    }
    if (preverifier) {
        if (preverifier(plugin_path, sealed_sha256, nullptr, pre_ctx) != 0) {
            return NODUS_ERR_VERIFY;
        }
    }
    if (verifier) {
        if (verifier(plugin_path, nullptr, vctx) != NODUS_OK) {
            return NODUS_ERR_VERIFY;
        }
    }
#endif

    void *dl = dlopen(dlopen_target, RTLD_NOW | RTLD_LOCAL);
#ifdef __linux__
    /* Once dlopen() has mapped the ELF segments, close the memfd immediately. */
    sealed_mfd.reset();
#endif
    if (!dl) return NODUS_ERR_NOT_FOUND;

    auto entry = reinterpret_cast<nodus_ext_entry_v1_fn>(dlsym(dl, NODUS_EXT_ENTRYPOINT_SYMBOL));
    if (!entry) {
        /* Fallback: allow standalone HAL-only DSOs exporting a NodusBind vtable getter.
         * Security policy: legacy nodus_bind_hal_vtable_v1 DSOs carry no signed
         * nodus_ext_manifest_v1_t, so they MUST be rejected whenever a verifier
         * or preverifier is installed. */
        using LegacyHalFn = const nodus_bind_vtable_t* (*)(void);
        auto hal_fn = reinterpret_cast<LegacyHalFn>(dlsym(dl, "nodus_bind_hal_vtable_v1"));
        if (hal_fn) {
            if (verifier || preverifier) {
                dlclose(dl);
                return NODUS_ERR_VERIFY;
            }
            const nodus_bind_vtable_t *vt = hal_fn();
            if (!vt || vt->abi_version != NODUS_BIND_ABI_VERSION || !vt->name) {
                dlclose(dl);
                return NODUS_ERR_ABI_MISMATCH;
            }
            nodus_ext_manifest_v1_t hal_manifest{};
            hal_manifest.magic = NODUS_EXT_ABI_MAGIC;
            hal_manifest.abi_major = NODUS_EXT_ABI_VERSION_MAJOR;
            hal_manifest.abi_minor = NODUS_EXT_ABI_VERSION_MINOR;
            hal_manifest.struct_size = sizeof(nodus_ext_manifest_v1_t);
            std::snprintf(hal_manifest.plugin_id, sizeof(hal_manifest.plugin_id), "hal.%s", vt->name);
            std::snprintf(hal_manifest.plugin_version, sizeof(hal_manifest.plugin_version), "1.0.0");
            std::snprintf(hal_manifest.license, sizeof(hal_manifest.license), "External-HAL");
            hal_manifest.capabilities_mask = NODUS_EXT_CAP_HAL_BACKEND;
            nodus_status_t rrc = nodus_bind_register(vt);
            if (rrc != NODUS_OK) { dlclose(dl); return rrc; }
            auto *h = new (std::nothrow) nodus_ext_handle{};
            if (!h) { (void)nodus_bind_unregister(vt); dlclose(dl); return NODUS_ERR_NOMEM; }
            h->dl_handle = dl;
            h->registered_hal = vt;
            h->manifest = hal_manifest;
            std::memcpy(h->file_sha256, sealed_sha256, sizeof(h->file_sha256));
            h->active = true;
            {
                std::lock_guard<std::mutex> lk(g_ext_mu);
                ++g_loaded_count;
            }
            if (out_handle) {
                *out_handle = h;
            } else {
                std::lock_guard<std::mutex> lk(g_ext_mu);
                g_detached_handles.emplace_back(h);
            }
            return NODUS_OK;
        }
        dlclose(dl);
        return NODUS_ERR_ABI_MISMATCH;
    }

    const nodus_ext_plugin_v1_t *plug = entry();
    if (!plug || !plug->init) {
        dlclose(dl);
        return NODUS_ERR_ABI_MISMATCH;
    }

    const nodus_status_t vrc = validate_manifest(plug->manifest);
    if (vrc != NODUS_OK) {
        dlclose(dl);
        return vrc;
    }

    /* Phase 2 (post-dlopen): live-manifest cross-check BEFORE init() using the SAME sealed_sha256. */
    if (preverifier) {
        if (preverifier(plugin_path, sealed_sha256, &plug->manifest, pre_ctx) != 0) {
            dlclose(dl);
            return NODUS_ERR_VERIFY;
        }
    }
    if (verifier) {
        const nodus_status_t sig_rc = verifier(plugin_path, &plug->manifest, vctx);
        if (sig_rc != NODUS_OK) {
            dlclose(dl);
            return NODUS_ERR_VERIFY;
        }
    }

    void *pstate = nullptr;
    const nodus_status_t irc = plug->init(&g_host_api, &pstate);
    if (irc != NODUS_OK) {
        dlclose(dl);
        return irc;
    }

    auto *h = new (std::nothrow) nodus_ext_handle{};
    if (!h) {
        if (plug->shutdown) plug->shutdown(pstate);
        dlclose(dl);
        return NODUS_ERR_NOMEM;
    }
    h->dl_handle = dl;
    h->plugin = plug;
    h->plugin_state = pstate;
    h->manifest = plug->manifest;
    std::memcpy(h->file_sha256, sealed_sha256, sizeof(h->file_sha256));
    h->active = true;

    {
        std::lock_guard<std::mutex> lk(g_ext_mu);
        ++g_loaded_count;
    }
    if (out_handle) {
        *out_handle = h;
    } else {
        std::lock_guard<std::mutex> lk(g_ext_mu);
        g_detached_handles.emplace_back(h);
    }
    return NODUS_OK;
}

nodus_status_t nodus_ext_unload(nodus_ext_handle_t handle) {
    if (!handle || !handle->active) return NODUS_ERR_INVALID;
    if (handle->plugin && handle->plugin->shutdown) {
        handle->plugin->shutdown(handle->plugin_state);
    }
    if (handle->registered_hal) {
        (void)nodus_bind_unregister(handle->registered_hal);
        handle->registered_hal = nullptr;
    }
    handle->active = false;
    if (handle->dl_handle) {
        dlclose(handle->dl_handle);
        handle->dl_handle = nullptr;
    }
    {
        std::lock_guard<std::mutex> lk(g_ext_mu);
        if (g_loaded_count > 0) --g_loaded_count;
    }
    delete handle;
    return NODUS_OK;
}

nodus_status_t nodus_ext_get_manifest(nodus_ext_handle_t handle,
                                      nodus_ext_manifest_v1_t *out_manifest) {
    if (!handle || !handle->active || !out_manifest) return NODUS_ERR_INVALID;
    *out_manifest = handle->manifest;
    return NODUS_OK;
}

}  // extern "C"
