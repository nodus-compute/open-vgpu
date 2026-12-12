/* Copyright 2022 The OpenXLA Authors.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
==============================================================================*/

// Nodus adaptation: ABI-only subset. See README for the pinned source and CI probe.
#ifndef NODUS_PJRT_ABI_H
#define NODUS_PJRT_ABI_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#define NODUS_PJRT_TYPE(T) ::T
#else
#define NODUS_PJRT_TYPE(T) T
#endif
#define PJRT_STRUCT_SIZE(T, last) (offsetof(T, last) + sizeof(((T*)0)->last))
#define PJRT_DEFINE_STRUCT_TRAITS(T, last) \
    typedef struct T T; enum { T##_STRUCT_SIZE = PJRT_STRUCT_SIZE(T, last) }
#define PJRT_API_MAJOR 0

typedef struct PJRT_Extension_Base PJRT_Extension_Base;
typedef struct PJRT_NamedValue PJRT_NamedValue;
typedef struct PJRT_Client PJRT_Client;
typedef struct PJRT_Device PJRT_Device;
typedef struct PJRT_Memory PJRT_Memory;
typedef struct PJRT_LoadedExecutable PJRT_LoadedExecutable;
typedef struct PJRT_Event PJRT_Event;
typedef struct PJRT_Buffer PJRT_Buffer;
typedef struct PJRT_ExecuteOptions PJRT_ExecuteOptions;
typedef struct PJRT_Buffer_MemoryLayout PJRT_Buffer_MemoryLayout;

typedef struct PJRT_KeyValueGetCallback_Args PJRT_KeyValueGetCallback_Args;
typedef struct PJRT_KeyValueTryGetCallback_Args PJRT_KeyValueTryGetCallback_Args;
typedef struct PJRT_KeyValuePutCallback_Args PJRT_KeyValuePutCallback_Args;

struct PJRT_Api_Version {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  int major_version;
  int minor_version;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Api_Version, minor_version);

typedef struct PJRT_Error PJRT_Error;

struct PJRT_Error_Destroy_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Error* error;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Error_Destroy_Args, error);

typedef void PJRT_Error_Destroy(PJRT_Error_Destroy_Args* args);

struct PJRT_Error_Message_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  const PJRT_Error* error;
  const char* message;
  size_t message_size;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Error_Message_Args, message_size);

typedef void PJRT_Error_Message(PJRT_Error_Message_Args* args);

typedef enum {
  PJRT_Error_Code_OK = 0,
  PJRT_Error_Code_CANCELLED = 1,
  PJRT_Error_Code_UNKNOWN = 2,
  PJRT_Error_Code_INVALID_ARGUMENT = 3,
  PJRT_Error_Code_DEADLINE_EXCEEDED = 4,
  PJRT_Error_Code_NOT_FOUND = 5,
  PJRT_Error_Code_ALREADY_EXISTS = 6,
  PJRT_Error_Code_PERMISSION_DENIED = 7,
  PJRT_Error_Code_RESOURCE_EXHAUSTED = 8,
  PJRT_Error_Code_FAILED_PRECONDITION = 9,
  PJRT_Error_Code_ABORTED = 10,
  PJRT_Error_Code_OUT_OF_RANGE = 11,
  PJRT_Error_Code_UNIMPLEMENTED = 12,
  PJRT_Error_Code_INTERNAL = 13,
  PJRT_Error_Code_UNAVAILABLE = 14,
  PJRT_Error_Code_DATA_LOSS = 15,
  PJRT_Error_Code_UNAUTHENTICATED = 16
} PJRT_Error_Code;

typedef void (*PJRT_Error_PayloadVisitor)(const char* key, size_t key_size,
                                          const char* value, size_t value_size,
                                          void* user_arg);

typedef struct PJRT_Error_FunctionTable {
  size_t struct_size;
  size_t instance_size;
  PJRT_Extension_Base* extension_start;
  void (*destroy)(PJRT_Error* error);
  void (*message)(const PJRT_Error* error, const char** message,
                  size_t* message_size);
  PJRT_Error_Code (*get_code)(const PJRT_Error* error);
  void (*for_each_payload)(const PJRT_Error* error,
                           PJRT_Error_PayloadVisitor visitor, void* user_arg);
} PJRT_Error_FunctionTable;
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Error_FunctionTable, for_each_payload);

