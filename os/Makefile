# SPDX-License-Identifier: Apache-2.0
# Build and test Nodus OS-level vGPU primitives (eBPF CO-RE + bridge + nodus-osd).

CLANG        ?= $(shell which clang clang-18 clang-17 clang-16 clang-15 clang-14 2>/dev/null | head -n 1)
CC           ?= gcc
CXX          ?= g++
AR           ?= ar
BUILD_DIR    ?= build
BPF_OUT      := $(BUILD_DIR)/bpf
ARCH         := $(shell uname -m | sed 's/x86_64/x86/; s/aarch64/arm64/')

LIBBPF_INC   ?=
LIBBPF_LIB   ?=
HAVE_LIBBPF  ?= $(shell pkg-config --exists libbpf 2>/dev/null && echo 1 || echo 0)

BPF_CFLAGS   := -target bpf -O2 -g -Wall -Wextra -Wno-unused-parameter -Werror \
                -D__TARGET_ARCH_$(ARCH) -Iinclude -Ibpf $(if $(LIBBPF_INC),-I$(LIBBPF_INC))
CFLAGS       := -std=c11 -O2 -g -Wall -Wextra -Werror -Iinclude
CXXFLAGS     := -std=c++20 -O2 -g -Wall -Wextra -Werror -Iinclude

BPF_SRCS     := bpf/nodus_pulse_kern.bpf.c bpf/nodus_gpu_guard.bpf.c bpf/nodus_scx.bpf.c
BPF_OBJS     := $(patsubst bpf/%.bpf.c,$(BPF_OUT)/%.bpf.o,$(BPF_SRCS))

OSD_CFLAGS   := $(CFLAGS) $(if $(LIBBPF_INC),-I$(LIBBPF_INC))
OSD_LDFLAGS  := $(if $(LIBBPF_LIB),-L$(LIBBPF_LIB))
ifeq ($(HAVE_LIBBPF),1)
  OSD_CFLAGS  += -DHAVE_LIBBPF=1
  OSD_LDFLAGS += -lbpf -lelf -lz
endif

.PHONY: all bpf bridge osd test test-asan test-tsan verify-bpf clean

all: bpf bridge osd

$(BPF_OUT):
	mkdir -p $(BPF_OUT)

$(BUILD_DIR):
	mkdir -p $(BUILD_DIR)

bpf: $(BPF_OBJS)

$(BPF_OUT)/%.bpf.o: bpf/%.bpf.c include/nodus_os_uapi.h bpf/nodus_bpf_compat.h bpf/nodus_os_logic.h | $(BPF_OUT)
	@test -n "$(CLANG)" || (echo "ERROR: clang not found for BPF compilation" >&2; exit 1)
	$(CLANG) $(BPF_CFLAGS) -c $< -o $@

bridge: $(BUILD_DIR)/libnodus_os_bridge.a $(BUILD_DIR)/libnodus_os_bridge.so

$(BUILD_DIR)/nodus_os_bridge.o: src/nodus_os_bridge.c include/nodus_os_bridge.h include/nodus_os_uapi.h bpf/nodus_os_logic.h | $(BUILD_DIR)
	$(CC) $(CFLAGS) -fPIC -c $< -o $@

$(BUILD_DIR)/libnodus_os_bridge.a: $(BUILD_DIR)/nodus_os_bridge.o
	$(AR) rcs $@ $<

$(BUILD_DIR)/libnodus_os_bridge.so: $(BUILD_DIR)/nodus_os_bridge.o
	$(CC) -shared -o $@ $< -lrt -lpthread

osd: $(BUILD_DIR)/nodus-osd

$(BUILD_DIR)/nodus-osd: src/nodus_osd.c $(BUILD_DIR)/libnodus_os_bridge.a | $(BUILD_DIR)
	$(CC) $(OSD_CFLAGS) $< $(BUILD_DIR)/libnodus_os_bridge.a -o $@ $(OSD_LDFLAGS) -lrt -lpthread

verify-bpf: bpf
	python3 tests/verify_bpf_elf.py $(BPF_OUT)

test: all verify-bpf
	$(CC) -std=c11 -pedantic -Werror -Wall -Wextra -Iinclude tests/test_uapi_abi.c -o $(BUILD_DIR)/test_uapi_abi_c11
	$(CXX) -std=c++20 -pedantic -Werror -Wall -Wextra -Iinclude -x c++ tests/test_uapi_abi.c -o $(BUILD_DIR)/test_uapi_abi_cpp20
	$(CC) $(CFLAGS) tests/test_pulse_bridge.c $(BUILD_DIR)/libnodus_os_bridge.a -o $(BUILD_DIR)/test_pulse_bridge -lrt -lpthread
	$(CC) $(CFLAGS) tests/test_quota_and_scx_logic.c -o $(BUILD_DIR)/test_quota_and_scx_logic
	./$(BUILD_DIR)/test_uapi_abi_c11
	./$(BUILD_DIR)/test_uapi_abi_cpp20
	./$(BUILD_DIR)/test_pulse_bridge
	./$(BUILD_DIR)/test_quota_and_scx_logic
	./$(BUILD_DIR)/nodus-osd probe --bpf-dir $(BPF_OUT)

test-asan: $(BUILD_DIR)
	$(CC) $(CFLAGS) -fsanitize=address,undefined -fno-omit-frame-pointer \
		src/nodus_os_bridge.c tests/test_pulse_bridge.c -o $(BUILD_DIR)/test_pulse_bridge_asan -lrt -lpthread
	$(CC) $(CFLAGS) -fsanitize=address,undefined -fno-omit-frame-pointer \
		tests/test_quota_and_scx_logic.c -o $(BUILD_DIR)/test_quota_and_scx_logic_asan
	ASAN_OPTIONS=handle_segv=0:detect_leaks=1 ./$(BUILD_DIR)/test_pulse_bridge_asan
	./$(BUILD_DIR)/test_quota_and_scx_logic_asan

test-tsan: $(BUILD_DIR)
	$(CC) $(CFLAGS) -fsanitize=thread -fno-omit-frame-pointer \
		src/nodus_os_bridge.c tests/test_pulse_bridge.c -o $(BUILD_DIR)/test_pulse_bridge_tsan -lrt -lpthread
	TSAN_OPTIONS=handle_segv=0 ./$(BUILD_DIR)/test_pulse_bridge_tsan

clean:
	rm -rf $(BUILD_DIR)
