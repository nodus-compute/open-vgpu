# `open-vgpu` CLI Command & Flag Directory

`open-vgpu` exposes **8 top-level commands** for splitting, auditing, observing, and scaling NVIDIA GPUs from a single developer workstation up to multi-node Kubernetes clusters. Both the zero-dependency Python CLI ([src/open_vgpu/cli.py](../src/open_vgpu/cli.py)) and the `<2 ms` pure-`std` Rust binary `open-vgpu-rs` ([rust/src/main.rs](../rust/src/main.rs)) drive the same zero-CUDA-header C11 interposition shim `libopenvgpu.so` ([shim/openvgpu.c](../shim/openvgpu.c)).

---

## 1. CLI Design Principles

- **8 Core Commands on One Screen:** Default `open-vgpu --help` stays compact and scannable across daily local workflows (`run`, `status`, `slice`, `mig`, `audit`, `ui`) and optional Nodus Fabric / Cloud upgrades (`share`, `cloud`).
- **Universal Short & Long Flags:**
  - `-g, --gpu <ID>` selects a GPU index (`0`), `GPU-...` / `MIG-...` UUID, or cloud accelerator class (`h100`).
  - `-m, --mem <SIZE>` sets the hard VRAM ceiling using human suffixes (`12g`, `8192m`, `4GiB`), percentages (`50%`), or raw MiB integers.
  - `--sm <PCT>` sets the optional open-source SM compute launch duty-cycle ceiling (`50%` or `1..100`).
  - `-f, --manifest <PATH>` targets a Kubernetes YAML or JSON manifest file for security and CVE auditing.
  - `-j, --json` emits deterministic machine-readable JSON for scripts and CI pipelines.
  - `--` cleanly separates `open-vgpu` flags from the target workload command and its own arguments.
- **Progressive Disclosure:** High-frequency human actions sit at the root level, while internal daemon RPCs, lease lifecycle hooks, and AEAD vault helpers live under `open-vgpu daemon --help`.
- **100% Legacy Alias Compatibility:** Every pre-existing subcommand (`slice run`, `quickstart`, `doctor`, `security-audit`, `link`, `login`, `connect`, `submit`, `jobs`, `license`, and root daemon verbs) remains supported so existing `systemd` units, Dockerfiles, and CI scripts continue to work unchanged.

```text
open-vgpu — Split and isolate NVIDIA GPUs in one command (Apache-2.0)

CORE COMMANDS
  run       Run any command inside a hard-fenced vGPU slice
  status    Show GPUs, active slices, MIG partitions, and runtime health
  slice     Manage persistent software vGPU slices and CDI specs
  mig       Split or reset hardware NVIDIA MIG partitions
  audit     Scan host shim, permissions, and K8s YAML for GPU CVEs
  ui        Open local GPU console or sync to a live fleet dashboard

CLOUD & ENTERPRISE
  share     Toggle Nodus Fabric elastic GPU sharing and multi-tenant isolation
  cloud     Burst jobs to Nodus Cloud, enroll hosts, or manage licenses
```

---

## 2. Quick Copy-Paste Recipes

```bash
# 1. Run a PyTorch script inside a hard 12 GiB VRAM slice on GPU 0
open-vgpu run -g 0 -m 12g -- python3 train.py --batch-size 32

# 2. Cap both VRAM (50%) and SM compute duty cycle (50%) so vLLM auto-sizes its KV cache cleanly
open-vgpu run -g 0 -m 50% --sm 50% -- vllm serve Qwen/Qwen2.5-7B-Instruct

# 3. Audit a Kubernetes YAML against GPU CVEs and emit an offline CFO + CISO HTML shock report
open-vgpu audit -f deploy/examples/workloads.yaml --html gpu-audit-report.html --strict

# 4. Generate an OCI CDI v0.6.0 spec splitting GPU 0 into 4 equal Docker / Podman devices
open-vgpu slice cdi -g 0 --slices 4

# 5. Split or reset hardware NVIDIA MIG partitions on A30 / A100 / H100 / H200 / B200
open-vgpu mig split -g 0 -p 3g.40gb,3g.40gb
open-vgpu mig reset -g 0

# 6. Open the local loopback GPU console (127.0.0.1:8484) or stream to a shareable fleet URL
open-vgpu ui --open
open-vgpu ui link --watch

# 7. Upgrade in one command to Nodus Fabric (Dual-Green-Context SMs + VMM Ballooning >100% VRAM)
open-vgpu share on --token nodus_et_...
```