struct PJRT_Error {
  const struct PJRT_Error_FunctionTable* vtable;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Error, vtable);

struct PJRT_Error_GetCode_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  const PJRT_Error* error;
  PJRT_Error_Code code;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Error_GetCode_Args, code);

typedef PJRT_Error* PJRT_Error_GetCode(PJRT_Error_GetCode_Args* args);

struct PJRT_Error_ForEachPayload_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  const PJRT_Error* error;
  PJRT_Error_PayloadVisitor visitor;
  void* user_arg;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Error_ForEachPayload_Args, user_arg);

typedef PJRT_Error* PJRT_Error_ForEachPayload(
    PJRT_Error_ForEachPayload_Args* args);

struct PJRT_Plugin_Initialize_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Plugin_Initialize_Args, extension_start);

typedef PJRT_Error* PJRT_Plugin_Initialize(PJRT_Plugin_Initialize_Args* args);

struct PJRT_Event_Destroy_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Event* event;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Event_Destroy_Args, event);

typedef PJRT_Error* PJRT_Event_Destroy(PJRT_Event_Destroy_Args* args);

struct PJRT_Event_Await_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Event* event;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Event_Await_Args, event);

typedef PJRT_Error* PJRT_Event_Await(PJRT_Event_Await_Args* args);

typedef PJRT_Error* (*PJRT_KeyValueGetCallback)(
    PJRT_KeyValueGetCallback_Args* args);

typedef PJRT_Error* (*PJRT_KeyValueTryGetCallback)(
    PJRT_KeyValueTryGetCallback_Args* args);

typedef PJRT_Error* (*PJRT_KeyValuePutCallback)(
    PJRT_KeyValuePutCallback_Args* args);

struct PJRT_Client_Create_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  const PJRT_NamedValue* create_options;
  size_t num_options;
  PJRT_KeyValueGetCallback kv_get_callback;
  void* kv_get_user_arg;
  PJRT_KeyValuePutCallback kv_put_callback;
  void* kv_put_user_arg;
  PJRT_Client* client;
  PJRT_KeyValueTryGetCallback kv_try_get_callback;
  void* kv_try_get_user_arg;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Client_Create_Args, kv_try_get_user_arg);

typedef PJRT_Error* PJRT_Client_Create(PJRT_Client_Create_Args* args);

struct PJRT_Client_Destroy_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Client* client;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Client_Destroy_Args, client);

typedef PJRT_Error* PJRT_Client_Destroy(PJRT_Client_Destroy_Args* args);

struct PJRT_Program {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  char* code;
  size_t code_size;
  const char* format;
  size_t format_size;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Program, format_size);

struct PJRT_Client_Compile_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Client* client;
  const PJRT_Program* program;
  const char* compile_options;
  size_t compile_options_size;
  PJRT_LoadedExecutable* executable;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Client_Compile_Args, executable);

typedef PJRT_Error* PJRT_Client_Compile(PJRT_Client_Compile_Args* args);

typedef enum {
  PJRT_Buffer_Type_INVALID,
  PJRT_Buffer_Type_PRED,
  PJRT_Buffer_Type_S8,
  PJRT_Buffer_Type_S16,
  PJRT_Buffer_Type_S32,
  PJRT_Buffer_Type_S64,
  PJRT_Buffer_Type_U8,
  PJRT_Buffer_Type_U16,
  PJRT_Buffer_Type_U32,
  PJRT_Buffer_Type_U64,
  PJRT_Buffer_Type_F16,
  PJRT_Buffer_Type_F32,
  PJRT_Buffer_Type_F64,
  PJRT_Buffer_Type_BF16,
  PJRT_Buffer_Type_C64,
  PJRT_Buffer_Type_C128,
  PJRT_Buffer_Type_F8E5M2,
  PJRT_Buffer_Type_F8E4M3FN,
  PJRT_Buffer_Type_F8E4M3B11FNUZ,
  PJRT_Buffer_Type_F8E5M2FNUZ,
  PJRT_Buffer_Type_F8E4M3FNUZ,
  PJRT_Buffer_Type_S4,
  PJRT_Buffer_Type_U4,
  PJRT_Buffer_Type_TOKEN,
  PJRT_Buffer_Type_S2,
  PJRT_Buffer_Type_U2,
  PJRT_Buffer_Type_F8E4M3,
  PJRT_Buffer_Type_F8E3M4,
  PJRT_Buffer_Type_F8E8M0FNU,
  PJRT_Buffer_Type_F4E2M1FN,
  PJRT_Buffer_Type_S1,
  PJRT_Buffer_Type_U1,
  PJRT_Buffer_Type_F6E2M3FN,
  PJRT_Buffer_Type_F6E3M2FN,
  PJRT_Buffer_Type_F8E5M3FNU,
} PJRT_Buffer_Type;

