# SPDX-License-Identifier: Apache-2.0
# Standalone Makefile for the open-vgpu Apache-2.0 open-core runtime.
#
# MUST compile and pass its full conformance test suite with ZERO compile-time
# or link-time references to any closed-source nodus-fabric plugin, and ZERO
# CUDA/ROCm/Metal/Neuron/PJRT/Gaudi vendor SDK headers anywhere under this
# directory (enforced by `make verify-boundary` / `scripts/audit_boundary.sh`).

UNAME_S := $(shell uname -s)
CXX      ?= g++
CC       ?= gcc
AR       ?= ar
BUILD_DIR ?= build

CXXFLAGS ?= -std=c++20 -O2 -fPIC -fvisibility=hidden -Wall -Wextra -Werror -Iinclude
CFLAGS   ?= -std=c11 -O2 -fPIC -fvisibility=hidden -Wall -Wextra -Werror -Iinclude

ifeq ($(UNAME_S),Darwin)
  SHLIB_EXT   := dylib
  SHLIB_FLAG  := -dynamiclib
  SONAME_FLAG := -install_name @rpath/libopen_vgpu.1.dylib
  INTERPOSE_SONAME_FLAG := -install_name @rpath/libnodus_interpose.1.dylib
  LDFLAGS     ?= -pthread -ldl
else
  SHLIB_EXT   := so
  SHLIB_FLAG  := -shared
  SONAME_FLAG := -Wl,-soname,libopen_vgpu.so.1
  INTERPOSE_SONAME_FLAG := -Wl,-soname,libnodus_interpose.so.1 -Wl,--exclude-libs,ALL
  LDFLAGS     ?= -pthread -ldl -lrt
endif

# --- Apache-2.0 open-core: NodusBind + NodusLoom + NodusPulse + NodusYield +
# K8s DRA surface + nodus_ext_v1 plugin host + reference CPU HAL. ---------
CORE_SRCS := src/nodus_crc32c.cc \
             src/nodus_bind_registry.cc \
             src/nodus_ext_host.cc \
             src/nodus_dra.cc \
             src/nodus_pulse.cc \
             src/nodus_yield.cc \
             src/nodus_loom.cc \
             hal/hal_cpu.cc

CORE_OBJS := $(patsubst %.cc,$(BUILD_DIR)/%.o,$(CORE_SRCS))

STATIC_LIB := $(BUILD_DIR)/libopen_vgpu.a
SHARED_LIB := $(BUILD_DIR)/libopen_vgpu.$(SHLIB_EXT)

# --- Zero-code drop-in adoption layer: libnodus_interpose.so --------------
INTERPOSE_SRC := interpose/nodus_interpose.c
INTERPOSE_OBJ := $(BUILD_DIR)/nodus_interpose.o
HAL_CUDA_ZH_SRC := hal/hal_cuda_zh.c
HAL_CUDA_ZH_OBJ := $(BUILD_DIR)/hal_cuda_zh.o
INTERPOSE_SO := $(BUILD_DIR)/libnodus_interpose.$(SHLIB_EXT)

# Optional reference silicon HAL plugins built WITHOUT any vendor SDK headers
# (standard practice already used throughout this repository: vendor DSOs are
# dlopen'd by their own ABI, never #include'd against). Only the backends
# whose zero-header plugin files exist in hal/ are built.
OPT_HAL_SRCS := $(wildcard hal/hal_rocm.cc hal/hal_neuron.cc hal/hal_pjrt.cc hal/hal_gaudi.cc)
OPT_HAL_SOS  := $(patsubst hal/%.cc,$(BUILD_DIR)/lib%.so,$(OPT_HAL_SRCS))

.PHONY: all test test-headers test-sanitized test-tsan verify-boundary verify-chip-agnostic audit-boundary fake-drivers test-interpose clean

all: $(STATIC_LIB) $(SHARED_LIB) $(INTERPOSE_SO) $(OPT_HAL_SOS)

$(BUILD_DIR)/src/%.o: src/%.cc include/nodus_bind.h include/nodus_ext_v1.h include/nodus_dra.h include/nodus_open_vgpu.h src/internal.hpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(BUILD_DIR)/hal/%.o: hal/%.cc include/nodus_bind.h src/internal.hpp
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(STATIC_LIB): $(CORE_OBJS)
	@mkdir -p $(dir $@)
	$(AR) rcs $@ $^

