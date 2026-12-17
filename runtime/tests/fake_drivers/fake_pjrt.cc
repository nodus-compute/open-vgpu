/* SPDX-License-Identifier: Apache-2.0
 * ABI-faithful mock PJRT C-API v0 DSO (libtpu.so) for dlopen contract verification ONLY.
 */
#include "../../hal/abi/nodus_pjrt_ext.h"
#include <atomic>
#include <cstring>
#include <new>
#include <vector>

struct PJRT_Device { int id; };
struct PJRT_Client { PJRT_Device devs[2]; PJRT_Device *ptrs[2]; };
struct PJRT_Event { bool ready; };
struct PJRT_Buffer {
    PJRT_Device *dev;
    std::vector<uint8_t> hbm;
    bool deleted;
};

namespace {

std::atomic<int> g_inject_leak{0};

void err_destroy(PJRT_Error_Destroy_Args *) {}
PJRT_Error* plugin_init(PJRT_Plugin_Initialize_Args *) { return nullptr; }

PJRT_Error* evt_await(PJRT_Event_Await_Args *a) {
    if (a && a->event) a->event->ready = true;
    return nullptr;
}
PJRT_Error* evt_destroy(PJRT_Event_Destroy_Args *a) {
    if (a && a->event) delete a->event;
    return nullptr;
}

PJRT_Error* client_create(PJRT_Client_Create_Args *a) {
    auto *c = new (std::nothrow) PJRT_Client{};
    if (!c) return nullptr;
    c->devs[0].id = 0; c->devs[1].id = 1;
    c->ptrs[0] = &c->devs[0]; c->ptrs[1] = &c->devs[1];
    a->client = c;
    return nullptr;
}
PJRT_Error* client_destroy(PJRT_Client_Destroy_Args *a) {
    if (a && a->client) delete a->client;
    return nullptr;
}
PJRT_Error* client_platform_name(PJRT_Client_PlatformName_Args *a) {
    static const char kName[] = "fake-tpu";
    a->platform_name = kName;
    a->platform_name_size = sizeof(kName) - 1;
    return nullptr;
}
PJRT_Error* client_addressable(PJRT_Client_AddressableDevices_Args *a) {
    a->addressable_devices = a->client->ptrs;
    a->num_addressable_devices = 2;
    return nullptr;
}
PJRT_Error* buf_from_host(PJRT_Client_BufferFromHostBuffer_Args *a) {
    size_t bytes = 1;
    for (size_t i = 0; i < a->num_dims; ++i) bytes *= static_cast<size_t>(a->dims[i]);
    auto *b = new (std::nothrow) PJRT_Buffer{};
    b->dev = a->device;
    b->deleted = false;
    b->hbm.resize(bytes);
    if (a->data && bytes > 0) {
        std::memcpy(b->hbm.data(), a->data, bytes);
        if (g_inject_leak.load() != 0 && static_cast<const uint8_t *>(a->data)[0] == 0U) {
            b->hbm[bytes / 2] = 0x7EU;
        }
    }
    a->done_with_host_buffer = new PJRT_Event{true};
    a->buffer = b;
    return nullptr;
}
PJRT_Error* buf_to_host(PJRT_Buffer_ToHostBuffer_Args *a) {
    if (a->src && !a->src->deleted && a->dst) {
        const size_t n = (a->dst_size < a->src->hbm.size()) ? a->dst_size : a->src->hbm.size();
        std::memcpy(a->dst, a->src->hbm.data(), n);
    }
    a->event = new PJRT_Event{true};
    return nullptr;
}
PJRT_Error* buf_delete(PJRT_Buffer_Delete_Args *a) {
    if (a && a->buffer) a->buffer->deleted = true;
    return nullptr;
}
PJRT_Error* buf_destroy(PJRT_Buffer_Destroy_Args *a) {
    if (a && a->buffer) delete a->buffer;
    return nullptr;
}

PJRT_Api make_api() {
    PJRT_Api api{};
    api.struct_size = sizeof(PJRT_Api);
    api.pjrt_api_version.struct_size = PJRT_Api_Version_STRUCT_SIZE;
    api.pjrt_api_version.major_version = PJRT_API_MAJOR;
    api.pjrt_api_version.minor_version = 50;
    api.PJRT_Error_Destroy = err_destroy;
    api.PJRT_Plugin_Initialize = plugin_init;
    api.PJRT_Event_Destroy = evt_destroy;
    api.PJRT_Event_Await = evt_await;
    api.PJRT_Client_Create = client_create;
    api.PJRT_Client_Destroy = client_destroy;
    api.PJRT_Client_PlatformName = reinterpret_cast<NodusPjrtOpaqueFn *>(client_platform_name);
    api.PJRT_Client_AddressableDevices = reinterpret_cast<NodusPjrtOpaqueFn *>(client_addressable);
    api.PJRT_Client_BufferFromHostBuffer = buf_from_host;
    api.PJRT_Buffer_Destroy = buf_destroy;
    api.PJRT_Buffer_Delete = buf_delete;
    api.PJRT_Buffer_ToHostBuffer = buf_to_host;
    return api;
}

const PJRT_Api g_api = make_api();

}  // namespace

extern "C" {
void fake_pjrt_set_inject_leak(int enable) { g_inject_leak.store(enable); }
const PJRT_Api* GetPjrtApi(void) { return &g_api; }
}