typedef enum {
  PJRT_HostBufferSemantics_kImmutableOnlyDuringCall,
  PJRT_HostBufferSemantics_kImmutableUntilTransferCompletes,
  PJRT_HostBufferSemantics_kImmutableZeroCopy,
  PJRT_HostBufferSemantics_kMutableZeroCopy,
} PJRT_HostBufferSemantics;

struct PJRT_Client_BufferFromHostBuffer_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Client* client;
  const void* data;
  PJRT_Buffer_Type type;
  const int64_t* dims;
  size_t num_dims;
  const int64_t* byte_strides;
  size_t num_byte_strides;
  PJRT_HostBufferSemantics host_buffer_semantics;
  PJRT_Device* device;
  PJRT_Memory* memory;
  PJRT_Buffer_MemoryLayout* device_layout;
  PJRT_Event* done_with_host_buffer;
  PJRT_Buffer* buffer;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Client_BufferFromHostBuffer_Args, buffer);

typedef PJRT_Error* PJRT_Client_BufferFromHostBuffer(
    PJRT_Client_BufferFromHostBuffer_Args* args);

struct PJRT_LoadedExecutable_Destroy_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_LoadedExecutable* executable;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_LoadedExecutable_Destroy_Args, executable);

typedef PJRT_Error* PJRT_LoadedExecutable_Destroy(
    PJRT_LoadedExecutable_Destroy_Args* args);

struct PJRT_LoadedExecutable_Execute_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_LoadedExecutable* executable;
  PJRT_ExecuteOptions* options;
  PJRT_Buffer* const* const* argument_lists;
  size_t num_devices;
  size_t num_args;
  PJRT_Buffer** const* output_lists;
  PJRT_Event** device_complete_events;
  PJRT_Device* execute_device;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_LoadedExecutable_Execute_Args, execute_device);

typedef PJRT_Error* PJRT_LoadedExecutable_Execute(
    PJRT_LoadedExecutable_Execute_Args* args);

struct PJRT_Buffer_Destroy_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_Destroy_Args, buffer);

typedef PJRT_Error* PJRT_Buffer_Destroy(PJRT_Buffer_Destroy_Args* args);

struct PJRT_Buffer_ElementType_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  PJRT_Buffer_Type type;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_ElementType_Args, type);

typedef PJRT_Error* PJRT_Buffer_ElementType(PJRT_Buffer_ElementType_Args* args);

struct PJRT_Buffer_Dimensions_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  const int64_t* dims;
  size_t num_dims;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_Dimensions_Args, num_dims);

typedef PJRT_Error* PJRT_Buffer_Dimensions(PJRT_Buffer_Dimensions_Args* args);

struct PJRT_Buffer_ToHostBuffer_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* src;
  PJRT_Buffer_MemoryLayout* host_layout;
  void* dst;
  size_t dst_size;
  PJRT_Event* event;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_ToHostBuffer_Args, event);

typedef PJRT_Error* PJRT_Buffer_ToHostBuffer(
    PJRT_Buffer_ToHostBuffer_Args* args);

struct PJRT_Buffer_OnDeviceSizeInBytes_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  size_t on_device_size_in_bytes;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_OnDeviceSizeInBytes_Args,
                          on_device_size_in_bytes);

typedef PJRT_Error* PJRT_Buffer_OnDeviceSizeInBytes(
    PJRT_Buffer_OnDeviceSizeInBytes_Args* args);

struct PJRT_Buffer_Delete_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_Delete_Args, buffer);

typedef PJRT_Error* PJRT_Buffer_Delete(PJRT_Buffer_Delete_Args* args);

struct PJRT_Buffer_IsDeleted_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  bool is_deleted;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_IsDeleted_Args, is_deleted);

