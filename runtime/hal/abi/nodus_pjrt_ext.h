/* SPDX-License-Identifier: Apache-2.0
 * Companion OpenXLA PJRT C-API v0 structs used by hal_pjrt.cc (pinned from xla/pjrt/c/pjrt_c_api.h).
 */
#ifndef NODUS_PJRT_EXT_H
#define NODUS_PJRT_EXT_H
#include "nodus_pjrt_abi.h"
#ifdef __cplusplus
extern "C" {
#endif

struct PJRT_Client_AddressableDevices_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Client* client;
  PJRT_Device* const* addressable_devices;
  size_t num_addressable_devices;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Client_AddressableDevices_Args, num_addressable_devices);
typedef PJRT_Error* PJRT_Client_AddressableDevices_Fn(PJRT_Client_AddressableDevices_Args* args);

struct PJRT_Client_PlatformName_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Client* client;
  const char* platform_name;
  size_t platform_name_size;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Client_PlatformName_Args, platform_name_size);
typedef PJRT_Error* PJRT_Client_PlatformName_Fn(PJRT_Client_PlatformName_Args* args);

#ifdef __cplusplus
}
#endif
#endif /* NODUS_PJRT_EXT_H */
