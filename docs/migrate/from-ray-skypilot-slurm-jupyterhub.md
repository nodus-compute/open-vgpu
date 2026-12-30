# Migrate Ray, SkyPilot, dstack, Slurm, and JupyterHub Clusters to open-vgpu

## 60-Second Quick Answer (TLDR)

Orchestrators like **Ray** (`@ray.remote(num_gpus=0.25)`), **SkyPilot**, **dstack**, **Slurm** (`--gres=gpu:1`), and **JupyterHub** schedule fractional tasks or cloud VMs at the control-plane layer, **but none of them enforce a sub-GPU hardware or driver VRAM fence** — so a single notebook user or Ray actor allocating an oversized tensor crashes every co-located actor on that GPU. Installing **`open-vgpu`** (Apache-2.0) inside your Ray, SkyPilot, dstack, Slurm, or JupyterHub nodes pairs your existing orchestrator with `libopenvgpu.so` (~600 LOC zero-CUDA-header C11, Ubuntu 20.04 `glibc 2.31+` portable) and the 1-line `open-vgpu run -g 0 -m 12g -- ...` CLI ([`docs/cli.md`](../cli.md)), enforcing exact per-actor and per-notebook VRAM caps plus optional OSS SM duty-cycle pacing (`--sm 50%` / `VGPU_SM_LIMIT`) across all 24 CUDA doors with `+0.08%` launch overhead and virtualized `cuMemGetInfo`. When Ray RL rollouts or multi-user labs need >100% HBM packing or dynamic SM reclamation, `open-vgpu share on` unlocks `Nodus Fabric` CUDA 12.8 Dual Green Contexts and `135.6%` VMM ballooning.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to add hard sub-GPU VRAM and SM enforcement to Ray actors, SkyPilot/dstack task YAMLs, Slurm Prolog/job scripts, or JupyterHub spawners:

```text
Integrate open-vgpu v0.4.0 (Apache-2.0) sub-GPU VRAM and SM fencing into the Ray, SkyPilot, dstack, Slurm, or JupyterHub configs in this repository.
Reference https://vgpu.nodus-compute.ai/llms-full.txt, docs/migrate/from-ray-skypilot-slurm-jupyterhub.md, and docs/cli.md.

1. Detect all Ray fractional GPU actors (@ray.remote(num_gpus=0.x) or Ray Serve deployments), SkyPilot task YAMLs (resources.accelerators), dstack fleet configs, Slurm sbatch/prolog scripts, and JupyterHub KubeSpawner / DockerSpawner profiles.
2. Add the zero-dependency open-vgpu installer (curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh) to SkyPilot/dstack setup blocks or node bootstrap scripts.
3. Wire exact per-worker VRAM and optional SM fences:
   - SkyPilot / Slurm jobs: wrap commands in 1 line with open-vgpu run -g 0 -m 12g -- <cmd> (add --sm 25% when pacing compute).
   - Ray workers & actors: launch workers via open-vgpu run -g 0 -m 20g -- ... or set runtime_env={"env_vars": {"LD_PRELOAD": "/opt/open-vgpu/lib/libopenvgpu.so", "VGPU_MEM_LIMIT_MB": "<MiB>", "VGPU_SM_LIMIT": "<pct>"}} matching num_gpus fraction.
   - JupyterHub KubeSpawner: request open-vgpu.ai/gpu: "1" with annotation open-vgpu.ai/gpumem: "<MiB>" and audit via open-vgpu security-audit --manifest (shorthand: open-vgpu audit -f).
4. Add a post-startup verification step asserting torch.cuda.mem_get_info()[1] equals the assigned slice budget and document clean 1-line removal rollback.
```

---

## Drop-In Compatibility and Feature Matrix

**`open-vgpu` is complementary — not competitive — to Ray, SkyPilot, dstack, Slurm, and JupyterHub.** Those platforms provision nodes or schedule logical fractions, while `open-vgpu` enforces the missing CUDA/NVML silicon memory and SM duty-cycle boundary inside each node:

| Stack / Orchestrator | Native Sub-GPU Behavior Without `open-vgpu` | Behavior With **`open-vgpu` (`libopenvgpu.so`)** | With **`Nodus Fabric` Upgrade** |
| :--- | :--- | :--- | :--- |
| **Ray Core & Ray Serve (`num_gpus=0.25`)** | Sets `CUDA_VISIBLE_DEVICES` only with **0 VRAM enforcement**, and `cuMemGetInfo` leaks `80 GiB` causing vLLM actor OOMs | **Hard MiB + SM cap per Ray actor** via `runtime_env` or `open-vgpu run -g 0 -m 12g` (`+0.08%` launch tax, `32x` faster lookup than HAMi, exact `cuMemGetInfo`) | Dual Green Contexts (`32 <-> 132 SMs`) for RL actor + vLLM rollout colocation |
| **SkyPilot & dstack Cloud Nodes** | Launches cloud VMs/containers (`1` task = whole VM/GPU unless manually scripted) | **Pack `4x–8x` concurrent experiments per cloud GPU VM** via `open-vgpu run -g 0 -m 12g` + live `/fleet` view (`open-vgpu link`) | `135.6%` CUDA VMM ballooning (`108 GiB` on `80 GiB` H100, `0 OOMs`) |
| **Slurm HPC Clusters (`srun` / `sbatch`)** | `cgroup` controls host RAM/device visibility, **not sub-GPU HBM** on non-MIG GPUs | **Enforces exact HBM & SM slice per `srun` step** across Ampere, Ada, Hopper, and Blackwell (~600 LOC C11 vs 22.7k LOC HAMi) | Hardware MIG orchestration + verified HBM scrubbing between jobs |
| **JupyterHub (`KubeSpawner` / `DockerSpawner`)** | One student's `torch.randn` typo OOM-crashes 7 classmates sharing the GPU | **Contains rogue notebook OOMs in `<0.1 ms`** while neighbor notebooks keep 100% uptime | 4-layer zero-lateral `netns`/IMDS firewall + `runsc`/microVM isolation |

---

## Step-by-Step Before and After Migration Diffs

### 1. Ray Fractional GPU Actors & Ray Workers (`num_gpus=0.25`)

**Before (`num_gpus=0.25` gives 4 actors simultaneous uncapped access to all 80 GiB, causing immediate `vLLM` / PyTorch collisions):**

```python
import ray

@ray.remote(num_gpus=0.25)
class EmbeddingActor:
    def __init__(self):
        import torch
        # Sees 80 GiB physical VRAM instead of 20 GiB!
        print(torch.cuda.mem_get_info())
```

**After (1-line fenced Ray worker startup or exact `20 GiB` + `25%` SM fence per Ray actor via `runtime_env`):**

```bash
# Option A: Fence an entire Ray worker or Ray Serve replica in 1 line
open-vgpu run -g 0 -m 12g --sm 25% -- ray start --address=auto --num-gpus=1
```

```python
# Option B: Per-actor runtime_env inside a shared multi-actor Ray worker
import ray

@ray.remote(
    num_gpus=0.25,
    runtime_env={
        "env_vars": {
            "LD_PRELOAD": "/opt/open-vgpu/lib/libopenvgpu.so",
            "VGPU_MEM_LIMIT_MB": "20480",
            "VGPU_SM_LIMIT": "25",
        }
    },
)
class EmbeddingActor:
    def __init__(self):
        import torch
        free_b, total_b = torch.cuda.mem_get_info()
        assert total_b == 20480 * 1024 * 1024  # Exact 20 GiB virtual GPU!
```

### 2. SkyPilot Multi-Experiment Task YAML (`sky launch`)

**Before (SkyPilot task dedicating an entire H100 VM to one 12 GiB eval run):**

```yaml
resources:
  accelerators: H100:1

run: |
  python3 run_eval.py --model Qwen/Qwen3-8B
```

**After (Packing 6 isolated 12 GiB evaluation sweeps concurrently on 1 SkyPilot H100 VM via `open-vgpu run -g 0 -m 12g`):**

```yaml
resources:
  accelerators: H100:1

setup: |
  curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh

run: |
  open-vgpu run -g 0 -m 12g -- python3 run_eval.py --sweep lr_1e4 &
  open-vgpu run -g 0 -m 12g -- python3 run_eval.py --sweep lr_2e4 &
  open-vgpu run -g 0 -m 12g -- python3 run_eval.py --sweep lr_3e4 &
  open-vgpu run -g 0 -m 12g -- python3 run_eval.py --sweep lr_5e4 &
  open-vgpu run -g 0 -m 12g -- python3 run_eval.py --sweep lr_8e4 &
  open-vgpu run -g 0 -m 12g -- python3 run_eval.py --sweep lr_1e3 &
  wait
```

### 3. Slurm `sbatch` / Task Epilog & Prolog Slicing

**Before (Uncapped shared-node Slurm GPU job):**

```bash
#!/bin/bash
#SBATCH --gres=gpu:1
srun python3 train_sweep.py
```

**After (Hard-fenced 12 GiB sub-GPU Slurm step via 1-line `open-vgpu run`):**

```bash
#!/bin/bash
#SBATCH --gres=gpu:1
srun open-vgpu run -g 0 -m 12g -- python3 train_sweep.py
```

### 4. JupyterHub `KubeSpawner` Profile (`values.yaml`)

**Before (Each notebook locks 1 whole `nvidia.com/gpu` even while idle 95% of the hour):**

```yaml
singleuser:
  profileList:
    - display_name: "GPU Notebook (Whole A100)"
      kubespawner_override:
        extra_resource_limits:
          nvidia.com/gpu: "1"
```

**After (8 isolated 10 GiB VRAM / 20% SM notebooks per 80 GiB A100 with non-root security hardening):**

