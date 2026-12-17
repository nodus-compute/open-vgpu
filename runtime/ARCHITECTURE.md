# Nodus Loom & Wave — open-vgpu Apache-2.0 Open-Core Runtime

This directory is the consolidated, installable Apache-2.0 open-core runtime
for `nodus-compute/open-vgpu`, bringing in the verified **Nodus Loom & Wave**
primitives and `nodus_ext_v1` ABI boundary (originally proven out in
`pvarshh/nodus-research` PRs #71, #72, and #73) plus a new zero-code
drop-in adoption layer (`libnodus_interpose.so`) and Kubernetes DRA wiring.

## 1. Primitives (`include/`, `src/`, `hal/`)

| Primitive | Description | Header |
| --- | --- | --- |
| **NodusBind** | 26-entry chip-agnostic HAL ABI v1 + reference CPU HAL (`hal/hal_cpu.cc`) and zero-vendor-header reference backends for ROCm, Neuron, PJRT, and Gaudi (`hal/hal_{rocm,neuron,pjrt,gaudi}.cc`) | `include/nodus_bind.h` |
| **NodusLoom** | Local same-VA single-node VMM spill/restore overcommit (pre-pinned host arena, chunked async DMA, parallel CRC32C bit-exactness verification) | `include/nodus_open_vgpu.h` |
| **NodusPulse** | `<10 ns` lock-free POSIX SHM SLO & serving-phase bus (seqlock, cache-line aligned) | `include/nodus_open_vgpu.h` |
| **NodusYield** | 2-class (`SERVING` vs. `BEST_EFFORT`) zero-knob dynamic compute yielding / wave scheduler | `include/nodus_open_vgpu.h` |
| **K8s DRA surface** | Node-local resource claim admission, CDI ID binding, and a fail-closed per-device quota ledger | `include/nodus_dra.h` |
| **`nodus_ext_v1`** | Stable C11 plugin host/loader for dynamically loaded (`.so`) extensions, with ABI magic/version/struct-size fail-closed validation and an operator-installable signature verifier hook | `include/nodus_ext_v1.h` |

## 2. Zero-code drop-in adoption layer (`interpose/`, `hal/hal_cuda_zh.c`)

`libnodus_interpose.so` is an `LD_PRELOAD` library that transparently
instruments unmodified PyTorch, vLLM, and SGLang processes:

- **Memory**: intercepts `cuMemAlloc*`/`cuMemFree*` (CUDA Driver API) and
  `cudaMalloc*`/`cudaFree*` (CUDA Runtime API) through three doors (direct
  symbol-table interposition, a `dlsym()` tail-jump for ctypes/cffi binders
  such as `pynvml`, and `cuGetProcAddress`/`_v2`), enforcing a hard per-device
  VRAM cap and virtualizing `cuMemGetInfo`/`cudaMemGetInfo`/`nvmlDeviceGetMemoryInfo`.
- **Overcommit**: allocations above `NODUS_LOOM_MIN_ALLOC_MB` are serviced
  through NodusLoom's own `alloc_slab`/`spill_slab`/`restore_slab` API,
  backed by `hal/hal_cuda_zh.c` — a **zero-CUDA-header** NodusBind HAL plugin
  that resolves the few driver entry points it needs (VA reserve, VMM
  create/map/unmap, async DMA, zero-scrub) via `dlsym()` against the host
  process's own already-loaded `libcuda.so.1`, exactly like this
  repository's existing `shim/vgpu_test.c` and
  `backends/cuda_prio_interposer.c`. Under memory pressure the interposer
  spills the coldest VMM-serviced slab to NodusLoom's pinned host arena at
  its *exact* device VA, and restores it automatically once the colocated
  `NodusPulse` bus reports an idle serving window (or on explicit request via
  `nodus_interpose_ensure_resident`/`nodus_interpose_spill_coldest`).
- **Colocation**: `cuLaunchKernel`/`cudaLaunchKernel`/`cuGraphLaunch`/`cudaGraphLaunch`
  interception publishes prefill/decode phase telemetry onto a (optionally
  shared, cross-process) `NodusPulse` bus and runs `NodusYield` quantum
  pacing for the process's configured workload class.
- **Extensibility**: `NODUS_EXT_PLUGINS` loads signed `nodus_ext_v1` `.so`
  plugins (e.g. a commercial `NodusWarp`/`NodusForge` implementation) at
  runtime with zero compile-time coupling.
- **Safety**: `NODUS_INTERPOSE_ENABLE=0` is a full kill switch; `auto` mode
  falls back to `passthrough` (does nothing) or `mock` (drives the CPU HAL
  for CI) when no physical GPU/`libcuda.so.1` is present.

## 3. Kubernetes (`../integrations/`, `../charts/open-vgpu`)

- `integrations/k8s-device-plugin`: the classic Kubelet Device Plugin
  (`open-vgpu.ai/gpu`), extended to optionally inject `libnodus_interpose.so`
  (`--use-interpose`) instead of the memory-only `libopenvgpu.so` shim.
- `integrations/dra-driver`: a Dynamic Resource Allocation (DRA) kubelet
  plugin (`gpu.nodus.io`) built on `k8s.io/dynamic-resource-allocation/kubeletplugin`,
  reusing this runtime's `nodus_dra.h` C library via cgo for node-local claim
  admission, and writing a per-claim CDI spec that injects the same
  `libnodus_interpose.so` + env-var contract with zero image changes.
- `charts/open-vgpu`: a Helm chart installing both components (Device Plugin
  DaemonSet by default, DRA driver DaemonSet + `DeviceClass` + example
  `ResourceClaimTemplate` opt-in).

## 4. Open-core boundary enforcement

Everything in this directory compiles and passes its full conformance suite
with **zero** vendor accelerator SDK headers (`#include <cuda.h>`, `<nccl.h>`,
`<hip/...>`, etc.) and **zero** references to any closed-source commercial
plugin (`NodusWarp`, `NodusMend`, `NodusWeave`, `NodusSeal`, `NodusForge`,
`nodus-fabric`). This is enforced on every `make test` run
(`make verify-boundary`) and by the standalone
[`scripts/audit_boundary.sh`](../scripts/audit_boundary.sh), which additionally
performs an out-of-tree standalone rebuild and binary symbol (`nm`/`readelf`)
audit.

```sh
make -C runtime test            # build + full conformance (open-core + interposer)
make -C runtime test-sanitized  # ASan + UBSan, open-core primitives
../scripts/audit_boundary.sh    # 5-gate automated boundary audit
```
