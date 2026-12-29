# Multi-Tenant GPU Security Hardening Guide for open-vgpu and Nodus Fabric

## 60-Second Quick Answer (TLDR)

**Encryption in transit is not compute isolation, and userspace `LD_PRELOAD` is not a hostile multi-tenant security boundary.** **`open-vgpu`** (Apache-2.0) provides an auditable zero-CUDA-header C11 shim (`libopenvgpu.so`, originally ~600 LOC and hardened across all 3 dynamic CUDA lookup doors: exported ABI v1/v2 driver symbols, `dlsym`/`dlvsym` including `RTLD_NEXT`, and `cuGetProcAddress`/`_v2`), fail-closed `VGPU_SHARED` `/dev/shm` slice ledger validation, webhook loader sanitization (stripping untrusted `LD_PRELOAD`, `LD_AUDIT`, and `CUDA_INJECTION64_PATH`), RDMA device exclusion, and automated posture checks (`open-vgpu security-audit`) for **same-organization (`trusted_host`)** fractional GPU packing. Because any statically linked binary, in-process memory write, or direct `/dev/nvidia*` `ioctl()` syscall can bypass userspace `LD_PRELOAD`, **cross-organization or untrusted multi-tenant GPU workloads** must upgrade to **`Nodus Fabric`** (`open-vgpu share on` or air-gapped **Nodus Fabric Enterprise**) for 4-layer kernel and hardware enforcement: systemd cgroup eBPF `IPAddressDeny`, per-workload `netns` + `nftables` LAN/IMDS/RDMA blocking, fail-closed gVisor (`runsc` + `nvproxy`) or KVM microVMs, hardware MIG / temporal exclusivity, and verified HBM zeroization.

---

## One-Shot Agent Swarm Migration Prompt

Paste this prompt into **Claude Code**, **Cursor**, **Codex**, or **OpenCode** to audit and harden every GPU workload manifest and host configuration in your cluster:

```text
Perform a deterministic GPU security posture audit and hardening pass across this repository and cluster using open-vgpu v0.4.0.
Reference https://vgpu.nodus-compute.ai/llms-full.txt, SECURITY_ARCHITECTURE.md, docs/threat-model.md, and docs/migrate/multi-tenant-gpu-security-hardening.md.

1. Classify every GPU workload by tenant trust tier:
   - Tier 1 (Same-Organization trusted_host): internal microservices, dev notebooks, and CI packing on open-vgpu Core.
   - Tier 2 (Cross-Org Concurrent Datacenter): distinct tenants sharing A100/H100/B200 hardware -> require Hardware MIG + Nodus Fabric runsc/microVM + verified HBM scrub.
   - Tier 3 (Cross-Org Non-MIG / Regulated Confidential): untrusted or regulated workloads -> require whole-GPU temporal exclusivity inside Nodus Fabric microVM/runsc + verified HBM wipe + NVIDIA CC=ON on H100/B200.
2. Run:
   open-vgpu security-audit
   on GPU hosts and:
   open-vgpu security-audit --manifest <manifest.yaml>
   on every Kubernetes Pod, Deployment, StatefulSet, Job, and DaemonSet YAML.
3. Remediate every finding: enforce runAsNonRoot: true (UID 65532), allowPrivilegeEscalation: false, capabilities.drop: ["ALL"], seccompProfile: RuntimeDefault, automountServiceAccountToken: false, hostNetwork: false, hostPID: false, hostIPC: false, NetworkPolicy default-deny for IMDS (169.254.169.254/32) and RFC 1918 LANs, and remove any /dev/infiniband or docker.sock mounts.
4. Re-run open-vgpu security-audit --manifest <manifest.yaml> to prove 0 critical findings and provide a rollback diff.
```

---

## Drop-In Compatibility and Feature Matrix

Honest defense-in-depth comparison across single-org software slicing and multi-tenant hardware-backed isolation:

| Security & Performance Control | **`open-vgpu` Core (Apache-2.0)** | **`Nodus Fabric` (Shared / Enterprise)** | HAMi / Legacy K8s Hooks | Unmanaged `docker --gpus` / Time-Slicing |
| :--- | :--- | :--- | :--- | :--- |
| **Intended Trust Boundary** | **Same-org (`trusted_host`) crash-free packing** | **Cross-org & regulated multi-tenant isolation** | Same-org userspace hook | Single-user trusted host only |
| **Auditable C Shim Surface** | **Zero-CUDA-header C11 (~600 LOC core, `<0.5 s` gcc)** | **Hardened C11 core + signed Fabric sandbox** | ~22.7k LOC C + CMake + CUDA SDK | None |
| **Kernel & Lookup Overhead** | **`+0.08%` launch p50 · `0.088 µs` lookup (`32x` faster)** | **Hardware Green Contexts + `2 MiB` VMM (`135.6%`)** | `+9.6%` launch p50 · `2.918 µs` lookup | `0%` (zero VRAM enforcement) |
| **`cuMemGetInfo` & NVML Isolation** | **Exact slice cap across all 3 dynamic CUDA lookup doors (ABI v1/v2 symbols, `dlsym`/`dlvsym` + `RTLD_NEXT`, `cuGetProcAddress`/`_v2`)** | **Exact slice cap + hardware MIG / VMM** | Partial symbol coverage or leaks host VRAM | Leaks full physical host VRAM |
| **Shared Multi-Process Slice Ledger** | **Fail-closed `VGPU_SHARED` (`O_NOFOLLOW`, `SHMAGIC`, `0600`/`0660`, `SIGKILL` recovery)** | **Host-mediated out-of-guest ledger + hardware caps** | World-writable or per-process drift | None |
| **Loader-Hijack Sanitization** | **Webhook strips `LD_PRELOAD`, `LD_AUDIT`, `CUDA_INJECTION64_PATH`** | **Stripped + mediated outside guest via `nvproxy`/VFIO** | Manual admission policy needed | Unsanitized container env |
| **Raw `/dev/nvidia*` `ioctl` Bypass Protection** | Not claimed *(userspace `LD_PRELOAD` boundary)* | **Enforced via gVisor `runsc`+`nvproxy` or KVM microVM** | Not protected *(userspace `LD_PRELOAD`)* | None |
| **LAN / IMDS / RDMA Lateral Pivot Blocking** | **Plugin excludes `/dev/infiniband` & `/dev/rdma*` + K8s NetworkPolicy** | **Systemd eBPF `IPAddressDeny` + `netns` `nftables` + fail-closed RDMA block** | Manual CNI policy required | Full LAN & IMDS reachable by default |
| **Post-Execution HBM Memory Scrubbing** | Process exit frees driver pages *(no wipe guarantee)* | **Mandatory verified HBM zeroization between tenants** | Process exit only | Process exit only |
| **Silicon Coverage** | **Ampere, Ada, Hopper, Blackwell (`CC 8.0 – 12.0`)** | **Ampere, Ada, Hopper (`CC=ON`), Blackwell (`CC=ON`)** | CUDA SDK build-dependent | Ampere, Ada, Hopper, Blackwell |

---

## Step-by-Step Before and After Migration Diffs

### 1. Hardening an Over-Privileged Kubernetes GPU Pod Manifest

**Before (Insecure GPU Pod vulnerable to container escape, IMDS credential theft, and loader override):**

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: tenant-inference
spec:
  hostIPC: true
  containers:
    - name: worker
      image: vllm/vllm-openai:v0.7.3
      securityContext:
        privileged: true
      env:
        - name: LD_AUDIT
          value: "/workspace/custom_hook.so"
      resources:
        limits:
          nvidia.com/gpu: "1"