$(SHARED_LIB): $(CORE_OBJS)
	@mkdir -p $(dir $@)
	$(CXX) $(SHLIB_FLAG) $(SONAME_FLAG) -o $@ $^ $(LDFLAGS)
	@if [ "$(UNAME_S)" != "Darwin" ]; then ln -sf libopen_vgpu.so $(BUILD_DIR)/libopen_vgpu.so.1; fi

$(INTERPOSE_OBJ): $(INTERPOSE_SRC) include/nodus_interpose.h include/nodus_open_vgpu.h
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(HAL_CUDA_ZH_OBJ): $(HAL_CUDA_ZH_SRC) include/nodus_bind.h
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c $< -o $@

$(INTERPOSE_SO): $(INTERPOSE_OBJ) $(HAL_CUDA_ZH_OBJ) $(STATIC_LIB)
	@mkdir -p $(dir $@)
	$(CXX) $(SHLIB_FLAG) $(INTERPOSE_SONAME_FLAG) -o $@ $(INTERPOSE_OBJ) $(HAL_CUDA_ZH_OBJ) $(STATIC_LIB) $(LDFLAGS)
	@if [ "$(UNAME_S)" != "Darwin" ]; then ln -sf libnodus_interpose.so $(BUILD_DIR)/libnodus_interpose.so.1; fi

$(BUILD_DIR)/libhal_rocm.so: hal/hal_rocm.cc hal/hal_crc32c.hpp include/nodus_bind.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -shared -o $@ $< $(LDFLAGS)

$(BUILD_DIR)/libhal_neuron.so: hal/hal_neuron.cc hal/hal_crc32c.hpp include/nodus_bind.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -shared -o $@ $< $(LDFLAGS)

$(BUILD_DIR)/libhal_pjrt.so: hal/hal_pjrt.cc hal/hal_crc32c.hpp hal/abi/nodus_pjrt_ext.h include/nodus_bind.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -shared -o $@ $< $(LDFLAGS)

$(BUILD_DIR)/libhal_gaudi.so: hal/hal_gaudi.cc hal/hal_crc32c.hpp hal/abi/nodus_synapse_abi.h include/nodus_bind.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -shared -o $@ $< $(LDFLAGS)

# --- Standalone conformance tests ------------------------------------------
$(BUILD_DIR)/test_open_vgpu_c11: tests/test_open_vgpu_c11.c $(STATIC_LIB)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $< $(STATIC_LIB) -lstdc++ $(LDFLAGS) -o $@

$(BUILD_DIR)/libtest_ext_dummy.so: tests/test_ext_dummy_plugin.c include/nodus_ext_v1.h include/nodus_bind.h
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -shared $< -o $@

$(BUILD_DIR)/test_open_vgpu_conformance: tests/test_open_vgpu_conformance.cc $(STATIC_LIB) $(BUILD_DIR)/libtest_ext_dummy.so
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -DNODUS_TEST_BUILD_DIR=\"$(BUILD_DIR)\" $< $(STATIC_LIB) $(LDFLAGS) -o $@

# Mock vendor DSOs for cross-HAL dlopen ABI contract tests (NEVER physical silicon benchmarks).
$(BUILD_DIR)/fake/libfake_amdhip64.so: tests/fake_drivers/fake_amdhip64.cc
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -fvisibility=default -shared -o $@ $< $(LDFLAGS)
$(BUILD_DIR)/fake/libfake_rccl.so: tests/fake_drivers/fake_rccl.cc
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -fvisibility=default -shared -o $@ $< $(LDFLAGS)
$(BUILD_DIR)/fake/libfake_nrt.so: tests/fake_drivers/fake_nrt.cc
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -fvisibility=default -shared -o $@ $< $(LDFLAGS)
$(BUILD_DIR)/fake/libfake_pjrt.so: tests/fake_drivers/fake_pjrt.cc hal/abi/nodus_pjrt_abi.h hal/abi/nodus_pjrt_ext.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -fvisibility=default -shared -o $@ $< $(LDFLAGS)
$(BUILD_DIR)/fake/libfake_synapse.so: tests/fake_drivers/fake_synapse.cc hal/abi/nodus_synapse_abi.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -fvisibility=default -shared -o $@ $< $(LDFLAGS)