---

## 3. Complete 8-Command Directory Reference

| Command & Sub-Actions | Purpose | Flags | Example |
| :--- | :--- | :--- | :--- |
| **`open-vgpu run`**<br>*(aliases: `exec`, `slice run`)* | Execute any command inside an exact software VRAM and optional SM compute slice with loader-hygiene scrubbing | `-g, --gpu <ID>` (default `0`)<br>`-m, --mem <SIZE>` (`12g`, `8192m`, `50%`)<br>`--sm <PCT>` (`50%` or `1..100`)<br>`--name <SLICE>`<br>`--gpu-total-mb <MB>`<br>`-- <CMD...>` | `open-vgpu run -g 0 -m 12g -- python3 train.py` |
| **`open-vgpu status`**<br>*(aliases: `quickstart`, `doctor`, `inventory`)* | Show detected GPUs, active slices, MIG state, entitlement tier, and optional live daemon health checks | `-j, --json`<br>`-w, --watch`<br>`--doctor`<br>`--port <PORT>` (default `7441`) | `open-vgpu status --doctor -j` |
| **`open-vgpu slice <action>`**<br>Actions: `list`, `create`, `stop`, `cdi`, `run` | Manage persistent named software vGPU slices and generate CDI v0.6.0 specs for Docker, Podman, and `containerd` | `list`: `--active`, `-j, --json`<br>`create`: `-g, --gpu <ID>`, `-m, --mem <SIZE>`, `--sm <PCT>`, `--name <NAME>`, `--gpu-total-mb <MB>`<br>`stop`: `<SLICE_ID>`<br>`cdi`: `-g, --gpu <ID>`, `--slices <1..16>`, `--total-mb <MB>`, `--out <PATH>`, `--shim <PATH>` | `open-vgpu slice cdi -g 0 --slices 4` |
| **`open-vgpu mig <action>`**<br>Actions: `list`, `split`, `reset` | Inspect, create, or tear down hardware NVIDIA MIG partitions on supported data-center GPUs | `-g, --gpu <ID\|UUID>` (default `0`)<br>`-p, --profiles <CSV>` (for `split`)<br>`-j, --json` (for `list`) | `open-vgpu mig split -g 0 -p 3g.40gb,3g.40gb` |
| **`open-vgpu audit`**<br>*(alias: `security-audit`)* | Verify `libopenvgpu.so` ownership, permissions, loader hygiene, and Kubernetes YAML manifests against GPU escape CVEs, and generate offline CFO FinOps waste + CISO CVE HTML/JSON shock reports ([threat-model.md](threat-model.md)) | `-f, --manifest <PATH>`<br>`--html <OUT.html>`<br>`--cloud <multicloud\|aws\|azure\|gcp\|onprem>`<br>`--pricing-term <1yr-committed\|on-demand>`<br>`--gpu-model <MODEL>`<br>`--gpus <N>`<br>`--avg-vram-pct <PCT>`<br>`--avg-sm-pct <PCT>`<br>`--fleet-json <PATH>`<br>`--strict` (fail on warnings)<br>`-j, --json`<br>`--shim-path <PATH>` | `open-vgpu audit -f deploy/examples/workloads.yaml --html audit.html --strict` |
| **`open-vgpu ui [action]`**<br>Actions: *(default local server)*, `link`, `status`, `unlink`<br>*(alias: `link`)* | Serve the standalone local GPU dashboard on `127.0.0.1:8484` or sync anonymized slice metrics to a live fleet view | Local UI: `--host <ADDR>`, `--port <PORT>`, `--open`, `--once`, `--dump-json`, `--node-id <ID>`, `--allow-remote`<br>`ui link`: `--watch`, `--interval <SEC>`, `--token <TOKEN>`, `--name <FLEET>`, `--hub-url <URL>` | `open-vgpu ui --open` |
| **`open-vgpu share <action>`**<br>Actions: `on`, `off`, `status` | Enable, pause, or inspect `Nodus Fabric` elastic GPU sharing, VMM ballooning, and 4-layer zero-lateral isolation ([LICENSING.md](../LICENSING.md)) | `on`: `--token <ENROLL_TOKEN>`, `--platform-url <URL>`<br>`status`: `-j, --json` | `open-vgpu share on --token nodus_et_...` |
| **`open-vgpu cloud <action>`**<br>Actions: `login`, `connect`, `submit`, `jobs`, `license`<br>*(root aliases preserved)* | Authenticate with Nodus Cloud, enroll BYOC hosts, burst overflow jobs, or verify offline Ed25519 Enterprise keys | `login`: `--api-key <KEY>`, `--api-url <URL>`, `--namespace <NS>`<br>`connect`: `--token <TOKEN>`, `--share-idle`<br>`submit`: `--name <NAME>`, `--image <IMG>`, `-g, --gpu <CLASS>`, `--count <N>`, `--interruptible`, `--dry-run`, `-- <CMD...>`<br>`license <status\|verify\|activate>`: `--file <PATH>`, `--token <KEY>`, `--gpu-count <N>`, `--system` | `open-vgpu cloud submit --name eval-1 -g h100 --image app:v1 -- python3 eval.py` |

