/* SPDX-License-Identifier: Apache-2.0
 * open-vgpu K8s DRA Node-Local Claim Manager + Process Quota Ledger.
 * ZERO vendor accelerator headers. ZERO commercial dependencies.
 */
#include "internal.hpp"
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <new>
#include <string>
#include <unordered_map>
#include <vector>

namespace {

std::atomic<uint64_t> g_used_bytes{0};
std::atomic<uint64_t> g_limit_bytes{0};

void init_env_defaults() {
    static std::once_flag once;
    std::call_once(once, []() {
        if (const char *lim = std::getenv("OPEN_VGPU_MEM_LIMIT_BYTES")) {
            const unsigned long long v = std::strtoull(lim, nullptr, 10);
            if (v > 0) g_limit_bytes.store(v, std::memory_order_release);
        }
    });
}

struct ClaimRecord {
    nodus_dra_claim_spec_t spec{};
    nodus_dra_prepared_claim_t prepared{};
};

}  // namespace

struct nodus_dra_driver {
    std::mutex mu;
    uint32_t num_devices{0};
    std::vector<uint64_t> dev_cap_bytes;
    std::string pulse_shm_name;
    std::vector<uint64_t> dev_used_bytes;
    std::unordered_map<std::string, ClaimRecord> claims;
};