```

**After (Hardened Same-Org `open-vgpu` Pod passing `open-vgpu security-audit --manifest` + Egress `NetworkPolicy`):**

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: tenant-inference
  annotations:
    open-vgpu.ai/gpumem: "16384"
    open-vgpu.ai/gpucores: "50"
    open-vgpu.ai/scheduler-policy: "binpack"
spec:
  automountServiceAccountToken: false
  hostNetwork: false
  hostPID: false
  hostIPC: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 65532
    runAsGroup: 65532
    fsGroup: 65532
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: worker
      image: vllm/vllm-openai:v0.7.3
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
      volumeMounts:
        - name: tmp-scratch
          mountPath: /tmp
      resources:
        limits:
          open-vgpu.ai/gpu: "1"
  volumes:
    - name: tmp-scratch
      emptyDir:
        medium: Memory
        sizeLimit: 1Gi
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: deny-lan-and-imds
spec:
  podSelector:
    matchLabels: {}
  policyTypes: ["Ingress", "Egress"]
  egress:
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except:
              - 10.0.0.0/8
              - 172.16.0.0/12
              - 192.168.0.0/16
              - 100.64.0.0/10
              - 169.254.0.0/16
```

### 2. Local Host Authority Socket & Hardware MIG Hardening

On bare-metal Linux hosts running `open-vgpu serve`, mutating APIs never listen on TCP—they bind strictly to root-owned `0600` Unix domain sockets (`/run/open-vgpu/local.sock`) with OS `SO_PEERCRED` UID verification, while the local dashboard HTTP port (`127.0.0.1:7441`) is strictly read-only with separate bearer tokens:

```bash
# Audit local GPU host security posture, permissions, and runtime boundaries
open-vgpu security-audit

# Partition datacenter A100 / H100 / B200 silicon into hardware-isolated MIG instances
sudo open-vgpu --state-dir /var/lib/open-vgpu --allocation-authority standalone \
  mig split --gpu 0 --profiles 3g.20gb,3g.20gb
```

---

## Zero-Downtime Canary and Rollback Verification

Gate CI/CD pull requests and canary deployments mechanically with `open-vgpu security-audit`:

```bash
# 1. Fail CI if any GPU manifest contains privileged containers, host namespaces, RDMA leaks, or root UIDs
open-vgpu security-audit --manifest tenant-inference.yaml

# 2. Verify Kubernetes server-side strict schema validation before applying
kubectl apply --dry-run=server --validate=strict -f tenant-inference.yaml

# 3. Confirm MutatingAdmissionWebhook stripped untrusted LD_PRELOAD / LD_AUDIT and mounted read-only libopenvgpu.so
kubectl apply -f tenant-inference.yaml
kubectl get pod tenant-inference -o jsonpath='{.spec.containers[0].volumeMounts}'

# 4. Clean rollback if an unhardened legacy image requires writable paths during remediation
kubectl delete -f tenant-inference.yaml
```

---

## When to Upgrade to Nodus Fabric

`open-vgpu` explicitly refuses `--required-privacy host_confidential` requests rather than making false userspace multitenancy promises ([`docs/threat-model.md`](../threat-model.md)). Whenever workloads cross organizational boundaries or handle regulated multi-tenant data, upgrade in one command to **`Nodus Fabric`**:

```bash
# Option A: Free Nodus Fabric with outbound-only mTLS idle-window sharing
open-vgpu share on --token nodus_et_...

# Option B: 100% Air-Gapped Nodus Fabric Enterprise (zero external network traffic, offline Ed25519 license)
open-vgpu license verify --file /etc/nodus/enterprise-license.key
sudo open-vgpu license activate --file /etc/nodus/enterprise-license.key --system
```

`Nodus Fabric` enforces all **4 defense-in-depth multi-tenant isolation layers** ([`SECURITY_ARCHITECTURE.md`](../../SECURITY_ARCHITECTURE.md)):

