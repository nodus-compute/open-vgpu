# SGLang LLM + embedding model on one GPU

Runs two SGLang servers side by side on one NVIDIA GPU. `libopenvgpu.so` caps the VRAM of each, so
neither can take memory the other needs.

| Server | Model | Docker cap | Kubernetes slices |
| --- | --- | --- | --- |
| LLM | `Qwen/Qwen2.5-1.5B-Instruct` | 8192 MiB | 2 of 4 |
| Embeddings | `Qwen/Qwen3-Embedding-0.6B` | 4096 MiB | 1 of 4 |

The image digest and both model revisions are pinned. The caps limit memory only: the two servers
share the GPU's compute, and this is not isolation between untrusted tenants (see
[SECURITY_ARCHITECTURE.md](../../../SECURITY_ARCHITECTURE.md)).

## Docker (CDI)

You need a Linux/amd64 host with about 14 GiB of free VRAM and 65 GB of free disk (the SGLang image
alone takes about 55 GB), the NVIDIA driver and Container Toolkit,
Docker 28.3 or newer ([CDI is on by default](https://docs.docker.com/reference/cli/dockerd/#configure-cdi-devices)),
and open-vgpu installed so that `/opt/open-vgpu/lib/libopenvgpu.so` exists.

Set up the CDI devices once:

```sh
sudo nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml
sudo cp open-vgpu-slices.cdi.json /etc/cdi/
```

Then start, check and stop both servers:

```sh
./run.sh up       # the first start downloads the image and 4.3 GB of models
./run.sh verify
./run.sh down     # keeps the open-vgpu-sglang-models volume
```

`verify` checks that each container sees its cap as the total GPU memory, that an allocation above
the cap is refused, and that both servers answer requests sent at the same time.

Each container gets two CDI devices. `nvidia.com/gpu=0` provides the GPU and driver libraries, and
`open-vgpu.ai/slice=...` adds the shim and the cap. Set `GPU=1` to use another GPU, and `LLM_PORT` or
`EMBED_PORT` to change the ports (30000 and 30001).

## Kubernetes

You need the [open-vgpu chart](../../../charts/open-vgpu) installed, and a GPU node whose container
runtime injects the NVIDIA driver. If NVIDIA is not the node's default runtime, add
`runtimeClassName: nvidia` to both pod specs.

If the `open-vgpu-device-plugin` pod restarts with `nvidia-smi discovery failed`, let the NVIDIA runtime
add `nvidia-smi` to it:

```sh
kubectl -n kube-system set env daemonset/open-vgpu-device-plugin -c open-vgpu-k8s-plugin \
  NVIDIA_VISIBLE_DEVICES=all NVIDIA_DRIVER_CAPABILITIES=utility
```

```sh
kubectl apply -f kubernetes.yaml
kubectl rollout status deployment/sglang-llm --timeout=20m
kubectl rollout status deployment/sglang-embeddings --timeout=20m

kubectl port-forward service/sglang-llm 30000:8000 &
kubectl port-forward service/sglang-embeddings 30001:8000 &
```

With the chart defaults, a slice is (GPU memory - 1024 MiB) / 4. On a 24 GB GPU that is about
5.7 GiB, so the LLM gets about 11.5 GiB.

Pod affinity puts both pods on one node, but nothing makes them use the same GPU there. Use a node
with one GPU to be sure they share it.

## Send requests

```sh
curl http://127.0.0.1:30000/v1/chat/completions -H 'Content-Type: application/json' \
  -d '{"model":"llm","messages":[{"role":"user","content":"What is a GPU?"}]}'

curl http://127.0.0.1:30001/v1/embeddings -H 'Content-Type: application/json' \
  -d '{"model":"embeddings","input":"GPUs run many operations in parallel."}'
```

## Use other models or sizes

- Change `VGPU_MEM_LIMIT_MB` in `open-vgpu-slices.cdi.json` and copy it to `/etc/cdi/` again. Keep the
  sum of the caps at least 2 GiB below the GPU's memory: each process also uses driver memory that
  the cap does not count.
- `--mem-fraction-static` applies to the slice, not to the whole GPU. Lower it if a server runs out
  of memory while serving.
- A process started with `docker exec` does not get the variables CDI added, so the cap does not apply
  to it. Do not run GPU work that way.
- Keep `VGPU_SHARED` set. Without it the cap applies to each process instead of the whole container.