typedef PJRT_Error* PJRT_Buffer_IsDeleted(PJRT_Buffer_IsDeleted_Args* args);

struct PJRT_Buffer_Device_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  PJRT_Device* device;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_Device_Args, device);

typedef PJRT_Error* PJRT_Buffer_Device(PJRT_Buffer_Device_Args* args);

struct PJRT_Buffer_Memory_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  PJRT_Memory* memory;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_Memory_Args, memory);

typedef PJRT_Error* PJRT_Buffer_Memory(PJRT_Buffer_Memory_Args* args);

struct PJRT_Buffer_ReadyEvent_Args {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Buffer* buffer;
  PJRT_Event* event;
};
PJRT_DEFINE_STRUCT_TRAITS(PJRT_Buffer_ReadyEvent_Args, event);

typedef PJRT_Error* PJRT_Buffer_ReadyEvent(PJRT_Buffer_ReadyEvent_Args* args);

typedef void NodusPjrtOpaqueFn(void);
// Slots not invoked by Nodus retain their offset; the original pointer bytes are forwarded.
typedef struct PJRT_Api {
  size_t struct_size;
  PJRT_Extension_Base* extension_start;
  PJRT_Api_Version pjrt_api_version;
  NODUS_PJRT_TYPE(PJRT_Error_Destroy)* PJRT_Error_Destroy;
  NODUS_PJRT_TYPE(PJRT_Error_Message)* PJRT_Error_Message;
  NODUS_PJRT_TYPE(PJRT_Error_GetCode)* PJRT_Error_GetCode;
  NODUS_PJRT_TYPE(PJRT_Plugin_Initialize)* PJRT_Plugin_Initialize;
  NodusPjrtOpaqueFn* PJRT_Plugin_Attributes;
  NODUS_PJRT_TYPE(PJRT_Event_Destroy)* PJRT_Event_Destroy;
  NodusPjrtOpaqueFn* PJRT_Event_IsReady;
  NodusPjrtOpaqueFn* PJRT_Event_Error;
  NODUS_PJRT_TYPE(PJRT_Event_Await)* PJRT_Event_Await;
  NodusPjrtOpaqueFn* PJRT_Event_OnReady;
  NODUS_PJRT_TYPE(PJRT_Client_Create)* PJRT_Client_Create;
  NODUS_PJRT_TYPE(PJRT_Client_Destroy)* PJRT_Client_Destroy;
  NodusPjrtOpaqueFn* PJRT_Client_PlatformName;
  NodusPjrtOpaqueFn* PJRT_Client_ProcessIndex;
  NodusPjrtOpaqueFn* PJRT_Client_PlatformVersion;
  NodusPjrtOpaqueFn* PJRT_Client_Devices;
  NodusPjrtOpaqueFn* PJRT_Client_AddressableDevices;
  NodusPjrtOpaqueFn* PJRT_Client_LookupDevice;
  NodusPjrtOpaqueFn* PJRT_Client_LookupAddressableDevice;
  NodusPjrtOpaqueFn* PJRT_Client_AddressableMemories;
  NODUS_PJRT_TYPE(PJRT_Client_Compile)* PJRT_Client_Compile;
  NodusPjrtOpaqueFn* PJRT_Client_DefaultDeviceAssignment;
  NODUS_PJRT_TYPE(PJRT_Client_BufferFromHostBuffer)* PJRT_Client_BufferFromHostBuffer;
  NodusPjrtOpaqueFn* PJRT_DeviceDescription_Id;
  NodusPjrtOpaqueFn* PJRT_DeviceDescription_ProcessIndex;
  NodusPjrtOpaqueFn* PJRT_DeviceDescription_Attributes;
  NodusPjrtOpaqueFn* PJRT_DeviceDescription_Kind;
  NodusPjrtOpaqueFn* PJRT_DeviceDescription_DebugString;
  NodusPjrtOpaqueFn* PJRT_DeviceDescription_ToString;
  NodusPjrtOpaqueFn* PJRT_Device_GetDescription;
  NodusPjrtOpaqueFn* PJRT_Device_IsAddressable;
  NodusPjrtOpaqueFn* PJRT_Device_LocalHardwareId;
  NodusPjrtOpaqueFn* PJRT_Device_AddressableMemories;
  NodusPjrtOpaqueFn* PJRT_Device_DefaultMemory;
  NodusPjrtOpaqueFn* PJRT_Device_MemoryStats;
  NodusPjrtOpaqueFn* PJRT_Memory_Id;
  NodusPjrtOpaqueFn* PJRT_Memory_Kind;
  NodusPjrtOpaqueFn* PJRT_Memory_DebugString;
  NodusPjrtOpaqueFn* PJRT_Memory_ToString;
  NodusPjrtOpaqueFn* PJRT_Memory_AddressableByDevices;
  NodusPjrtOpaqueFn* PJRT_Executable_Destroy;
  NodusPjrtOpaqueFn* PJRT_Executable_Name;
  NodusPjrtOpaqueFn* PJRT_Executable_NumReplicas;
  NodusPjrtOpaqueFn* PJRT_Executable_NumPartitions;
  NodusPjrtOpaqueFn* PJRT_Executable_NumOutputs;
  NodusPjrtOpaqueFn* PJRT_Executable_SizeOfGeneratedCodeInBytes;
  NodusPjrtOpaqueFn* PJRT_Executable_GetCostAnalysis;
  NodusPjrtOpaqueFn* PJRT_Executable_OutputMemoryKinds;
  NodusPjrtOpaqueFn* PJRT_Executable_OptimizedProgram;
  NodusPjrtOpaqueFn* PJRT_Executable_Serialize;
  NODUS_PJRT_TYPE(PJRT_LoadedExecutable_Destroy)* PJRT_LoadedExecutable_Destroy;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_GetExecutable;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_AddressableDevices;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_Delete;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_IsDeleted;
  NODUS_PJRT_TYPE(PJRT_LoadedExecutable_Execute)* PJRT_LoadedExecutable_Execute;
  NodusPjrtOpaqueFn* PJRT_Executable_DeserializeAndLoad;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_Fingerprint;
  NODUS_PJRT_TYPE(PJRT_Buffer_Destroy)* PJRT_Buffer_Destroy;
  NODUS_PJRT_TYPE(PJRT_Buffer_ElementType)* PJRT_Buffer_ElementType;
  NODUS_PJRT_TYPE(PJRT_Buffer_Dimensions)* PJRT_Buffer_Dimensions;
  NodusPjrtOpaqueFn* PJRT_Buffer_UnpaddedDimensions;
  NodusPjrtOpaqueFn* PJRT_Buffer_DynamicDimensionIndices;
  NodusPjrtOpaqueFn* PJRT_Buffer_GetMemoryLayout;
  NODUS_PJRT_TYPE(PJRT_Buffer_OnDeviceSizeInBytes)* PJRT_Buffer_OnDeviceSizeInBytes;
  NODUS_PJRT_TYPE(PJRT_Buffer_Device)* PJRT_Buffer_Device;
  NODUS_PJRT_TYPE(PJRT_Buffer_Memory)* PJRT_Buffer_Memory;
  NODUS_PJRT_TYPE(PJRT_Buffer_Delete)* PJRT_Buffer_Delete;
  NODUS_PJRT_TYPE(PJRT_Buffer_IsDeleted)* PJRT_Buffer_IsDeleted;
  NodusPjrtOpaqueFn* PJRT_Buffer_CopyToDevice;
  NODUS_PJRT_TYPE(PJRT_Buffer_ToHostBuffer)* PJRT_Buffer_ToHostBuffer;
  NodusPjrtOpaqueFn* PJRT_Buffer_IsOnCpu;
  NODUS_PJRT_TYPE(PJRT_Buffer_ReadyEvent)* PJRT_Buffer_ReadyEvent;
  NodusPjrtOpaqueFn* PJRT_Buffer_UnsafePointer;
  NodusPjrtOpaqueFn* PJRT_Buffer_IncreaseExternalReferenceCount;
  NodusPjrtOpaqueFn* PJRT_Buffer_DecreaseExternalReferenceCount;
  NodusPjrtOpaqueFn* PJRT_Buffer_OpaqueDeviceMemoryDataPointer;
  NodusPjrtOpaqueFn* PJRT_CopyToDeviceStream_Destroy;
  NodusPjrtOpaqueFn* PJRT_CopyToDeviceStream_AddChunk;
  NodusPjrtOpaqueFn* PJRT_CopyToDeviceStream_TotalBytes;
  NodusPjrtOpaqueFn* PJRT_CopyToDeviceStream_GranuleSize;
  NodusPjrtOpaqueFn* PJRT_CopyToDeviceStream_CurrentBytes;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_Create;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_Destroy;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_PlatformName;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_PlatformVersion;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_GetDeviceDescriptions;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_Serialize;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_Attributes;
  NodusPjrtOpaqueFn* PJRT_Compile;
  NodusPjrtOpaqueFn* PJRT_Executable_OutputElementTypes;
  NodusPjrtOpaqueFn* PJRT_Executable_OutputDimensions;
  NodusPjrtOpaqueFn* PJRT_Buffer_CopyToMemory;
  NodusPjrtOpaqueFn* PJRT_Client_CreateViewOfDeviceBuffer;
  NodusPjrtOpaqueFn* PJRT_Executable_Fingerprint;
  NodusPjrtOpaqueFn* PJRT_Client_TopologyDescription;
  NodusPjrtOpaqueFn* PJRT_Executable_GetCompiledMemoryStats;
  NodusPjrtOpaqueFn* PJRT_Memory_Kind_Id;
  NodusPjrtOpaqueFn* PJRT_ExecuteContext_Create;
  NodusPjrtOpaqueFn* PJRT_ExecuteContext_Destroy;
  NodusPjrtOpaqueFn* PJRT_Buffer_CopyRawToHost;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_Destroy;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_TransferData;
  NodusPjrtOpaqueFn* PJRT_Client_CreateBuffersForAsyncHostToDevice;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_RetrieveBuffer;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_Device;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_BufferCount;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_BufferSize;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_SetBufferError;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_AddMetadata;
  NodusPjrtOpaqueFn* PJRT_Client_DmaMap;
  NodusPjrtOpaqueFn* PJRT_Client_DmaUnmap;
  NodusPjrtOpaqueFn* PJRT_Client_CreateUninitializedBuffer;
  NodusPjrtOpaqueFn* PJRT_Client_UpdateGlobalProcessInfo;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_Deserialize;
  NodusPjrtOpaqueFn* PJRT_Client_CreateAliasBuffer;
  NodusPjrtOpaqueFn* PJRT_Client_FulfillAliasBuffer;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_GetDeviceAssignment;
  NodusPjrtOpaqueFn* PJRT_Client_CreateErrorBuffer;
  NodusPjrtOpaqueFn* PJRT_AsyncHostToDeviceTransferManager_TransferLiteral;
  NodusPjrtOpaqueFn* PJRT_Buffer_CopyRawToHostFuture;
  NodusPjrtOpaqueFn* PJRT_Device_PoisonExecution;
  NodusPjrtOpaqueFn* PJRT_Device_CreateAsyncTrackingEvent;
  NodusPjrtOpaqueFn* PJRT_AsyncTrackingEvent_Destroy;
  NodusPjrtOpaqueFn* PJRT_Executable_GetCompileOptions;
  NodusPjrtOpaqueFn* PJRT_Buffer_DonateWithControlDependency;
  NodusPjrtOpaqueFn* PJRT_Event_Create;
  NodusPjrtOpaqueFn* PJRT_Event_Set;
  NodusPjrtOpaqueFn* PJRT_Device_GetAttributes;
  NodusPjrtOpaqueFn* PJRT_Client_Load;
  NodusPjrtOpaqueFn* PJRT_LoadedExecutable_AddressableDeviceLogicalIds;
  NodusPjrtOpaqueFn* PJRT_Buffer_Bitcast;
  NODUS_PJRT_TYPE(PJRT_Error_ForEachPayload)* PJRT_Error_ForEachPayload;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_Fingerprint;
  NodusPjrtOpaqueFn* PJRT_Executable_ParameterMemoryKinds;
  NodusPjrtOpaqueFn* PJRT_Device_ClearMemoryStats;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_MakeCanonicalShapeForMemorySpace;
  NodusPjrtOpaqueFn* PJRT_TopologyDescription_GetMemorySpaceKindIds;
} PJRT_Api;
enum { NODUS_PJRT_API_PREFIX = PJRT_STRUCT_SIZE(PJRT_Api, PJRT_Buffer_ToHostBuffer) };
const PJRT_Api* GetPjrtApi(void);
#undef NODUS_PJRT_TYPE
#ifdef __cplusplus
}
#endif
#endif