extern "C" {

void nodus_openvgpu_set_limit(uint64_t limit_bytes) {
    g_limit_bytes.store(limit_bytes, std::memory_order_release);
}

uint64_t nodus_openvgpu_bytes(void) {
    init_env_defaults();
    return g_used_bytes.load(std::memory_order_acquire);
}

int nodus_openvgpu_charge(uint64_t bytes) {
    init_env_defaults();
    const uint64_t lim = g_limit_bytes.load(std::memory_order_acquire);
    uint64_t cur = g_used_bytes.load(std::memory_order_acquire);
    while (true) {
        if (lim > 0 && (bytes > lim || cur > lim - bytes)) {
            return -1; /* Over quota: fail closed */
        }
        if (g_used_bytes.compare_exchange_weak(cur, cur + bytes,
                                               std::memory_order_acq_rel,
                                               std::memory_order_acquire)) {
            return 0;
        }
    }
}

void nodus_openvgpu_release(uint64_t bytes) {
    uint64_t cur = g_used_bytes.load(std::memory_order_acquire);
    while (true) {
        const uint64_t next = (cur > bytes) ? (cur - bytes) : 0ULL;
        if (g_used_bytes.compare_exchange_weak(cur, next,
                                               std::memory_order_acq_rel,
                                               std::memory_order_acquire)) {
            return;
        }
    }
}

nodus_status_t nodus_dra_create_per_device(uint32_t num_devices,
                                           const uint64_t *mem_per_device_bytes,
                                           const char *pulse_shm_name,
                                           nodus_dra_driver_t *out_drv) {
    if (!out_drv || num_devices == 0 || !mem_per_device_bytes) return NODUS_ERR_INVALID;
    for (uint32_t i = 0; i < num_devices; ++i) {
        if (mem_per_device_bytes[i] == 0) return NODUS_ERR_INVALID;
    }
    auto *d = new (std::nothrow) nodus_dra_driver{};
    if (!d) return NODUS_ERR_NOMEM;
    d->num_devices = num_devices;
    d->dev_cap_bytes.assign(mem_per_device_bytes, mem_per_device_bytes + num_devices);
    d->pulse_shm_name = (pulse_shm_name && *pulse_shm_name) ? pulse_shm_name : "/nodus_pulse_dra";
    d->dev_used_bytes.assign(num_devices, 0ULL);
    *out_drv = d;
    return NODUS_OK;
}

nodus_status_t nodus_dra_create(uint32_t num_devices, uint64_t mem_per_device_bytes,
                                const char *pulse_shm_name, nodus_dra_driver_t *out_drv) {
    if (!out_drv || num_devices == 0 || mem_per_device_bytes == 0) return NODUS_ERR_INVALID;
    std::vector<uint64_t> caps(num_devices, mem_per_device_bytes);
    return nodus_dra_create_per_device(num_devices, caps.data(), pulse_shm_name, out_drv);
}

void nodus_dra_destroy(nodus_dra_driver_t drv) {
    delete drv;
}

nodus_status_t nodus_dra_prepare_claim(nodus_dra_driver_t drv,
                                       const nodus_dra_claim_spec_t *spec,
                                       nodus_dra_prepared_claim_t *out_prepared) {
    if (!drv || !spec || spec->claim_uid[0] == '\0' || spec->device_index >= drv->num_devices) {
        return NODUS_ERR_INVALID;
    }
    if (spec->compute_pct == 0 || spec->compute_pct > 100) return NODUS_ERR_INVALID;

    std::lock_guard<std::mutex> lk(drv->mu);
    const std::string uid(spec->claim_uid);
    if (drv->claims.find(uid) != drv->claims.end()) return NODUS_ERR_BUSY;

    const uint64_t cap = drv->dev_cap_bytes[spec->device_index];
    const uint64_t used = drv->dev_used_bytes[spec->device_index];
    if (spec->mem_limit_bytes > cap ||
        used > cap - spec->mem_limit_bytes) {
        return NODUS_ERR_QUOTA;
    }

    drv->dev_used_bytes[spec->device_index] += spec->mem_limit_bytes;
    ClaimRecord rec{};
    rec.spec = *spec;
    std::snprintf(rec.prepared.claim_uid, sizeof(rec.prepared.claim_uid), "%s", spec->claim_uid);
    std::snprintf(rec.prepared.pulse_shm_name, sizeof(rec.prepared.pulse_shm_name), "%s",
                  drv->pulse_shm_name.c_str());
    std::snprintf(rec.prepared.cdi_device_id, sizeof(rec.prepared.cdi_device_id),
                  "open-vgpu.nodus.io/gpu=%u-%s", spec->device_index, spec->claim_uid);
    rec.prepared.device_index = spec->device_index;
    rec.prepared.granted_compute_pct = spec->compute_pct;
    rec.prepared.mem_limit_bytes = spec->mem_limit_bytes;
    rec.prepared.active = 1U;

    drv->claims.emplace(uid, rec);
    if (out_prepared) *out_prepared = rec.prepared;
    return NODUS_OK;
}

nodus_status_t nodus_dra_unprepare_claim(nodus_dra_driver_t drv, const char *claim_uid) {
    if (!drv || !claim_uid || !*claim_uid) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(drv->mu);
    auto it = drv->claims.find(claim_uid);
    if (it == drv->claims.end()) return NODUS_ERR_NOT_FOUND;
    const uint32_t dev = it->second.spec.device_index;
    const uint64_t bytes = it->second.spec.mem_limit_bytes;
    drv->dev_used_bytes[dev] = (drv->dev_used_bytes[dev] > bytes)
                                   ? (drv->dev_used_bytes[dev] - bytes)
                                   : 0ULL;
    drv->claims.erase(it);
    return NODUS_OK;
}

nodus_status_t nodus_dra_get_claim(nodus_dra_driver_t drv, const char *claim_uid,
                                   nodus_dra_prepared_claim_t *out_prepared) {
    if (!drv || !claim_uid || !*claim_uid || !out_prepared) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(drv->mu);
    auto it = drv->claims.find(claim_uid);
    if (it == drv->claims.end()) return NODUS_ERR_NOT_FOUND;
    *out_prepared = it->second.prepared;
    return NODUS_OK;
}

nodus_status_t nodus_dra_get_stats(nodus_dra_driver_t drv, nodus_dra_node_stats_t *out_stats) {
    if (!drv || !out_stats) return NODUS_ERR_INVALID;
    std::lock_guard<std::mutex> lk(drv->mu);
    nodus_dra_node_stats_t st{};
    st.active_claims = static_cast<uint32_t>(drv->claims.size());
    for (uint64_t c : drv->dev_cap_bytes) st.total_quota_bytes += c;
    for (const auto &kv : drv->claims) {
        if (kv.second.spec.workload_class == NODUS_DRA_CLASS_SERVING) ++st.serving_claims;
        else ++st.best_effort_claims;
    }
    for (uint64_t u : drv->dev_used_bytes) st.used_quota_bytes += u;
    *out_stats = st;
    return NODUS_OK;
}

}  // extern "C"
