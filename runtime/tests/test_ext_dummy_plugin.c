/* SPDX-License-Identifier: Apache-2.0
 * Minimal Apache-2.0 dummy nodus_ext_v1 plugin used strictly by conformance tests
 * to verify sealed-memfd Phase 1 (pre-dlopen) and Phase 2 (post-dlopen) preverifier hooks.
 */
#include "nodus_ext_v1.h"
#include <stdlib.h>

static int g_dummy_state = 0;

static nodus_status_t dummy_init(const nodus_ext_host_api_v1_t *host, void **out_state) {
    if (!host || host->abi_major != NODUS_EXT_ABI_VERSION_MAJOR) return NODUS_ERR_ABI_MISMATCH;
    if (host->abi_minor < 1U || !host->loom_spill_slab || !host->loom_restore_slab ||
        !host->pulse_read || !host->loom_get_scrub_receipt_v2) {
        return NODUS_ERR_ABI_MISMATCH;
    }
    g_dummy_state = 42;
    if (out_state) *out_state = &g_dummy_state;
    return NODUS_OK;
}

static void dummy_shutdown(void *state) {
    if (state) *(int *)state = 0;
}

static const nodus_ext_plugin_v1_t g_dummy_plugin = {
    .manifest = {
        .magic = NODUS_EXT_ABI_MAGIC,
        .abi_major = NODUS_EXT_ABI_VERSION_MAJOR,
        .abi_minor = NODUS_EXT_ABI_VERSION_MINOR,
        .struct_size = (uint32_t)sizeof(nodus_ext_manifest_v1_t),
        .flags = 0U,
        .plugin_id = "io.open-vgpu.test-dummy",
        .plugin_version = "1.1.0",
        .license = "Apache-2.0",
        .capabilities_mask = 0ULL,
        .digest_sha256 = {0},
        .signature = {0},
        .sig_len = 0U,
    },
    .init = dummy_init,
    .shutdown = dummy_shutdown,
};

NODUS_API const nodus_ext_plugin_v1_t* nodus_ext_plugin_entry_v1(void) {
    return &g_dummy_plugin;
}
