# Operator Workflows (`open-vgpu` v0.4.0)

`open-vgpu` runs 100% offline under **Apache-2.0** with zero external Python dependencies and zero Nodus account required. Operators can deploy it as a standalone CLI/daemon on Linux GPU hosts or as a Kubernetes DaemonSet via Helm.

---

## 1. Installation

### Option A: PyPI (`uv` or `pip`)

```sh
uv tool install open-vgpu
# or: pip install open-vgpu
open-vgpu quickstart
```

The PyPI wheel bundles `openvgpu.c` and `build.sh`, compiling `libopenvgpu.so` automatically into `~/.local/state/open-vgpu/shim/` on first `open-vgpu slice run`.

### Option B: System-Wide Host Installer (`/opt/open-vgpu`)

```sh
curl -fsSL https://raw.githubusercontent.com/nodus-compute/open-vgpu/main/install.sh | bash
open-vgpu quickstart
```

Installs the versioned release under `/opt/open-vgpu`, builds `/opt/open-vgpu/lib/libopenvgpu.so`, initializes durable state under `/var/lib/open-vgpu`, and links `/usr/local/bin/open-vgpu` (alias: `vgpu`).

### Option C: Kubernetes OCI Helm Chart

```sh
helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \
  --version 0.4.0 \
  --namespace kube-system \
  --set slicesPerGPU=8 \
  --set webhook.enabled=true
```

---

## 2. Fractional Software vGPU Slicing (`open-vgpu slice`)

For `run`, `slice run` and `slice exec-reserved`, keep the full shim path free of
ASCII whitespace, colons and literal loader tokens such as `$ORIGIN`, `$LIB` and
`$PLATFORM`. The Linux loader can split or expand `LD_PRELOAD` and start the job
without its memory cap. This also applies to `OPEN_VGPU_SHIM_PATH`.

When building the shim locally, choose a compatible state directory with
`open-vgpu --state-dir PATH run -g 0 -m 4g -- python3 train.py`. Drain active
jobs before switching directories so all jobs share one ledger.

Slice any NVIDIA GPU (`RTX 4090`, `L40S`, `A10`, `A100`, `H100`, `B200`) to an exact per-process or shared multi-worker VRAM cap:

```sh
# Run a command inside an isolated 12 GiB VRAM slice on GPU 0
open-vgpu slice run --gpu 0 --mem 12g -- python3 train.py

# Or reserve, inspect, and release named persistent slices
open-vgpu slice create --gpu 0 --mem 16g --name llm-worker
open-vgpu slice list --active
open-vgpu slice stop <SLICE_ID>
```

---

## 3. Standalone Host Authority, MIG, Local Training & Serving

When running the durable host allocation daemon (`SQLite` generation-fenced leases + local read-only web UI at `http://127.0.0.1:7441`):

```sh
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone serve
```

In another terminal:

```sh
# Inspect live daemon health and GPU inventory
open-vgpu --state-dir /var/lib/open-vgpu doctor
open-vgpu --state-dir /var/lib/open-vgpu inventory

# Hardware MIG partitioning (A100 / H100 / B200)
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  mig split --gpu 0 --profiles 3g.20gb,3g.20gb

# Local vLLM or SGLang serving on loopback
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  serve-model --gpu 0 --engine vllm --model-dir /srv/models/qwen3-8b --port 18000

# Local digest-pinned PyTorch training with 0700 checkpoint directory protection
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  train --gpu 0 --image pytorch/pytorch@sha256:<DIGEST> \
  --code /srv/code --script train.py --outputs /srv/checkpoints/run-1
```

For low-level lease lifecycle operations (`reserve`, `start`, `configure`, `drain`, `release`, `recover`), see [API reference](api.md), [serving profiles](serving-profiles.md), [local training](training.md), and [operations & readiness](operations.md).

---

## 4. Upgrading to `Nodus Fabric` (Model A Dual-Path)

- **Free Idle-Sharing Path:** Unlock CUDA 12.8 Dual Green Contexts (`32 ↔ 132 SMs`), CUDA VMM Ballooning (`>100%` combined peak VRAM), and 4-layer zero-lateral security for free while earning payouts on unused GPU windows:
  ```sh
  open-vgpu share on --token nodus_et_...
  open-vgpu share status
  ```
- **Offline Air-Gapped Enterprise Path (`Nodus Fabric Enterprise`):** Verify and activate an Ed25519-signed commercial license with zero external idle sharing ([LICENSING.md](../LICENSING.md)):
  ```sh
  open-vgpu license verify --file /path/to/enterprise-license.key
  sudo open-vgpu license activate --file /path/to/enterprise-license.key --system
  open-vgpu license status
  ```