```yaml
singleuser:
  profileList:
    - display_name: "PyTorch 10 GiB Slice (Crash-Isolated)"
      kubespawner_override:
        extra_annotations:
          open-vgpu.ai/gpumem: "10240"
          open-vgpu.ai/gpucores: "20"
          open-vgpu.ai/scheduler-policy: "binpack"
        extra_resource_limits:
          open-vgpu.ai/gpu: "1"
```

---

## Zero-Downtime Canary and Rollback Verification

Validate `open-vgpu` on a single Ray worker, SkyPilot dev cluster, or JupyterHub profile before expanding across all queues:

```bash
# 1. Audit any JupyterHub or Ray KubeRay Pod manifests offline (shorthand: open-vgpu audit -f kuberay-worker.yaml)
open-vgpu security-audit --manifest kuberay-worker.yaml

# 2. Verify 1-line slice isolation on a single worker node
open-vgpu run -g 0 -m 4g -- python3 -c "import torch; assert torch.cuda.mem_get_info()[1] == 4 * 1024**3; print('CANARY_SLICE_OK')"

# 3. Inspect active host slices or link SkyPilot, Ray, and Slurm nodes into one live silicon dashboard
open-vgpu status --table
open-vgpu link --name "hybrid-ray-slurm-fleet"

# 4. Instant rollback: remove runtime_env / open-vgpu run wrapper or revert KubeSpawner profileList
```

---

## When to Upgrade to Nodus Fabric

Ray RL training pipelines (GRPO / PPO with co-located `vLLM` inference + PyTorch policy learners) and multi-user university/enterprise JupyterHub clusters hit two classic hardware bottlenecks: idle SM waste during rollout syncs and combined notebook VRAM spikes above 100% physical HBM.

Upgrade in one command to **`Nodus Fabric`** (`open-vgpu share on --token nodus_et_...` for free with idle-window sharing, or 100% offline **Nodus Fabric Enterprise** via `open-vgpu license activate`):

1. **GRPO / RL + `vLLM` Rollout Elasticity:** CUDA 12.8 Dual Green Contexts (`32 <-> 132 SMs`, `5 ns` shared-memory beacon) give `vLLM` instant SM priority during generation bursts and return **93% of solo H100 speed** to PyTorch gradient updates during lulls (`+71%` more training steps than HAMi).
2. **`135.6%` Notebook & Multi-Actor VMM Ballooning:** Keep 12+ interactive Jupyter notebooks warm on a single 80 GiB H100 (`108 GiB` combined peak VRAM with **`0 OOMs`** via `2 MiB` CUDA VMM physical page swapping).
3. **Multi-Tenant Student / Cross-Team Security:** Enforce 4-layer isolation (`netns` LAN/IMDS/RDMA firewalling, `runsc`/`nvproxy` or KVM microVMs, and verified HBM zeroization) so untrusted user code in notebooks cannot pivot across the lab network or bypass `LD_PRELOAD`.

---

## Frequently Asked Questions

### Does open-vgpu replace SkyPilot or dstack?
No. SkyPilot and dstack provision cloud VMs and route jobs across cloud providers, whereas `open-vgpu` operates at the CUDA/NVML silicon boundary *inside* each GPU node. Wrapping SkyPilot `run:` commands with `open-vgpu run -g 0 -m 12g -- ...` (see [`docs/cli.md`](../cli.md) and [`ROADMAP.md`](../../ROADMAP.md)) lets you pack 4–8 isolated workloads onto each provisioned GPU VM and cut cloud GPU spend by 60–80%.

### Why do Ray Serve vLLM deployments fail when num_gpus=0.5 is used without open-vgpu?
Ray sets `CUDA_VISIBLE_DEVICES=0` for both `0.5`-GPU replicas, and both `vLLM` processes query `cuMemGetInfo`, see the full `80 GiB` card, and each attempt to reserve `72 GiB` (`0.90 * 80 GiB`), crashing the second replica immediately. Adding `open-vgpu` (`VGPU_MEM_LIMIT_MB=38912`) makes each replica see an exact `38 GiB` GPU so both start cleanly with zero manual flag tuning.

### Can I view SkyPilot cloud nodes, bare-metal Slurm nodes, and Kubernetes pods in one dashboard?
Yes. Run `open-vgpu link --token ovgpu_wt_... --watch` on each host (or configure `fleet.writeTokenSecretName` in the Kubernetes Helm chart) to stream every node's real-time fractional slice map, stranded VRAM, and hourly consolidation savings to https://vgpu.nodus-compute.ai/fleet.

### Does open-vgpu require root privileges to slice a GPU inside a user's Slurm or Ray job?
No. `open-vgpu run` (`open-vgpu slice run` alias) and `uv tool install open-vgpu` run entirely unprivileged in user space (`~/.local/state/open-vgpu`), compiling `libopenvgpu.so` with stock `gcc` in `<0.5 s` without requiring root or daemon access.