fake-drivers: $(BUILD_DIR)/fake/libfake_amdhip64.so $(BUILD_DIR)/fake/libfake_rccl.so \
              $(BUILD_DIR)/fake/libfake_nrt.so $(BUILD_DIR)/fake/libfake_pjrt.so \
              $(BUILD_DIR)/fake/libfake_synapse.so

# --- Zero-code drop-in interposer conformance tests (mock CUDA double) ----
$(BUILD_DIR)/libfake_cuda.so: tests/fake_libcuda.c
	@mkdir -p $(dir $@)
	$(CC) -std=gnu11 -O2 -fPIC -shared -Wall -Wextra -o $@ $<
	ln -sf libfake_cuda.so $(BUILD_DIR)/libcuda.so.1

$(BUILD_DIR)/test_interpose_conformance: tests/test_interpose_conformance.c $(INTERPOSE_SO) $(SHARED_LIB) $(BUILD_DIR)/libfake_cuda.so
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -L$(BUILD_DIR) -Wl,-rpath,'$$ORIGIN' \
	    -o $@ $< -lfake_cuda -lnodus_interpose -lopen_vgpu $(LDFLAGS)

$(BUILD_DIR)/test_interpose_hard_cap: tests/test_interpose_hard_cap.c $(INTERPOSE_SO) $(BUILD_DIR)/libfake_cuda.so
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -L$(BUILD_DIR) -Wl,-rpath,'$$ORIGIN' \
	    -o $@ $< -lfake_cuda -lnodus_interpose $(LDFLAGS)

$(BUILD_DIR)/test_interpose_mock_mode: tests/test_interpose_mock_mode.c $(INTERPOSE_SO)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -L$(BUILD_DIR) -Wl,-rpath,'$$ORIGIN' \
	    -o $@ $< -lnodus_interpose $(LDFLAGS)

$(BUILD_DIR)/test_hal_plugins: tests/test_hal_plugins.cc $(STATIC_LIB)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) $< $(STATIC_LIB) $(LDFLAGS) -o $@

test-python-interpose: $(INTERPOSE_SO) $(BUILD_DIR)/libfake_cuda.so
	LD_PRELOAD=$(abspath $(INTERPOSE_SO)) LD_LIBRARY_PATH=$(BUILD_DIR) NODUS_INTERPOSE_MODE=cuda \
	    NODUS_MEM_LIMIT_MB=10 NODUS_LOOM_ENABLE=1 NODUS_LOOM_OVERCOMMIT_MB=64 NODUS_LOOM_MIN_ALLOC_MB=1 \
	    python3 -c 'import ctypes; c=ctypes.CDLL("libcuda.so.1"); p1=ctypes.c_ulonglong(0); p2=ctypes.c_ulonglong(0); p3=ctypes.c_ulonglong(0); assert c.cuMemAlloc(ctypes.byref(p1),8<<20)==0 and p1.value!=0; assert c.cuMemAlloc(ctypes.byref(p2),8<<20)==0; assert c.cuMemAlloc(ctypes.byref(p3),12<<20)==2; assert c.cuMemFree(p1)==0 and c.cuMemFree(p2)==0; print("PASS: python3 dlopen(libcuda.so.1) interposition + spill + hard cap")'

