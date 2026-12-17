/* SPDX-License-Identifier: Apache-2.0
 * Exercises loading libhal_{rocm,neuron,pjrt,gaudi}.so via nodus_ext_load()
 * against their mock vendor DSOs (build/fake/libfake_*.so), verifying:
 *   1. Each HAL plugin registers cleanly and passes device_count + device_open.
 *   2. Uniform L1 contract: device_verify_zero(..., size_bytes=0) -> NODUS_OK, nonzero=0.
 *   3. nodus_ext_unload() cleanly unregisters the HAL from NodusBind (zero dangling pointers).
 */
#include "nodus_open_vgpu.h"
#include <cassert>
#include <cstdio>
#include <cstdlib>

struct HalCase {
    const char *name;
    const char *so_path;
    nodus_backend_kind_t kind;
    const char *env_var;
    const char *fake_so;
    const char *env_var2;
    const char *fake_so2;
};

int main() {
    const HalCase cases[] = {
        {"rocm",   "./build/libhal_rocm.so",   NODUS_BACKEND_ROCM,   "NODUS_ROCM_LIB",    "./build/fake/libfake_amdhip64.so", "NODUS_RCCL_LIB", "./build/fake/libfake_rccl.so"},
        {"neuron", "./build/libhal_neuron.so", NODUS_BACKEND_NEURON, "NODUS_NEURON_LIB",  "./build/fake/libfake_nrt.so",      nullptr,          nullptr},
        {"pjrt",   "./build/libhal_pjrt.so",   NODUS_BACKEND_PJRT,   "NODUS_PJRT_PLUGIN", "./build/fake/libfake_pjrt.so",     nullptr,          nullptr},
        {"gaudi",  "./build/libhal_gaudi.so",  NODUS_BACKEND_GAUDI,  "NODUS_SYNAPSE_LIB", "./build/fake/libfake_synapse.so",  nullptr,          nullptr},
    };

    for (const auto &c : cases) {
        setenv(c.env_var, c.fake_so, 1);
        if (c.env_var2 && c.fake_so2) setenv(c.env_var2, c.fake_so2, 1);

        nodus_ext_handle_t h = nullptr;
        assert(nodus_ext_load(c.so_path, &h) == NODUS_OK);
        assert(h != nullptr);

        const nodus_bind_vtable_t *vt = nodus_bind_find(c.kind);
        assert(vt != nullptr);
        assert(vt->abi_version == NODUS_BIND_ABI_VERSION);

        uint32_t count = 0;
        nodus_status_t crc = vt->device_count(&count);
        assert(crc == NODUS_OK && count >= 1U);

        nodus_bind_device_t dev = nullptr;
        nodus_device_info_t info{};
        assert(vt->device_open(0, &dev, &info) == NODUS_OK);
        assert(dev != nullptr);

        nodus_bind_tier_t tier = nullptr;
        assert(vt->tier_create(dev, NODUS_TIER_FULL, 1, &tier, nullptr, nullptr) == NODUS_OK);
        assert(tier != nullptr);

        /* Uniform L1 contract: size_bytes=0 must succeed with nonzero=0 on every HAL. */
        if (vt->device_verify_zero) {
            uint64_t nz = 12345ULL;
            assert(vt->device_verify_zero(dev, tier, 0, 0, &nz) == NODUS_OK);
            assert(nz == 0ULL);
        }

        vt->tier_destroy(dev, tier);
        vt->device_close(dev);

        assert(nodus_ext_unload(h) == NODUS_OK);
        assert(nodus_bind_find(c.kind) == nullptr);
        std::printf("PASS HAL plugin lifecycle & verify_zero(0): %s (devices=%u)\n", c.name, count);
    }

    std::printf("ALL PASS: HAL plugin dlopen + fake-driver conformance suite (4/4 backends)\n");
    return 0;
}