---

## 4. Native Zero-Python CLI (`open-vgpu-rs`) Parity

For minimal distroless containers, Kubernetes `initContainers`, and sub-2-millisecond process startup without a Python runtime, `open-vgpu-rs` ([rust/src/main.rs](../rust/src/main.rs)) mirrors the core `run`, `cdi`, and Prometheus `metrics` workflows with zero external Rust crates:

| Workflow | Native Rust CLI (`open-vgpu-rs`) | Python CLI (`open-vgpu`) Equivalent | Notes |
| :--- | :--- | :--- | :--- |
| **Run inside a vGPU slice** | `open-vgpu-rs run -g 0 -m 12g --sm 50% -- python3 train.py`<br>*(alias: `open-vgpu-rs exec`)* | `open-vgpu run -g 0 -m 12g --sm 50% -- python3 train.py` | Scrubs dangerous loader variables (`LD_AUDIT`, `CUDA_INJECTION64_PATH`, stale `MPS` vars), validates `/opt/open-vgpu/lib/libopenvgpu.so`, and injects `LD_PRELOAD`. Accepts `12g`, `8192m`, `50%` (with `--total-mb`), or raw MiB integers. |
| **Generate CDI v0.6.0 JSON** | `open-vgpu-rs cdi -g 0 --total-mb 81920 --slices 4` | `open-vgpu slice cdi -g 0 --total-mb 81920 --slices 4` | Emits deterministic `cdiVersion: "0.6.0"` device definitions (`open-vgpu.ai/gpu`) to stdout or target CDI path. |
| **Serve Prometheus `/metrics`** | `open-vgpu-rs metrics --listen 127.0.0.1:9400 -g 0 --total-mb 81920 --slices 4` | Scraped by Prometheus / Grafana (`deploy/grafana/open-vgpu-dashboard.json`) | Exposes `/metrics` and `/healthz` over pure-`std` HTTP with per-slice memory limits and active ledger utilization. |
| **Print binary version** | `open-vgpu-rs version` *(or `--version`)* | `open-vgpu --version` | Zero runtime dependencies (`glibc` / static Linux binary). |

---

## 5. Environment Variable Precedence & HAMi Compatibility

`libopenvgpu.so` resolves VRAM and SM limits inside its library constructor using deterministic fallback rules. Existing workloads migrated from **Project-HAMi (`HAMi-core`)** run unmodified ([migrate/from-hami-core.md](migrate/from-hami-core.md)):

