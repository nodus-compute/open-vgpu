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

Slice any NVIDIA GPU (`RTX 4090`, `L40S`, `A10`, `A100`, `H100`, `B200`) to an exact per-process or shared multi-worker VRAM cap:

```sh
# Run a command inside an isolated 12 GiB VRAM slice on GPU 0
open-vgpu slice run --gpu 0 --mem 12g -- python3 train.py

# Or reserve, inspect, and release named persistent slices
open-vgpu slice create --gpu 0 --mem 16g --name llm-worker
open-vgpu slice list --active
open-vgpu slice stop <SLICE_ID>
```

Run the workload in the foreground. While the command owns a slice, `slice stop` returns
`slice_in_use` and keeps the memory reserved. Send SIGTERM to the `slice run` process to
forward it to the direct child. A terminal Ctrl+C already signals the foreground group.
On a keyboard interrupt the manager waits up to two additional seconds for the direct
child to finish cleanup. A second interrupt ends this grace period.

For a shell wrapper, use `exec python3 train.py` as its final command. A launcher that
spawns workers must forward termination signals and wait for its workers before exiting.
The manager cannot track a worker that outlives its launcher and closes inherited
descriptors, even in the same process group. Python subprocesses normally close them.

The manager releases capacity after the command exits if no inherited run lock remains.
Automatic cleanup retries a busy lock for up to a second of backoff. A surviving lock
holder protects the reservation even if the manager is killed. If the manager exits
first, stop the slice explicitly after the last holder finishes.

Check `slice list --active` and use `slice stop <SLICE_ID>` to reclaim the reservation.
Keep the run-lock file in place so the manager can verify that the lock has been released.

Before upgrading, finish existing workloads and upgrade all managers that share the state
directory together. Runs started by older versions appear as manual reservations and lack
the inherited run lock.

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
