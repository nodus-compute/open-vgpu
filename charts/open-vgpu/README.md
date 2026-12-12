# open-vgpu Helm chart

Zero-code drop-in GPU virtualization for unmodified PyTorch, vLLM, and SGLang.

## Install

```sh
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.1.0 \
  --set runtimeClassName=nvidia
# or, from a local checkout:
helm install open-vgpu ./charts/open-vgpu --set runtimeClassName=nvidia
```

> **Note (`runtimeClassName`):** On clusters using the NVIDIA Container Toolkit /
> GPU Operator where `nvidia` is not the default containerd runtime, passing
> `--set runtimeClassName=nvidia` is required so the distroless DaemonSet pods
> receive `nvidia-smi` and the host NVIDIA driver libraries.

This installs:

- **Classic Kubernetes Device Plugin** (`open-vgpu.ai/gpu`): a DaemonSet
  advertising sliced virtual GPUs. Request one in a Pod:

  ```yaml
  resources:
    limits:
      open-vgpu.ai/gpu: "1"
  ```

  Each slice injects `libnodus_interpose.so` (the zero-code `LD_PRELOAD`
  adoption layer) by default, giving unmodified PyTorch/vLLM/SGLang
  workloads `NodusLoom` same-VA VMM overcommit and `NodusPulse`/`NodusYield`
  colocation on top of a hard per-slice VRAM cap.

- **Dynamic Resource Allocation (DRA) driver** (`gpu.nodus.io`), disabled by
  default. Enable with `--set draDriver.enabled=true` on a cluster with the
  `DynamicResourceAllocation` feature gate and `resource.k8s.io` API group
  enabled (GA in Kubernetes 1.34+). Reference the generated example claim
  template:

  ```yaml
  spec:
    resourceClaims:
      - name: gpu
        resourceClaimTemplateName: open-vgpu-gpu-slice
    containers:
      - name: vllm
        resources:
          claims:
            - name: gpu
  ```

## Extension Plugins & NodusPulse SHM Alignment

- **Extension plugins (`interpose.pluginsHostDir`)**: defaults to
  `/var/lib/open-vgpu/plugins`. When that directory exists on the node, both
  the classic Device Plugin and the DRA driver bind-mount it **read-only** at
  `/var/lib/open-vgpu/plugins` inside workload pods. Staging files in this
  directory makes them readable inside pods; it does **not** automatically load
  unverified plugins:
  - **Programmatic host verification (recommended):** applications or embedders
    linking `libopen_vgpu.so` install a cryptographic two-phase hook via
    `nodus_ext_set_preverifier()` before calling `nodus_ext_load()`. On Linux,
    `nodus_ext_load()` snapshots the DSO into an `F_ADD_SEALS`-sealed `memfd`,
    verifies the sealed SHA-256 before `dlopen()` (Phase 1, `manifest == NULL`),
    and cross-checks the live manifest against the same SHA-256 before `init()`
    (Phase 2, `manifest != NULL`).
  - **Interposer activation (`NODUS_EXT_PLUGINS`):** `libnodus_interpose.so`
    reads colon-separated plugin paths from `NODUS_EXT_PLUGINS` and fails closed
    by default—refusing to auto-load plugins unless a verifier/preverifier is
    installed or the operator explicitly sets `NODUS_EXT_ALLOW_UNVERIFIED=1`
    for local development.
- **NodusPulse SHM (`NODUS_PULSE_SHM`)**: by default, co-located pods share
  file-backed SHM under `interpose.pulseDir` (`/run/nodus-pulse`). On Linux,
  POSIX `shm_open("/nodus_pulse_dra")` resolves to `/dev/shm/nodus_pulse_dra`;
  when `--set interpose.pulseShmPath=/dev/shm/nodus_pulse_dra` is set, both
  DaemonSets mount host `/dev/shm`, pre-create and initialize the 128-byte
  `0666` `NodusPulse` SHM file on startup, and bind-mount only that single
  file `rw` into workload pods.

## Values

See [`values.yaml`](values.yaml) for the full set of configurable values,
including `interpose.enabled`/`interpose.workloadClass`/`interpose.pluginsHostDir`/`interpose.pulseShmPath`,
`devicePlugin.slicesPerGPU`/`reserveMB`, and `draDriver.*`.

## Uninstall

```sh
helm uninstall open-vgpu
```
