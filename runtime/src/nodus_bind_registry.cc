/* SPDX-License-Identifier: Apache-2.0
 * NodusBind — Chip-agnostic HAL registry and runtime context.
 * ZERO vendor includes. ZERO commercial dependencies.
 */
#include "internal.hpp"
#include <algorithm>
#include <array>
#include <cstring>
#include <mutex>
#include <new>

namespace {

std::mutex g_reg_mu;
std::array<const nodus_bind_vtable_t*, 16> g_backends{};
bool g_initialized = false;

void ensure_builtin_registered_locked() {
    if (g_initialized) return;
    g_initialized = true;
    const auto *cpu = nodus_bind_cpu_vtable();
    if (cpu && static_cast<size_t>(cpu->kind) < g_backends.size()) {
        g_backends[static_cast<size_t>(cpu->kind)] = cpu;
    }
}

}  // namespace

extern "C" {

nodus_status_t nodus_bind_register(const nodus_bind_vtable_t *vtable) {
    if (!vtable || vtable->abi_version != NODUS_BIND_ABI_VERSION || !vtable->name) {
        return NODUS_ERR_INVALID;
    }
    if (!vtable->device_count || !vtable->device_open || !vtable->device_close ||
        !vtable->tier_create || !vtable->tier_destroy || !vtable->tier_sync ||
        !vtable->event_create || !vtable->event_destroy || !vtable->event_record ||
        !vtable->event_query || !vtable->event_wait_host || !vtable->tier_wait_event) {
        return NODUS_ERR_INVALID;
    }
    const size_t idx = static_cast<size_t>(vtable->kind);
    if (idx >= g_backends.size()) {
        return NODUS_ERR_INVALID;
    }
    std::lock_guard<std::mutex> lk(g_reg_mu);
    ensure_builtin_registered_locked();
    if (g_backends[idx] != nullptr) {
        return NODUS_ERR_BUSY;
    }
    g_backends[idx] = vtable;
    return NODUS_OK;
}

nodus_status_t nodus_bind_unregister(const nodus_bind_vtable_t *vtable) {
    if (!vtable) return NODUS_ERR_INVALID;
    const size_t idx = static_cast<size_t>(vtable->kind);
    if (idx >= g_backends.size()) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(g_reg_mu);
    ensure_builtin_registered_locked();
    if (g_backends[idx] != vtable) return NODUS_ERR_NOT_FOUND;
    g_backends[idx] = nullptr;
    return NODUS_OK;
}

const nodus_bind_vtable_t* nodus_bind_find(nodus_backend_kind_t kind) {
    const size_t idx = static_cast<size_t>(kind);
    if (idx >= g_backends.size()) return nullptr;
    std::lock_guard<std::mutex> lk(g_reg_mu);
    ensure_builtin_registered_locked();
    return g_backends[idx];
}

const nodus_bind_vtable_t* nodus_bind_find_by_name(const char *name) {
    if (!name || !*name) return nullptr;
    std::lock_guard<std::mutex> lk(g_reg_mu);
    ensure_builtin_registered_locked();
    for (const auto *vt : g_backends) {
        if (vt && vt->name && std::strcmp(vt->name, name) == 0) {
            return vt;
        }
    }
    return nullptr;
}

uint32_t nodus_bind_list_backends(nodus_backend_kind_t *out_kinds, uint32_t max_count) {
    std::lock_guard<std::mutex> lk(g_reg_mu);
    ensure_builtin_registered_locked();
    uint32_t n = 0;
    for (const auto *vt : g_backends) {
        if (!vt) continue;
        if (out_kinds && n < max_count) {
            out_kinds[n] = vt->kind;
        }
        ++n;
    }
    return n;
}

/* Legacy NodusBind aliases */
nodus_status_t nodus_hal_register(const nodus_hal_vtable_t *vtable) {
    return nodus_bind_register(vtable);
}
nodus_status_t nodus_hal_unregister(const nodus_hal_vtable_t *vtable) {
    return nodus_bind_unregister(vtable);
}
const nodus_hal_vtable_t* nodus_hal_find(nodus_backend_kind_t kind) {
    return nodus_bind_find(kind);
}
const nodus_hal_vtable_t* nodus_hal_find_by_name(const char *name) {
    return nodus_bind_find_by_name(name);
}
uint32_t nodus_hal_list_backends(nodus_backend_kind_t *out_kinds, uint32_t max_count) {
    return nodus_bind_list_backends(out_kinds, max_count);
}

nodus_status_t nodus_ctx_create(nodus_backend_kind_t backend, uint32_t device_index,
                                nodus_ctx_t *out_ctx) {
    if (!out_ctx) return NODUS_ERR_INVALID;
    const auto *vt = nodus_bind_find(backend);
    if (!vt) return NODUS_ERR_NOT_FOUND;

    auto *ctx = new (std::nothrow) nodus_ctx{};
    if (!ctx) return NODUS_ERR_NOMEM;
    ctx->hal = vt;
    const nodus_status_t rc = vt->device_open(device_index, &ctx->dev, &ctx->info);
    if (rc != NODUS_OK) {
        delete ctx;
        return rc;
    }
    *out_ctx = ctx;
    return NODUS_OK;
}

nodus_status_t nodus_ctx_create_by_name(const char *backend_name, uint32_t device_index,
                                        nodus_ctx_t *out_ctx) {
    const auto *vt = nodus_bind_find_by_name(backend_name);
    if (!vt) return NODUS_ERR_NOT_FOUND;
    return nodus_ctx_create(vt->kind, device_index, out_ctx);
}

void nodus_ctx_destroy(nodus_ctx_t ctx) {
    if (!ctx) return;
    if (ctx->hal && ctx->hal->device_close && ctx->dev) {
        ctx->hal->device_close(ctx->dev);
    }
    delete ctx;
}

nodus_status_t nodus_ctx_device_info(nodus_ctx_t ctx, nodus_device_info_t *out_info) {
    if (!ctx || !out_info) return NODUS_ERR_INVALID;
    *out_info = ctx->info;
    return NODUS_OK;
}

nodus_status_t nodus_ctx_peer_link(nodus_ctx_t ctx, uint32_t dst_device_index,
                                   nodus_peer_link_info_t *out_link) {
    if (!ctx || !out_link) return NODUS_ERR_INVALID;
    if (!ctx->hal || !ctx->hal->query_peer_link) return NODUS_ERR_UNSUPPORTED;
    return ctx->hal->query_peer_link(ctx->dev, dst_device_index, out_link);
}

}  // extern "C"