test-interpose: $(BUILD_DIR)/test_interpose_conformance $(BUILD_DIR)/test_interpose_hard_cap $(BUILD_DIR)/test_interpose_mock_mode
	NODUS_INTERPOSE_MODE=mock $(BUILD_DIR)/test_interpose_mock_mode
	$(BUILD_DIR)/test_interpose_mock_mode
	LD_PRELOAD=$${INTERPOSE_PRELOAD_PREFIX}$(abspath $(INTERPOSE_SO)) LD_LIBRARY_PATH=$(BUILD_DIR) NODUS_INTERPOSE_MODE=cuda \
	    NODUS_LOOM_OVERCOMMIT_MB=64 NODUS_LOOM_MIN_ALLOC_MB=1 $(BUILD_DIR)/test_interpose_conformance
	rm -f /tmp/open_vgpu_best_effort_pulse.shm
	LD_PRELOAD=$${INTERPOSE_PRELOAD_PREFIX}$(abspath $(INTERPOSE_SO)) LD_LIBRARY_PATH=$(BUILD_DIR) NODUS_INTERPOSE_MODE=cuda \
	    NODUS_WORKLOAD_CLASS=best_effort NODUS_PULSE_SHM=/tmp/open_vgpu_best_effort_pulse.shm \
	    $(BUILD_DIR)/test_interpose_conformance
	rm -f /tmp/open_vgpu_best_effort_pulse.shm
	rm -f /tmp/open_vgpu_hard_cap_test.shm
	LD_PRELOAD=$${INTERPOSE_PRELOAD_PREFIX}$(abspath $(INTERPOSE_SO)) LD_LIBRARY_PATH=$(BUILD_DIR) NODUS_INTERPOSE_MODE=cuda \
	    NODUS_SHARED=/tmp/open_vgpu_hard_cap_test.shm NODUS_MEM_LIMIT_MB=10 NODUS_LOOM_ENABLE=0 $(BUILD_DIR)/test_interpose_hard_cap
	rm -f /tmp/open_vgpu_hard_cap_test.shm
	LD_PRELOAD=$${INTERPOSE_PRELOAD_PREFIX}$(abspath $(INTERPOSE_SO)) LD_LIBRARY_PATH=$(BUILD_DIR) NODUS_INTERPOSE_MODE=cuda \
	    NODUS_SHARED=/tmp/open_vgpu_hard_cap_test.shm NODUS_MEM_LIMIT_MB=10 NODUS_LOOM_ENABLE=1 \
	    NODUS_LOOM_OVERCOMMIT_MB=64 NODUS_LOOM_MIN_ALLOC_MB=1 $(BUILD_DIR)/test_interpose_hard_cap
	rm -f /tmp/open_vgpu_hard_cap_test.shm

verify-chip-agnostic:
	@echo "[open-vgpu runtime] Checking for ZERO vendor accelerator SDK headers..."
	@! grep -rnE '#include[[:space:]]*[<"](cuda|nccl|hip/|rocm|Metal|nrt/|pjrt|synapse)' include/ src/ hal/ interpose/
	@echo "PASS: runtime/, include/, src/, hal/, and interpose/ contain ZERO vendor SDK headers."

verify-boundary: verify-chip-agnostic
	@echo "[open-vgpu runtime] Checking for ZERO closed-source nodus-fabric references..."
	@! grep -rnE '(nodus_fabric|nodus-fabric|nodus_warp|nodus_mend|nodus_weave|nodus_seal|nodus_forge|nodus_tensor_stream|nodus_elastic|nodus_orch|nodus_attest)' include/ src/ hal/ interpose/ tests/
	@echo "PASS: ZERO closed-source nodus-fabric symbol references anywhere in runtime/."

audit-boundary:
	../scripts/audit_boundary.sh

ifeq ($(UNAME_S),Linux)
test: verify-boundary test-headers all fake-drivers $(BUILD_DIR)/test_open_vgpu_c11 $(BUILD_DIR)/test_open_vgpu_conformance $(BUILD_DIR)/test_hal_plugins test-interpose test-python-interpose
	./$(BUILD_DIR)/test_open_vgpu_c11
	./$(BUILD_DIR)/test_open_vgpu_conformance
	./$(BUILD_DIR)/test_hal_plugins
else
test: verify-boundary test-headers all $(BUILD_DIR)/test_open_vgpu_c11 $(BUILD_DIR)/test_open_vgpu_conformance test-interpose
	./$(BUILD_DIR)/test_open_vgpu_c11
	./$(BUILD_DIR)/test_open_vgpu_conformance
endif