| Precedence | Environment Variable | Accepted Formats | Scope & Compatibility Behavior |
| :---: | :--- | :--- | :--- |
| **1 (VRAM — per GPU)** | `CUDA_DEVICE_MEMORY_LIMIT_<0..15>` | `12g`, `8192m`, `4GiB`, `1048576` (bytes) | Highest-priority **per-device ordinal override** for CUDA device `0..15`. Full drop-in HAMi multi-GPU compatibility. Invalid values fall back safely to the global limit. |
| **2 (VRAM — global)** | `VGPU_MEM_LIMIT_MB` | Positive integer MiB (`12288`) | Highest-priority **global** VRAM limit set by `open-vgpu run`, `open-vgpu-rs`, and generated CDI specs. |
| **3 (VRAM — global)** | `VGPU_MEM_LIMIT` | `12g`, `8192m`, `512MiB`, raw bytes | Human-readable global VRAM limit when `VGPU_MEM_LIMIT_MB` is unset or invalid. |
| **4 (VRAM — global)** | `CUDA_DEVICE_MEMORY_LIMIT` | `12g`, `8192m`, `4GiB`, raw bytes | Drop-in **HAMi-core** global VRAM cap applied to all visible GPUs without a per-ordinal `CUDA_DEVICE_MEMORY_LIMIT_<N>` override. |
| **1 (SM Compute)** | `VGPU_SM_LIMIT` | `1..100` or `50%` | Primary `open-vgpu` SM launch duty-cycle cap injected by `--sm`. |
| **2 (SM Compute)** | `VGPU_COMPUTE_PCT` | `1..100` or `50%` | Secondary `open-vgpu` compute percentage alias honored when `VGPU_SM_LIMIT` is unset. |
| **3 (SM Compute)** | `CUDA_DEVICE_SM_LIMIT` | `1..100` or `50%` | Drop-in **HAMi-core** (`nvidia.com/gpucores`) compute cap honored automatically when `VGPU_SM_LIMIT` and `VGPU_COMPUTE_PCT` are unset. |
| **Shared Quota** | `VGPU_SHARED` *(alias: `CUDA_DEVICE_MEMORY_SHARED_CACHE`)* | `1` / path / truthy token (optional `VGPU_SHARED_GROUP`) | Coordinates a single shared slice budget across multi-process worker trees (`torchrun`, Gunicorn, Ray workers) via `O_NOFOLLOW` `0600` `/dev/shm` `flock` accounting with automatic `SIGKILL -9` dead-PID reaping. |
| **Headroom & Debug** | `VGPU_RESERVE` / `VGPU_LOG` | `VGPU_RESERVE=512m` / `VGPU_LOG=0..2` | Reserves driver context headroom inside the slice or enables diagnostic stderr logging (`1` warnings, `2` verbose allocation trace). |

---

## 6. Daemon, Plumbing & Legacy Compatibility Reference

`open-vgpu` preserves 100% backward compatibility for daemon operators, container wrappers, and automated deployment scripts. Internal state-machine verbs are grouped under `open-vgpu daemon --help` while remaining callable directly at the root CLI:

| Legacy or Internal Command | Canonical Equivalent / Role | Status |
| :--- | :--- | :--- |
| `open-vgpu slice run --gpu 0 --mem 12g -- ...` | `open-vgpu run -g 0 -m 12g -- ...` | **Supported forever** (subcommand + canonical alias) |
| `open-vgpu quickstart` / `open-vgpu inventory` | `open-vgpu status` | **Supported forever** |
| `open-vgpu doctor --port 7441` | `open-vgpu status --doctor --port 7441` | **Supported forever** |
| `open-vgpu security-audit --manifest f.yaml` | `open-vgpu audit -f f.yaml` | **Supported forever** |
| `open-vgpu link [--watch\|--status\|--unlink]` | `open-vgpu ui link` / `open-vgpu ui status` / `open-vgpu ui unlink` | **Supported forever** |
| `open-vgpu login` / `connect` / `submit` / `jobs` / `license` | `open-vgpu cloud <login\|connect\|submit\|jobs\|license>` | **Supported forever** |
| `open-vgpu train` / `open-vgpu serve-model` | Digest-pinned container helpers for whole-GPU or MIG PyTorch training and local `vLLM`/`SGLang` serving | **Supported** (for direct host/container command slicing without container flags, prefer `open-vgpu run`) |
| `open-vgpu daemon <cmd>` (`serve`, `reconcile`, `reserve`, `start`, `drain`, `release`, `configure`, `adopt-partitions`, `recover`, `native-handoff`, `native-return`, `connection`, `crypto`, `telemetry`) | Host lease authority daemon (`127.0.0.1:7441` + Unix sockets), ChaCha20-Poly1305 AEAD secret/checkpoint vault, and opt-out telemetry config | **Supported** via both `open-vgpu daemon <cmd>` and legacy root aliases |

For hardware qualification receipts across Ampere, Ada Lovelace, Hopper, and Blackwell, see [support-matrix.md](support-matrix.md). For stack migration playbooks (`HAMi-core`, `MPS`, `KAI Scheduler`, `SkyPilot`, `Docker/vLLM`), see [migrate/README.md](migrate/README.md) and [ROADMAP.md](../ROADMAP.md).
