/* SPDX-License-Identifier: Apache-2.0
 * nodus_ext_v1 — Dynamic Plugin Host / Loader for open-vgpu.
 *
 * Strictly zero compile-time or link-time references to any commercial plugin.
 * Enforces ABI magic/version/struct-size validation, optional signature/manifest
 * verification hook, clean slot registration, and dlclose teardown on unload.
 */
#include "internal.hpp"
#include <algorithm>
#include <array>
#include <cstring>
#include <dlfcn.h>
#include <mutex>
#include <new>
#include <memory>
#include <vector>

struct nodus_ext_handle {
    void *dl_handle{nullptr};
    const nodus_ext_plugin_v1_t *plugin{nullptr};
    void *plugin_state{nullptr};
    const nodus_bind_vtable_t *registered_hal{nullptr};
    nodus_ext_manifest_v1_t manifest{};
    bool active{false};
};

namespace {

struct SlotEntry {
    const void *vtable{nullptr};
    uint32_t vtable_size{0};
};

std::mutex g_ext_mu;
std::array<SlotEntry, NODUS_EXT_SLOT_MAX> g_slots{};
nodus_ext_verifier_fn g_verifier = nullptr;
void *g_verifier_ctx = nullptr;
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
    host_monotonic_ns
};

nodus_status_t validate_manifest(const nodus_ext_manifest_v1_t &m) {
    if (m.magic != NODUS_EXT_ABI_MAGIC) return NODUS_ERR_ABI_MISMATCH;
    if (m.abi_major != NODUS_EXT_ABI_VERSION_MAJOR) return NODUS_ERR_ABI_MISMATCH;
    if (m.struct_size != sizeof(nodus_ext_manifest_v1_t)) return NODUS_ERR_ABI_MISMATCH;
    if (m.plugin_id[0] == '\0') return NODUS_ERR_INVALID;
    return NODUS_OK;
}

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

    /* Snapshot verifier BEFORE dlopen() so ELF .init_array constructors never execute
     * on an unverified shared library. Pre-dlopen check passes manifest == nullptr. */
    nodus_ext_verifier_fn verifier = nullptr;
    void *vctx = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_ext_mu);
        verifier = g_verifier;
        vctx = g_verifier_ctx;
    }
    if (verifier) {
        if (verifier(plugin_path, nullptr, vctx) != NODUS_OK) {
            return NODUS_ERR_VERIFY;
        }
    }

    void *dl = dlopen(plugin_path, RTLD_NOW | RTLD_LOCAL);
    if (!dl) return NODUS_ERR_NOT_FOUND;

    auto entry = reinterpret_cast<nodus_ext_entry_v1_fn>(dlsym(dl, NODUS_EXT_ENTRYPOINT_SYMBOL));
    if (!entry) {
        /* Fallback: allow standalone HAL-only DSOs exporting a NodusBind vtable getter. */
        using LegacyHalFn = const nodus_bind_vtable_t* (*)(void);
        auto hal_fn = reinterpret_cast<LegacyHalFn>(dlsym(dl, "nodus_bind_hal_vtable_v1"));
        if (hal_fn) {
            const nodus_bind_vtable_t *vt = hal_fn();
            if (!vt || vt->abi_version != NODUS_BIND_ABI_VERSION || !vt->name) { dlclose(dl); return NODUS_ERR_ABI_MISMATCH; }
            nodus_ext_manifest_v1_t hal_manifest{};
            hal_manifest.magic = NODUS_EXT_ABI_MAGIC;
            hal_manifest.abi_major = NODUS_EXT_ABI_VERSION_MAJOR;
            hal_manifest.abi_minor = NODUS_EXT_ABI_VERSION_MINOR;
            hal_manifest.struct_size = sizeof(nodus_ext_manifest_v1_t);
            std::snprintf(hal_manifest.plugin_id, sizeof(hal_manifest.plugin_id), "hal.%s", vt->name);
            std::snprintf(hal_manifest.plugin_version, sizeof(hal_manifest.plugin_version), "1.0.0");
            std::snprintf(hal_manifest.license, sizeof(hal_manifest.license), "External-HAL");
            hal_manifest.capabilities_mask = NODUS_EXT_CAP_HAL_BACKEND;
            if (verifier) {
                if (verifier(plugin_path, &hal_manifest, vctx) != NODUS_OK) {
                    dlclose(dl);
                    return NODUS_ERR_VERIFY;
                }
            }
            nodus_status_t rrc = nodus_bind_register(vt);
            if (rrc != NODUS_OK) { dlclose(dl); return rrc; }
            auto *h = new (std::nothrow) nodus_ext_handle{};
            if (!h) { (void)nodus_bind_unregister(vt); dlclose(dl); return NODUS_ERR_NOMEM; }
            h->dl_handle = dl;
            h->registered_hal = vt;
            h->manifest = hal_manifest;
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

    /* Post-dlopen manifest verification hook BEFORE init(). */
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