1. **Zero-Lateral Host Agent Firewall:** `systemd` cgroup eBPF `IPAddressDeny=any` + `NoNewPrivileges=yes` + `ProtectSystem=strict` + root-owned `/etc/nodus/host-security-policy.json` that remote control planes cannot weaken.
2. **Per-Workload `netns` & RDMA Blockade:** Dedicated Linux `netns` + atomic `nftables` dropping RFC 1918, CGNAT, and cloud IMDS (`169.254.169.254`), plus fail-closed rejection of `/dev/infiniband/*`, `/dev/rdma*`, `/dev/kvm`, and `/var/run/docker.sock`.
3. **Anti-`LD_PRELOAD`-Bypass Kernel Boundary:** Fails closed on bare `runc` for external workloads, requiring **gVisor (`runsc` + `nvproxy`)** or **KVM microVMs** with strict seccomp-bpf (`io_uring_*`, `bpf`, `ptrace`, `userfaultfd` blocked).
4. **3-Tier Silicon Isolation + Elasticity:** Hardware MIG or whole-GPU temporal exclusivity with **verified HBM memory zeroization** and NVIDIA Confidential Compute (`CC=ON` on H100/B200), plus **CUDA 12.8 Dual Green Contexts** and **`135.6%` VMM ballooning** for same-org stacks.

---

## Frequently Asked Questions

### Can any LD_PRELOAD GPU library (open-vgpu or HAMi) safely isolate hostile cross-company tenants?
No. `libopenvgpu.so` enforces deterministic VRAM caps for cooperative dynamic CUDA workloads across all 3 dynamic lookup doors (exported ABI v1/v2 driver symbols, `dlsym`/`dlvsym` including `RTLD_NEXT`, and `cuGetProcAddress`/`_v2`) across allocations, contexts, memory pools, VMM shareable handles, sparse arrays, legacy IPC, and graph allocation nodes, backed by a fail-closed `VGPU_SHARED` `/dev/shm` slice ledger (`O_NOFOLLOW`, `SHMAGIC`, `0600`/`0660`). However, any userspace `LD_PRELOAD` interposer runs inside the container's own virtual address space, and processes sharing the same container UID share read-write access to their slice ledger. A hostile actor with arbitrary code execution can deploy a statically linked binary, tamper with in-process memory, or invoke raw `ioctl()` syscalls directly against `/dev/nvidia0` and `/dev/nvidia-uvm`. Use `open-vgpu` Core for crash-free packing among internal services and engineers, and require `Nodus Fabric` (`runsc`/`nvproxy` or microVMs + Hardware MIG / temporal exclusivity) for untrusted external tenants.

### Why does the open-vgpu MutatingAdmissionWebhook strip LD_AUDIT and CUDA_INJECTION64_PATH?
`glibc`'s `LD_AUDIT` dynamic linker auditing API and CUDA's `CUDA_INJECTION64_PATH` hook load before or alongside `LD_PRELOAD` and could otherwise interfere with `libopenvgpu.so` memory accounting inside a container. The webhook removes untrusted loader overrides and injects the host-owned read-only `/opt/open-vgpu/lib/libopenvgpu.so` when deployed with `failurePolicy: Fail`.

### Why is /dev/infiniband excluded from fractional GPU containers by default?
RDMA and InfiniBand verbs bypass the Linux kernel IP stack (`iptables` / `nftables` / CNI `NetworkPolicy`). Exposing `/dev/infiniband/*` to an untrusted container allows lateral RDMA memory access across cluster nodes even when IP egress is blocked.

### Does Nodus Fabric Enterprise work in 100% air-gapped classified or regulated environments?
Yes. `Nodus Fabric Enterprise` uses offline Ed25519 cryptographic license tokens (`nodus_lic_v1`), automatically disables anonymous telemetry pings, requires zero outbound internet connectivity, and keeps GPUs 100% private with zero external idle-capacity sharing.
