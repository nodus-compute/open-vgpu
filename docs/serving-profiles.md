# vLLM and SGLang Serving Profiles

Use `open-vgpu serve-model` or `examples/serving_profile.py` to generate deterministic, digest-pinned Docker workload descriptors for **vLLM** and **SGLang** bound strictly to host loopback (`127.0.0.1`).

---

## 1. One-Command Local Serving

```sh
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  serve-model \
  --gpu 0 \
  --engine vllm \
  --model-dir /srv/models/qwen \
  --port 18000 \
  --memory-fraction 0.45
```

---

## 2. Generating Explicit JSON Workload Descriptors

Preload the pinned engine image and a local model snapshot directory containing `config.json`, then render the workload JSON:

```sh
# vLLM deterministic profile
python3 examples/serving_profile.py \
  --engine vllm \
  --model-directory /srv/models/qwen \
  --numerical-profile deterministic-v1 \
  --host-port 18000 > vllm.json

# SGLang deterministic profile
python3 examples/serving_profile.py \
  --engine sglang \
  --model-directory /srv/models/qwen \
  --numerical-profile deterministic-v1 \
  --host-port 18000 > sglang.json
```

Reserve a GPU or MIG partition and start the descriptor under generation fencing:

```sh
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  reserve --resource GPU-EXACT-UUID --mode exclusive_gpu \
  --ttl-seconds 3600 --request-key serving-job-1

sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  start LEASE_ID --generation GENERATION --workload vllm.json
```

Verify engine health over loopback:

```sh
curl --fail --show-error --max-time 10 http://127.0.0.1:18000/health
```

See [Kubernetes serving integration](../kubernetes/README.md) for rendering hardened Kubernetes `Pod` and `NetworkPolicy` manifests via `python3 -m open_vgpu.kubernetes render`.
