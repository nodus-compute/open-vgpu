# Kubernetes memory units

By default the webhook picks a GPU for a `gpumem` request itself, at admission. The pod has no node yet, so on a cluster with more than one GPU node the choice can be for the wrong machine ([#78](https://github.com/nodus-compute/open-vgpu/issues/78)). Memory units leave the choice to Kubernetes.

```bash
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu -n kube-system \
  --set memoryUnitMB=256 --set webhook.enabled=true --set webhook.caBundle=...
```

1. Each node advertises its GPU memory as `open-vgpu.ai/gpumem-units`. A 24 GiB GPU with 1 GiB of headroom is 92 units of 256 MiB.
2. The webhook rewrites `gpumem` (native or HAMi names, limits or annotations) to a unit count, rounded up: `3000` becomes 12 units, a 3072 MiB cap. It keeps no state.
3. The kube-scheduler picks a node with enough free units. The kubelet picks units on one GPU, packing the fullest GPU that fits, and `Allocate` returns that GPU with the cap.
4. When the pod ends, its units are free again. This survives plugin restarts, because the kubelet keeps the record.

Without the webhook, pods can ask for `open-vgpu.ai/gpumem-units` directly.

## Differences from slices

- The setting applies to the whole DaemonSet. `open-vgpu.ai/gpu` is not advertised, so move pods that use it to `gpumem` first. Drain GPU pods before switching.
- Several containers in one pod can each have their own `gpumem` limit.
- The shim is mounted by the kubelet, not through a `hostPath` volume in the pod.
- Refused with a message: `gpumem-percentage`, requests with no size, more than one GPU per container, GPU type and UUID annotations.
- `gpucores` is accepted with a warning and is not reserved. `spread` is ignored with a warning.
- No CDI spec is written, and `/ui` does not list these pods.

## Fragmentation

The kube-scheduler counts units per node, not per GPU. If a node has 8 GiB free as 4 GiB on each of two GPUs, it can send an 8 GiB pod there. No GPU has room, so the kubelet fails the pod with `UnexpectedAdmissionError` and `no single GPU has 8192 MiB free`. It is never split over two GPUs and never runs with a wrong cap.

To keep a Deployment from repeating that many times a second, the plugin then offers the free units of one GPU only, the one with the most. The replacement pod stays `Pending` until a node has room, and smaller pods keep running. What to expect:

- The refusal itself takes 12 seconds, so that the kubelet can publish the lower number first (every 10 seconds by default). The kubelet starts no other pods on that node during those seconds. With a longer `nodeStatusUpdateFrequency`, more than one pod can fail.
- Free units on the other GPUs are hidden for 10 minutes after the last refusal. The offer moves to another GPU as the first one fills up. Afterwards everything is offered again, so a pod that still does not fit can cause one more failed pod.
- Hidden units show as `allocatable` below `capacity` on the node.
- A bare pod that failed has to be created again.

Nodes with one GPU are not affected.