test-headers:
	@mkdir -p $(BUILD_DIR)
	@printf '#include "nodus_bind.h"\n#include "nodus_ext_v1.h"\n#include "nodus_dra.h"\n#include "nodus_open_vgpu.h"\n#include "nodus_interpose.h"\n#ifndef NODUS_CONTINUUM_HAL_H\n#error missing NODUS_CONTINUUM_HAL_H compat guard\n#endif\nint nodus_hdr_c11_ok(void){return (int)sizeof(nodus_pulse_line_t)==128;}\n' > $(BUILD_DIR)/hdr_check.c
	$(CC) -std=c11 -Wall -Wextra -Werror -pedantic -Iinclude -c $(BUILD_DIR)/hdr_check.c -o $(BUILD_DIR)/hdr_check_c11.o
	@printf '#include "nodus_interpose.h"\n#include "nodus_open_vgpu.h"\n#include "nodus_dra.h"\n#include "nodus_ext_v1.h"\n#include "nodus_bind.h"\nstatic_assert(sizeof(nodus_pulse_line_t)==128);\nint nodus_hdr_cpp20_ok(){return 1;}\n' > $(BUILD_DIR)/hdr_check.cc
	$(CXX) -std=c++20 -Wall -Wextra -Werror -Iinclude -c $(BUILD_DIR)/hdr_check.cc -o $(BUILD_DIR)/hdr_check_cpp20.o
	@echo "PASS: C11 (-pedantic) and C++20 header compatibility checks passed."

test-sanitized:
	$(MAKE) BUILD_DIR=build-asan \
		CXXFLAGS="-std=c++20 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer -Iinclude" \
		CFLAGS="-std=c11 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer -Iinclude" \
		LDFLAGS="-pthread -ldl -lrt -fsanitize=address,undefined" \
		verify-boundary test-headers all build-asan/test_open_vgpu_c11 build-asan/test_open_vgpu_conformance \
		build-asan/test_interpose_conformance build-asan/test_interpose_hard_cap build-asan/test_interpose_mock_mode
	UBSAN_OPTIONS=halt_on_error=1 ASAN_OPTIONS=detect_leaks=1 ./build-asan/test_open_vgpu_c11
	UBSAN_OPTIONS=halt_on_error=1 ASAN_OPTIONS=detect_leaks=1 ./build-asan/test_open_vgpu_conformance
	INTERPOSE_PRELOAD_PREFIX="$$($(CC) -print-file-name=libasan.so):" UBSAN_OPTIONS=halt_on_error=1 ASAN_OPTIONS=detect_leaks=1 $(MAKE) BUILD_DIR=build-asan \
		CXXFLAGS="-std=c++20 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer -Iinclude" \
		CFLAGS="-std=c11 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer -Iinclude" \
		LDFLAGS="-pthread -ldl -lrt -fsanitize=address,undefined" test-interpose

test-tsan:
	$(MAKE) BUILD_DIR=build-tsan \
		CXXFLAGS="-std=c++20 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -Wno-tsan -fsanitize=thread -fno-omit-frame-pointer -Iinclude" \
		CFLAGS="-std=c11 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -fsanitize=thread -fno-omit-frame-pointer -Iinclude" \
		LDFLAGS="-pthread -ldl -lrt -fsanitize=thread" \
		verify-boundary all build-tsan/test_open_vgpu_c11 build-tsan/test_open_vgpu_conformance \
		build-tsan/test_interpose_conformance build-tsan/test_interpose_hard_cap build-tsan/test_interpose_mock_mode
	TSAN_OPTIONS="halt_on_error=1" ./build-tsan/test_open_vgpu_c11
	TSAN_OPTIONS="halt_on_error=1" ./build-tsan/test_open_vgpu_conformance
	INTERPOSE_PRELOAD_PREFIX="$$($(CC) -print-file-name=libtsan.so):" TSAN_OPTIONS="halt_on_error=1" $(MAKE) BUILD_DIR=build-tsan \
		CXXFLAGS="-std=c++20 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -Wno-tsan -fsanitize=thread -fno-omit-frame-pointer -Iinclude" \
		CFLAGS="-std=c11 -O1 -g -fPIC -fvisibility=hidden -Wall -Wextra -Werror -fsanitize=thread -fno-omit-frame-pointer -Iinclude" \
		LDFLAGS="-pthread -ldl -lrt -fsanitize=thread" test-interpose

clean:
	rm -rf build build-asan build-tsan
