"""Local commands do not contact the Nodus platform."""
from __future__ import annotations

import argparse
import errno
import fcntl
import hmac
import json
import os
import re
import stat
import sys
import threading
import time
import uuid
from pathlib import Path

from . import __version__
from .api import BridgeUnixServer, LocalUnixServer, Server, token_file
from .backend import NvidiaDockerBackend
from .errors import Error
from .privacy import REQUIREMENTS
from .service import Service
from .store import Store


def _format_root_directory() -> str:
    return (
        f"open-vgpu {__version__} — open-source fractional GPU slicing and hardware MIG authority\n\n"
        "Usage:\n"
        "  open-vgpu [global-options] <command> [args...]\n\n"
        "Primary Commands:\n"
        "  run       Run any command inside a fractional GPU slice (-g/--gpu, -m/--mem, --sm, --)\n"
        "  status    Inspect local GPUs, active slices, MIG state, and runtime tier (-j/--json, --table, --doctor)\n"
        "  slice     Manage persistent software vGPU slices and CDI specs (run, create, list, stop, cdi)\n"
        "  mig       Manage hardware NVIDIA MIG partitions (list, split, reset)\n"
        "  audit     Audit shim integrity, loader hygiene, permissions, and K8s manifests (-f/--manifest, -j/--json, --strict)\n"
        "  ui        Open local loopback silicon console or sync a live fleet link (link, unlink, status)\n"
        "  share     Toggle Nodus Fabric idle-GPU sharing (on, off, status)\n"
        "  cloud     Authenticate, burst overflow jobs, or manage enterprise licenses (login, connect, submit, jobs, license)\n\n"
        "Global Options:\n"
        "  -h, --help            Show this command directory and exit\n"
        "  --version             Show open-vgpu version and exit\n"
        "  --state-dir DIR       Local state directory (default: ~/.local/state/open-vgpu)\n\n"
        "Quick Examples:\n"
        "  open-vgpu run -g 0 -m 12g -- python3 train.py\n"
        "  open-vgpu audit -f deploy.yaml\n"
        "  open-vgpu status --table\n\n"
        "For host daemon, crypto vault, telemetry, and lease RPC plumbing, run `open-vgpu daemon --help`.\n"
    )


def _format_daemon_directory() -> str:
    return (
        f"open-vgpu daemon ({__version__}) — host allocation daemon, crypto vault, telemetry, and lease RPC plumbing\n\n"
        "Usage:\n"
        "  open-vgpu [global-options] daemon <plumbing-command> [args...]\n\n"
        "Host Daemon & Diagnostics:\n"
        "  serve             Run the local and bridge allocation daemon listeners\n"
        "  doctor            Read live daemon health and capacity without changing state\n"
        "  inventory         Sample live host GPU and MIG hardware inventory\n"
        "  reconcile         Reconcile persisted lease state against container runtime\n\n"
        "Security Vault, Telemetry & Bridge Connection:\n"
        "  crypto            ChaCha20-Poly1305 AEAD secret vault and checkpoint integrity sealer\n"
        "  telemetry         Inspect or configure zero-PII opt-out usage telemetry\n"
        "  connection        Review, connect, sync, or disconnect bridge node participation\n\n"
        "Lease Lifecycle & Partition RPCs:\n"
        "  reserve           Reserve a host, GPU, MIG partition, or trusted MPS lease\n"
        "  start             Start a container workload inside a reserved lease\n"
        "  drain             Drain active workloads on a lease\n"
        "  release           Verify cleanup and release a lease\n"
        "  configure         Apply a hardware MIG configuration plan under a maintenance lease\n"
        "  adopt-partitions  Adopt newly created MIG child partitions into authority inventory\n"
        "  recover           Recover an interrupted or degraded lease\n"
        "  native-handoff    Record sticky local-only native handoff intent on a lease\n"
        "  native-return     Retire connection credentials and complete native return\n"
    )


class _RootArgumentParser(argparse.ArgumentParser):
    def format_help(self) -> str:
        return _format_root_directory()


def _configure_slice_run_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("-g", "--gpu", type=int, default=0, help="GPU index (default: 0)")
    p.add_argument(
        "-m",
        "--mem",
        default=None,
        help="VRAM cap, e.g. 12g, 8192m, 50%% (defaults to synced fleet auto-slicing policy when linked)",
    )
    p.add_argument("--sm", default=None, help="optional SM compute cap percentage (1..100, e.g. 50 or 50%%)")
    p.add_argument("--name", default="", help="optional human-readable slice name")
    p.add_argument(
        "--owner",
        default=(os.environ.get("OPEN_VGPU_OWNER") or "").strip() or "cli/local",
        help="workload owner tag (default: $OPEN_VGPU_OWNER or cli/local)",
    )
    p.add_argument("--policy", default="", help="VRAM enforcement policy (default: synced fleet policy or hard_cap)")
    p.add_argument("--force", action="store_true", help="bypass local Fleet Console node cordon gate")
    p.add_argument("--gpu-total-mb", type=int, default=None, help="override physical GPU total MiB")
    p.add_argument("slice_cmd", nargs=argparse.REMAINDER, help="command to run after --")


def _configure_audit_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("-j", "--json", action="store_true", dest="json_output", help="emit machine-readable JSON audit report")
    p.add_argument("--strict", action="store_true", help="exit non-zero on WARN as well as FAIL")
    p.add_argument("--shim-path", default=None, help="explicit path to libopenvgpu.so to inspect")
    p.add_argument("-f", "--manifest", default=None, help="optional Kubernetes YAML or JSON manifest to audit")
    p.add_argument("--html", default=None, dest="html_output", help="write self-contained offline CFO + CISO HTML shock report to PATH")
    p.add_argument(
        "--cloud",
        default="multicloud",
        choices=["multicloud", "aws", "azure", "gcp", "onprem"],
        help="GPU pricing benchmark profile for FinOps waste model (default: multicloud)",
    )
    p.add_argument(
        "--pricing-term",
        default="1yr-committed",
        choices=["1yr-committed", "on-demand"],
        help="pricing commitment basis for FinOps waste model (default: 1yr-committed)",
    )
    p.add_argument("--gpu-model", default="h100", help="default GPU hardware model for offline manifest or fleet sizing (e.g. h100, h200, a100, l40s, a10g, b200)")
    p.add_argument("--gpus", type=int, default=None, help="override total GPU count for FinOps waste modeling")
    p.add_argument("--avg-vram-pct", type=float, default=22.0, help="assumed active VRAM %% on whole-card exclusive GPUs (default: 22.0)")
    p.add_argument("--avg-sm-pct", type=float, default=18.0, help="assumed average SM utilization %% on whole-card exclusive GPUs (default: 18.0)")
    p.add_argument("--fleet-json", default=None, help="optional local fleet snapshot JSON file for offline FinOps modeling")


def _configure_connect_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--token", required=True, help="BYOC enrollment token (nodus_et_...) from console.nodus-compute.ai")
    p.add_argument("--platform-url", default="https://api.nodus-compute.ai")
    p.add_argument("--share-idle", action="store_true", help="enable encrypted idle-capacity monetization")


def _configure_login_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--api-key", required=True)
    p.add_argument("--api-url", default="https://api.nodus-compute.ai")
    p.add_argument("--namespace", default="default")


def _configure_submit_parser(p: argparse.ArgumentParser) -> None:
    p.add_argument("--name", required=True, help="job name")
    p.add_argument("--image", required=True, help="container image")
    p.add_argument("--gpu", default="a100", help="target accelerator class (e.g. a100, h100, l40s)")
    p.add_argument("--count", type=int, default=1, help="number of GPUs")
    p.add_argument("--interruptible", action="store_true", help="opt into cheaper interruptible idle capacity")
    p.add_argument("--dry-run", action="store_true", help="print job manifest without submitting")
    p.add_argument("job_cmd", nargs=argparse.REMAINDER, help="command to run after --")


def _configure_license_parser(lic_p: argparse.ArgumentParser) -> None:
    lic_sub = lic_p.add_subparsers(dest="license_action", required=True)
    lic_sub.add_parser("status", help="show active open-core / Nodus Fabric entitlement tier")
    for act in ("verify", "activate"):
        lp = lic_sub.add_parser(act, help=f"{act} an offline Ed25519 Nodus Fabric Enterprise license key")
        src_grp = lp.add_mutually_exclusive_group(required=True)
        src_grp.add_argument("--token", help="inline nodus_lic_v1.<payload>.<sig> token")
        src_grp.add_argument("--file", help="path to license key file")
        if act == "verify":
            lp.add_argument("--gpu-count", type=int, default=0, help="validate license against host GPU count")
        if act == "activate":
            lp.add_argument("--system", action="store_true", help="install system-wide enterprise license key")


def parser():
    p = _RootArgumentParser(prog="open-vgpu", usage="open-vgpu [global-options] <command> [args...]")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument(
        "--state-dir",
        default=(os.environ.get("OPEN_VGPU_STATE_DIR") or "").strip() or str(Path.home() / ".local/state/open-vgpu"),
    )
    p.add_argument("--allocation-authority", choices=["observe", "standalone", "kubernetes"], default="observe",
                   help="standalone explicitly makes this service allocation owner, observe is read-only")
    p.add_argument("--enable-trusted-mps", action="store_true", help="allow cooperative MPS pools (no tenant isolation)")
    sub = p.add_subparsers(dest="command", metavar="<command>", required=True, parser_class=argparse.ArgumentParser)

    sub.add_parser("inventory")
    status_p = sub.add_parser("status", help="inspect local GPUs, active slices, MIG state, and runtime tier")
    status_p.add_argument("-j", "--json", action="store_true", dest="json_output", help="emit JSON status output")
    status_p.add_argument("--table", "--summary", action="store_true", dest="table",
                          help="print human-readable GPU, active slice, and runtime tier table")
    status_p.add_argument("--doctor", action="store_true", help="inspect live daemon health without mutating state")
    status_p.add_argument("--port", type=int, default=7441, help="daemon port for --doctor (default: 7441)")
    status_p.add_argument("--local-token-file", default=None, help="daemon local read token for --doctor")
    sub.add_parser("reconcile")

    run_p = sub.add_parser("run", help="run any command inside a hard-fenced fractional GPU slice")
    _configure_slice_run_parser(run_p)
    exec_p = sub.add_parser("exec", help="alias for `open-vgpu run`")
    _configure_slice_run_parser(exec_p)

    doctor = sub.add_parser("doctor", help="read live daemon health and capacity without changing state")
    doctor.add_argument("--port", type=int, default=7441)
    doctor.add_argument("--local-token-file", help="daemon local read token, defaults to STATE_DIR/local.token")

    sub.add_parser("quickstart", help="inspect local GPUs, OSS status, and optional Nodus Fabric runtime")

    sec_p = sub.add_parser("security-audit", help="audit shim integrity, loader hygiene, permissions, K8s posture, and isolation boundaries")
    _configure_audit_parser(sec_p)
    audit_p = sub.add_parser("audit", help="audit shim integrity, loader hygiene, permissions, and K8s manifests")
    _configure_audit_parser(audit_p)

    mig_p = sub.add_parser("mig", help="one-command hardware MIG partitioning")
    mig_sub = mig_p.add_subparsers(dest="mig_action", required=True)
    mig_ls = mig_sub.add_parser("list", help="list physical GPUs and active hardware MIG partitions")
    mig_ls.add_argument("-g", "--gpu", default=None, help="optional GPU index or GPU-... UUID filter")
    mig_sp = mig_sub.add_parser("split", help="split a MIG-capable GPU into hardware partitions")
    mig_sp.add_argument("-g", "--gpu", default="0", help="GPU index or GPU-... UUID")
    mig_sp.add_argument("-p", "--profiles", required=True, help="comma-separated MIG profiles, e.g. 3g.20gb,3g.20gb")
    mig_rs = mig_sub.add_parser("reset", help="disable MIG and restore whole-GPU mode")
    mig_rs.add_argument("-g", "--gpu", default="0", help="GPU index or GPU-... UUID")

    sl_p = sub.add_parser("slice", help="software fractional vGPU memory slicing on any NVIDIA GPU (libopenvgpu.so)")
    sl_sub = sl_p.add_subparsers(dest="slice_action", required=True)
    sl_c = sl_sub.add_parser("create", help="reserve a software vGPU memory slice")
    sl_c.add_argument("-g", "--gpu", type=int, default=0)
    sl_c.add_argument(
        "-m",
        "--mem",
        default=None,
        help="VRAM cap, e.g. 12g, 8192m, 50%% (defaults to synced fleet auto-slicing policy when linked)",
    )
    sl_c.add_argument("--sm", default=None, help="optional SM compute cap percentage (1..100)")
    sl_c.add_argument("--name", default="")
    sl_c.add_argument(
        "--owner",
        default=(os.environ.get("OPEN_VGPU_OWNER") or "").strip() or "cli/local",
        help="workload owner tag (default: $OPEN_VGPU_OWNER or cli/local)",
    )
    sl_c.add_argument("--policy", default="", help="VRAM enforcement policy (default: synced fleet policy or hard_cap)")
    sl_c.add_argument("--force", action="store_true", help="bypass local Fleet Console node cordon gate")
    sl_c.add_argument("--gpu-total-mb", type=int, default=None)
    sl_l = sl_sub.add_parser("list", help="list software vGPU slices")
    sl_l.add_argument("--active", action="store_true")
    sl_s = sl_sub.add_parser("stop", help="release a software vGPU slice")
    sl_s.add_argument("slice_id")
    sl_r = sl_sub.add_parser("run", help="run any command inside a hard-fenced software vGPU slice")
    _configure_slice_run_parser(sl_r)
    sl_er = sl_sub.add_parser("exec-reserved", help="execute a command inside an already-reserved software vGPU slice")
    sl_er.add_argument("--slice-id", required=True, help="existing reserved slice_id")
    sl_er.add_argument("slice_cmd", nargs=argparse.REMAINDER, help="command to run after --")
    sl_cdi = sl_sub.add_parser("cdi", help="generate a CDI v0.6.0 specification for equal GPU slices")
    sl_cdi.add_argument("-g", "--gpu", type=int, default=0, help="GPU index (default: 0)")
    sl_cdi.add_argument("--slices", type=int, default=4, help="number of equal slices between 1 and 16 (default: 4)")
    sl_cdi.add_argument("--total-mb", type=int, default=None, help="physical GPU total MiB (queries nvidia-smi if omitted)")
    sl_cdi.add_argument("--shim", default="/opt/open-vgpu/lib/libopenvgpu.so", help="host path to libopenvgpu.so")
    sl_cdi.add_argument("-o", "--output", default=None, help="optional output path for CDI JSON file")

    train_p = sub.add_parser("train", help="one-command local PyTorch training on a whole GPU or MIG partition")
    train_p.add_argument("--gpu", default="0", help="GPU index, GPU-... UUID, or MIG-... UUID")
    train_p.add_argument("--image", required=True, help="preloaded digest-pinned training image")
    train_p.add_argument("--code", required=True, help="host directory containing the training script")
    train_p.add_argument("--script", required=True, help="relative script path inside --code")
    train_p.add_argument("--outputs", required=True, help="host directory for persistent /outputs checkpoints")
    train_p.add_argument("--data", default=None, help="optional read-only /data directory")
    train_p.add_argument("--ttl", type=int, default=3600, help="lease TTL in seconds")
    train_p.add_argument("train_args", nargs=argparse.REMAINDER, help="optional script arguments after --")

    serve_p = sub.add_parser("serve-model", help="one-command local vLLM or SGLang inference server")
    serve_p.add_argument("--gpu", default="0", help="GPU index, GPU-... UUID, or MIG-... UUID")
    serve_p.add_argument("--engine", choices=["vllm", "sglang"], default="vllm")
    serve_p.add_argument("--model-dir", required=True, help="local model snapshot directory containing config.json")
    serve_p.add_argument("--port", type=int, default=18000, help="host loopback port")
    serve_p.add_argument("--memory-fraction", type=float, default=0.45)
    serve_p.add_argument("--served-model", default="local-model")
    serve_p.add_argument("--max-model-len", type=int, default=2048)
    serve_p.add_argument("--ttl", type=int, default=3600)

    conn_p = sub.add_parser("connect", help="connect this host to Nodus and install the Nodus Fabric runtime")
    _configure_connect_parser(conn_p)

    login_p = sub.add_parser("login", help="save a Nodus API key so you can submit overflow jobs to Nodus Cloud")
    _configure_login_parser(login_p)

    sub_p = sub.add_parser("submit", help="submit a training or inference job directly to Nodus Cloud")
    _configure_submit_parser(sub_p)

    sub.add_parser("jobs", help="list jobs submitted to Nodus Cloud")

    cloud_p = sub.add_parser("cloud", help="authenticate, burst overflow jobs, or manage enterprise licenses")
    cloud_sub = cloud_p.add_subparsers(dest="cloud_action", required=True)
    _configure_login_parser(cloud_sub.add_parser("login", help="save a Nodus API key for Nodus Cloud overflow jobs"))
    _configure_connect_parser(cloud_sub.add_parser("connect", help="connect this host to Nodus and install Nodus Fabric"))
    _configure_submit_parser(cloud_sub.add_parser("submit", help="submit a training or inference job to Nodus Cloud"))
    cloud_sub.add_parser("jobs", help="list jobs submitted to Nodus Cloud")
    _configure_license_parser(cloud_sub.add_parser("license", help="inspect tier or activate an offline Nodus Fabric Enterprise license"))

    share_p = sub.add_parser("share", help="one-command toggle to route Nodus demand onto your idle GPUs")
    share_sub = share_p.add_subparsers(dest="share_action", required=True)
    sh_on = share_sub.add_parser("on", help="enable idle-capacity demand routing (installs/activates Nodus Fabric)")
    sh_on.add_argument("--token", default=None, help="BYOC enrollment token (nodus_et_...) on first enable")
    sh_on.add_argument("--platform-url", default="https://api.nodus-compute.ai")
    share_sub.add_parser("off", help="pause idle-capacity sharing (keep GPUs 100%% local)")
    share_sub.add_parser("status", help="show idle-sharing and Nodus Fabric status")

    lic_p = sub.add_parser("license", help="inspect Model A tier or activate an offline Nodus Fabric Enterprise license")
    _configure_license_parser(lic_p)

    tel_p = sub.add_parser("telemetry", help="inspect or configure transparent zero-PII opt-out usage telemetry")
    tel_sub = tel_p.add_subparsers(dest="telemetry_action", required=True)
    tel_sub.add_parser("status", help="show telemetry status, opt-out env vars, and sample anonymous payload")
    tel_sub.add_parser("enable", help="enable anonymous opt-out telemetry in <state_dir>/telemetry.json")
    tel_sub.add_parser("disable", help="disable anonymous telemetry in <state_dir>/telemetry.json")

    link_p = sub.add_parser("link", help="sync local fractional-GPU telemetry to a live shareable fleet dashboard")
    link_p.add_argument(
        "link_action",
        nargs="?",
        choices=["sync", "status", "unlink", "stop", "install-service"],
        default="sync",
        help="link action (default: register if needed and sync)",
    )
    link_p.add_argument("--hub-url", default=None, help="fleet hub URL (default: $OPEN_VGPU_HUB_URL or https://vgpu.nodus-compute.ai)")
    link_p.add_argument("--token", default=None, help="existing fleet write token (ovgpu_wt_...) to join multiple nodes into one fleet")
    link_p.add_argument("--name", default=None, help="fleet name on initial creation")
    link_p.add_argument("--node-id", default=None, help="optional override for hostname")
    link_p.add_argument("--watch", action="store_true", help="continuous sync loop")
    link_p.add_argument("-d", "--daemon", action="store_true", help="run continuous fleet sync agent in the background")
    link_p.add_argument("--allow-remote-exec", action="store_true", help="execute console-scheduled workload commands locally")
    link_p.add_argument("--interval", type=float, default=10.0, help="sync interval in seconds for --watch or --daemon (default: 10)")
    link_p.add_argument("--status", action="store_true", help="print saved link status without network mutation")
    link_p.add_argument("--unlink", action="store_true", help="remove local saved fleet_link.json")
    link_p.add_argument("--stop", action="store_true", help="stop background fleet sync daemon")

    ui_p = sub.add_parser("ui", help="launch standalone local fractional-GPU silicon console or manage fleet link")
    ui_p.add_argument(
        "ui_action",
        nargs="?",
        choices=["console", "link", "status", "unlink", "stop", "install-service"],
        default="console",
        help="UI action: console (default), link, status, unlink, stop, or install-service",
    )
    ui_p.add_argument("--host", default="127.0.0.1", help="loopback bind address (default: 127.0.0.1)")
    ui_p.add_argument("--port", type=int, default=8484, help="listen port (default: 8484)")
    ui_p.add_argument("--open", action="store_true", dest="open_browser", help="open local console in browser")
    ui_p.add_argument("--once", action="store_true", help="handle a single HTTP request and exit")
    ui_p.add_argument("--dump-json", action="store_true", help="print /v1/local-fleet JSON snapshot and exit")
    ui_p.add_argument("--node-id", default=None, help="optional override for hostname")
    ui_p.add_argument("--allow-remote", action="store_true", help="explicitly permit binding local UI to a non-loopback address")
    ui_p.add_argument("--hub-url", default=None, help="fleet hub URL for `ui link`")
    ui_p.add_argument("--token", default=None, help="existing fleet write token (ovgpu_wt_...) for `ui link`")
    ui_p.add_argument("--name", default=None, help="fleet name on initial creation for `ui link`")
    ui_p.add_argument("--watch", action="store_true", help="continuous sync loop for `ui link`")
    ui_p.add_argument("-d", "--daemon", action="store_true", help="run continuous fleet sync agent in the background for `ui link`")
    ui_p.add_argument("--allow-remote-exec", action="store_true", help="execute console-scheduled workload commands locally for `ui link`")
    ui_p.add_argument("--interval", type=float, default=10.0, help="sync interval in seconds for `ui link --watch`")
    ui_p.add_argument("--stop", action="store_true", help="stop background fleet sync daemon")

    cry_p = sub.add_parser("crypto", help="RFC 8439 ChaCha20-Poly1305 AEAD secret vault and checkpoint integrity sealer")
    cry_sub = cry_p.add_subparsers(dest="crypto_action", required=True)

    cry_seal = cry_sub.add_parser("seal", help="encrypt a file into a purpose-bound ChaCha20-Poly1305 AEAD JSON envelope")
    cry_seal.add_argument("--in", required=True, dest="in_path", help="input plaintext file")
    cry_seal.add_argument("--out", required=True, dest="out_path", help="output AEAD JSON envelope file")
    cry_seal.add_argument("--purpose", default="secret.file.v1", help="cryptographic purpose bound into AEAD AAD")
    cry_seal.add_argument("--passphrase-env", default=None, dest="passphrase_env",
                          help="environment variable holding PBKDF2 passphrase (uses host master key when omitted)")

    cry_open = cry_sub.add_parser("open", help="verify and decrypt a ChaCha20-Poly1305 AEAD JSON envelope")
    cry_open.add_argument("--in", required=True, dest="in_path", help="input AEAD JSON envelope file")
    cry_open.add_argument("--out", required=True, dest="out_path", help="output decrypted file (written 0600 atomically)")
    cry_open.add_argument("--purpose", default="secret.file.v1", help="expected cryptographic purpose bound in AEAD AAD")
    cry_open.add_argument("--passphrase-env", default=None, dest="passphrase_env",
                          help="environment variable holding PBKDF2 passphrase")

    cry_sc = cry_sub.add_parser("seal-checkpoint", help="compute chunked SHA-256 digests of a directory and AEAD-seal the manifest")
    cry_sc.add_argument("--dir", required=True, dest="dir_path", help="checkpoint or artifact directory to seal")
    cry_sc.add_argument("--out", required=True, dest="out_path", help="output sealed manifest JSON file")
    cry_sc.add_argument("--purpose", default="checkpoint.seal.v1", help="cryptographic purpose bound into AEAD AAD")
    cry_sc.add_argument("--passphrase-env", default=None, dest="passphrase_env",
                        help="environment variable holding PBKDF2 passphrase (uses host master key when omitted)")

    cry_vc = cry_sub.add_parser("verify-checkpoint", help="verify AEAD checkpoint seal authenticity and file SHA-256 integrity")
    cry_vc.add_argument("--dir", required=True, dest="dir_path", help="checkpoint or artifact directory to verify")
    cry_vc.add_argument("--seal", required=True, dest="seal_path", help="sealed manifest JSON file")
    cry_vc.add_argument("--purpose", default="checkpoint.seal.v1", help="expected cryptographic purpose bound in AEAD AAD")
    cry_vc.add_argument("--passphrase-env", default=None, dest="passphrase_env",
                        help="environment variable holding PBKDF2 passphrase")

    connection = sub.add_parser("connection")
    actions = connection.add_subparsers(dest="connection_action", required=True)
    for action in ("review", "connect", "sync", "disconnect"):
        q = actions.add_parser(action)
        if action in {"review", "connect"}:
            for name in ("platform-url", "namespace", "pool", "node", "token-file"):
                q.add_argument("--" + name, required=True)
            q.add_argument("--node-identity-file", default="/var/lib/nodus/node.json")
        if action in {"connect", "sync"}:
            q.add_argument("--bridge-token-file", required=True)
        if action == "connect":
            q.add_argument("--terminal-native-return", action="store_true", help="track a fresh dedicated API key for irreversible native return")
            q.add_argument("--participation", choices=["enabled", "disabled"], default="enabled")
            q.add_argument("--available-until", type=float)
            q.add_argument("--accept-terms-digest")
            q.add_argument("--required-compensation", choices=["CashUSD", "Credits"], default="CashUSD")
            allowed = q.add_mutually_exclusive_group()
            allowed.add_argument("--allow-qualified-jobs", action="store_true")
            allowed.add_argument("--allow-image", action="append", help="permit only these exact digest-pinned job images")
    reserve = sub.add_parser("reserve")
    reserve.add_argument("--resource", action="append", required=True)
    reserve.add_argument("--mode", choices=["exclusive_host", "exclusive_gpu", "hardware_partition", "gpu_configuration", "trusted_mps"], required=True)
    reserve.add_argument("--ttl-seconds", type=int, required=True)
    reserve.add_argument("--request-key", default=None)
    reserve.add_argument("--cpu-millis", type=int, help="experimental enforced host CPU reservation")
    reserve.add_argument("--memory-bytes", type=int, help="experimental enforced host RAM limit")
    reserve.add_argument("--scratch-bytes", type=int, help="memory-backed scratch within the RAM limit")
    reserve.add_argument("--required-privacy", choices=REQUIREMENTS, default="trusted_host",
                         help="host_confidential refuses admission without an attested execution backend")
    for command in ("start", "drain", "release", "configure", "adopt-partitions", "recover", "native-handoff", "native-return"):
        q = sub.add_parser(command)
        q.add_argument("lease_id")
        q.add_argument("--generation", type=int, required=True)
        q.add_argument("--request-key", required=command == "native-return", default=None)
        if command == "native-return":
            q.add_argument("--api-key-name", required=True, help="exact current connection API key to irreversibly retire")
            q.add_argument("--recover", action="store_true", help="reconcile an existing frozen journal through exact normal API retirement evidence")
            q.add_argument("--recovery-token-file", help="private file for a temporary same-org recovery key, which must also be retired")
            q.add_argument("--recovery-api-key-name", help="exact temporary recovery key name")
        if command == "start":
            q.add_argument("--workload", required=True, help="JSON file, or - for stdin")
        if command == "configure":
            q.add_argument("--plan", required=True, help="MIG JSON plan file")
        if command == "native-handoff":
            q.add_argument("--provisioner-reference", required=True, help="sticky local-only intent, native return is unsupported")
    server = sub.add_parser("serve")
    server.add_argument("--port", type=int, default=7441)
    server.add_argument("--local-token-file")
    server.add_argument("--bridge-token-file")
    server.add_argument("--bridge-socket", default="/run/open-vgpu/bridge.sock")
    server.add_argument("--local-socket", default="/run/open-vgpu/local.sock")

    daemon_p = sub.add_parser("daemon", help="internal host daemon, crypto vault, telemetry, and lease plumbing")
    daemon_p.add_argument("daemon_args", nargs=argparse.REMAINDER, help="internal daemon or lease plumbing command")
    daemon_p.format_help = _format_daemon_directory  # type: ignore[method-assign]
    return p


def sync_connection(service, connection):
    try:
        result = connection.sync()
        service.bridge_health_error = None
        return result
    except Exception as exc:
        # Includes malformed local state/protocol failures. Runtime checks deny
        # external launch while local workloads and management remain available.
        service.bridge_health_error = getattr(exc, "code", "connection_sync_failed")
        try:
            policy = service.bridge_policy_state()
            if policy["enabled"]:
                service.bridge_policy(enabled=False, policy_revision=policy["policy_revision"]+1,
                                      authorization_id=policy["authorization_id"], consent_reference=policy["consent_reference"],
                                      expires_at=policy["expires_at"])
        except Exception:
            pass  # In-memory denial remains until durable state can be verified.
        return {"connected": False, "active": False, "reason": service.bridge_health_error}


def connection_worker(server, connection):
    while not server.stop_event.is_set():
        sync_connection(server.service, connection)
        if server.stop_event.wait(5):
            break


_ENV_VAR_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def _read_regular_bytes_nofollow(path: Path, *, max_bytes: int = 64 * 1024 * 1024) -> bytes:
    if path.is_symlink():
        raise Error("insecure_file_path", f"refusing symlinked input file {path}", 400)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(str(path), flags)
    except FileNotFoundError:
        raise Error("file_not_found", f"file {path} does not exist", 404) from None
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise Error("insecure_file_path", f"refusing symlinked input file {path}", 400) from None
        raise
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise Error("insecure_file_path", f"input {path} must be a regular file", 400)
        if st.st_size > max_bytes:
            raise Error("payload_too_large", f"input {path} exceeds {max_bytes} byte limit", 413)
        chunks: list[bytes] = []
        total = 0
        while True:
            buf = os.read(fd, 1024 * 1024)
            if not buf:
                break
            total += len(buf)
            if total > max_bytes:
                raise Error("payload_too_large", f"input {path} exceeds {max_bytes} byte limit", 413)
            chunks.append(buf)
        return b"".join(chunks)
    finally:
        os.close(fd)


def _resolve_crypto_key_material(
    state: Path,
    passphrase_env: str | None,
    *,
    env_doc: dict | None = None,
) -> tuple[bytes | None, str | None]:
    if passphrase_env is not None:
        env_name = passphrase_env.strip()
        if not _ENV_VAR_NAME_RE.match(env_name):
            raise Error(
                "invalid_passphrase_env",
                "--passphrase-env must be an environment variable name, never a literal secret",
                400,
            )
        val = os.environ.get(env_name, "")
        if not val:
            raise Error("passphrase_required", f"environment variable {env_name} is unset or empty", 401)
        return None, val
    if env_doc is not None and env_doc.get("kdf") == "pbkdf2-hmac-sha256":
        raise Error(
            "passphrase_required",
            "envelope uses PBKDF2 passphrase derivation, pass --passphrase-env <ENVVAR>",
            401,
        )
    from .crypto import load_or_create_host_master_key
    return load_or_create_host_master_key(state), None


def _format_status_table(qs: dict, active_slices: list[dict]) -> str:
    entitlement = qs.get("entitlement") or {}
    tier = entitlement.get("tier", "open_vgpu_core")
    edition = qs.get("edition", "open_source_core")
    gpus = qs.get("gpus") or []
    lines = [
        f"open-vgpu status — edition: {edition} (tier: {tier})",
        f"State directory: {qs.get('state_dir', '')}",
        f"Detected GPUs: {len(gpus)}  |  Active software slices: {len(active_slices)}",
        "",
        "GPUs:",
    ]
    if not gpus:
        lines.append("  (no local NVIDIA GPUs detected via nvidia-smi)")
    else:
        lines.append("  IDX  NAME                          VRAM (USED/TOTAL)    UTIL   MIG")
        for g in gpus:
            vram = f"{g.get('memory_used_mb', 0)}/{g.get('memory_total_mb', 0)} MiB"
            lines.append(
                f"  {g.get('index', 0):<3}  {str(g.get('name', ''))[:28]:<28}  {vram:<19}  "
                f"{g.get('util_pct', 0):>3}%   {g.get('mig_mode', 'N/A')}"
            )
    lines.append("")
    lines.append("Active Software Slices:")
    if not active_slices:
        lines.append("  (no active software slices)")
    else:
        lines.append("  SLICE ID          NAME                  GPU  VRAM CAP    SM CAP  STATE")
        for s in active_slices:
            sm_val = s.get("sm_limit_pct")
            sm_txt = f"{sm_val}%" if sm_val is not None else "100%"
            lines.append(
                f"  {str(s.get('slice_id', '')):<16}  {str(s.get('name', ''))[:20]:<20}  "
                f"{s.get('gpu_index', 0):<3}  {str(s.get('mem_limit_mb', 0)) + ' MiB':<10}  "
                f"{sm_txt:<6}  {s.get('state', '')}"
            )
    return "\n".join(lines)


def _handle_fleet_link(
    state: Path,
    *,
    action: str,
    hub_url: str | None,
    token: str | None,
    name: str | None,
    node_id: str | None,
    watch: bool,
    interval: float,
    daemon: bool = False,
    allow_remote_exec: bool = False,
) -> int:
    from .fleet_link import (
        fleet_daemon_stop,
        fleet_install_service,
        fleet_link_start_daemon,
        fleet_link_status,
        fleet_link_sync,
        fleet_link_unlink,
        fleet_link_watch_loop,
    )
    remote_exec_arg: bool | None = True if allow_remote_exec else None
    if action == "unlink":
        res = fleet_link_unlink(state)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if action == "status":
        res = fleet_link_status(state)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if action == "stop":
        res = fleet_daemon_stop(state)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if interval <= 0:
        raise Error("invalid_request", "--interval must be positive", 400)
    if action == "install-service":
        res = fleet_install_service(
            state,
            hub_url=hub_url,
            token=token,
            name=name,
            node_id=node_id,
            interval=interval,
            allow_remote_exec=remote_exec_arg,
        )
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False), flush=True)
        return 0
    if daemon:
        res = fleet_link_start_daemon(
            state,
            hub_url=hub_url,
            token=token,
            name=name,
            node_id=node_id,
            interval=interval,
            allow_remote_exec=remote_exec_arg,
        )
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False), flush=True)
        return 0
    if watch:
        return fleet_link_watch_loop(
            state,
            hub_url=hub_url,
            token=token,
            name=name,
            node_id=node_id,
            interval=interval,
            allow_remote_exec=remote_exec_arg,
        )
    res = fleet_link_sync(
        state,
        hub_url=hub_url,
        token=token,
        name=name,
        node_id=node_id,
        allow_remote_exec=remote_exec_arg,
    )
    print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False), flush=True)
    return 0


def _telemetry_command_name(args) -> str:
    if args.command == "cloud":
        cloud_act = getattr(args, "cloud_action", None)
        if cloud_act == "license" and getattr(args, "license_action", None):
            return f"cloud.license.{args.license_action}"
        if cloud_act:
            return f"cloud.{cloud_act}"
    if args.command == "ui":
        ui_act = getattr(args, "ui_action", "console")
        if ui_act and ui_act != "console":
            return f"ui.{ui_act}"
        return "ui"
    for attr in ("slice_action", "mig_action", "share_action", "license_action", "connection_action", "telemetry_action", "crypto_action"):
        sub_val = getattr(args, attr, None)
        if sub_val:
            return f"{args.command}.{sub_val}"
    if args.command == "link":
        if getattr(args, "unlink", False) or getattr(args, "link_action", None) == "unlink":
            return "link.unlink"
        if getattr(args, "status", False) or getattr(args, "link_action", None) == "status":
            return "link.status"
        if getattr(args, "stop", False) or getattr(args, "link_action", None) == "stop":
            return "link.stop"
        if getattr(args, "link_action", None) == "install-service":
            return "link.install-service"
        return "link.sync"
    return str(args.command)


def _run_cli_command(args, state: Path) -> int:
    effective_cmd = args.cloud_action if args.command == "cloud" else args.command

    if effective_cmd == "telemetry":
        from .telemetry import set_telemetry_enabled, telemetry_status
        if args.telemetry_action == "status":
            res = telemetry_status(state)
        elif args.telemetry_action == "disable":
            res = set_telemetry_enabled(state, False)
        else:
            res = set_telemetry_enabled(state, True)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "link":
        if args.unlink or args.link_action == "unlink":
            action = "unlink"
        elif args.status or args.link_action == "status":
            action = "status"
        elif args.stop or args.link_action == "stop":
            action = "stop"
        elif args.link_action == "install-service":
            action = "install-service"
        else:
            action = "sync"
        return _handle_fleet_link(
            state,
            action=action,
            hub_url=args.hub_url,
            token=args.token,
            name=args.name,
            node_id=args.node_id,
            watch=args.watch,
            interval=args.interval,
            daemon=args.daemon,
            allow_remote_exec=args.allow_remote_exec,
        )
    if effective_cmd == "ui":
        ui_action = getattr(args, "ui_action", "console")
        if getattr(args, "stop", False):
            ui_action = "stop"
        if ui_action in {"link", "status", "unlink", "stop", "install-service"} or (
            ui_action == "console" and getattr(args, "daemon", False)
        ):
            resolved_ui_action = "sync" if ui_action in {"link", "console"} else ui_action
            return _handle_fleet_link(
                state,
                action=resolved_ui_action,
                hub_url=args.hub_url,
                token=args.token,
                name=args.name,
                node_id=args.node_id,
                watch=args.watch,
                interval=args.interval,
                daemon=args.daemon,
                allow_remote_exec=args.allow_remote_exec,
            )
        from .fleet_link import run_local_ui
        return run_local_ui(
            state,
            host=args.host,
            port=args.port,
            open_browser=args.open_browser,
            once=args.once,
            dump_json=args.dump_json,
            node_id=args.node_id,
            allow_remote=args.allow_remote,
        )
    if effective_cmd == "crypto":
        from .crypto import (
            atomic_write_0600,
            open_aead_envelope,
            seal_aead_envelope,
            seal_artifact_manifest,
            verify_artifact_manifest,
        )
        if args.crypto_action == "seal":
            in_p = Path(os.path.abspath(os.path.expanduser(args.in_path)))
            out_p = Path(os.path.abspath(os.path.expanduser(args.out_path)))
            raw_pt = _read_regular_bytes_nofollow(in_p)
            mk, pp = _resolve_crypto_key_material(state, args.passphrase_env)
            kdf_used = "pbkdf2-hmac-sha256" if pp is not None else "hkdf-sha256"
            env_doc = seal_aead_envelope(raw_pt, purpose=args.purpose, master_key=mk, passphrase=pp)
            atomic_write_0600(out_p, (json.dumps(env_doc, indent=2, sort_keys=True) + "\n").encode("utf-8"))
            res = {"ok": True, "action": "seal", "out": str(out_p), "purpose": args.purpose, "kdf": kdf_used}
        elif args.crypto_action == "open":
            in_p = Path(os.path.abspath(os.path.expanduser(args.in_path)))
            out_p = Path(os.path.abspath(os.path.expanduser(args.out_path)))
            try:
                env_doc = json.loads(_read_regular_bytes_nofollow(in_p).decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise Error("invalid_envelope", f"corrupt envelope JSON in {in_p}: {exc}", 400) from None
            if not isinstance(env_doc, dict):
                raise Error("invalid_envelope", "envelope must be a JSON object", 400)
            mk, pp = _resolve_crypto_key_material(state, args.passphrase_env, env_doc=env_doc)
            pt = open_aead_envelope(env_doc, expected_purpose=args.purpose, master_key=mk, passphrase=pp)
            atomic_write_0600(out_p, pt)
            res = {"ok": True, "action": "open", "out": str(out_p), "purpose": args.purpose, "bytes": int(len(pt))}
        elif args.crypto_action == "seal-checkpoint":
            dir_p = Path(os.path.abspath(os.path.expanduser(args.dir_path)))
            out_p = Path(os.path.abspath(os.path.expanduser(args.out_path)))
            mk, pp = _resolve_crypto_key_material(state, args.passphrase_env)
            kdf_used = "pbkdf2-hmac-sha256" if pp is not None else "hkdf-sha256"
            seal_doc = seal_artifact_manifest(dir_p, master_key=mk, passphrase=pp, purpose=args.purpose)
            atomic_write_0600(out_p, (json.dumps(seal_doc, indent=2, sort_keys=True) + "\n").encode("utf-8"))
            res = {
                "ok": True,
                "action": "seal-checkpoint",
                "dir": str(dir_p),
                "out": str(out_p),
                "purpose": args.purpose,
                "kdf": kdf_used,
            }
        else:
            dir_p = Path(os.path.abspath(os.path.expanduser(args.dir_path)))
            seal_p = Path(os.path.abspath(os.path.expanduser(args.seal_path)))
            try:
                seal_doc = json.loads(_read_regular_bytes_nofollow(seal_p).decode("utf-8"))
            except (UnicodeDecodeError, ValueError) as exc:
                raise Error("invalid_envelope", f"corrupt checkpoint seal JSON in {seal_p}: {exc}", 400) from None
            if not isinstance(seal_doc, dict):
                raise Error("invalid_envelope", "checkpoint seal must be a JSON object", 400)
            mk, pp = _resolve_crypto_key_material(state, args.passphrase_env, env_doc=seal_doc)
            ver_out = verify_artifact_manifest(dir_p, seal_doc, master_key=mk, passphrase=pp, purpose=args.purpose)
            res = {
                "ok": True,
                "verified": bool(ver_out["verified"]),
                "directory": str(ver_out["directory"]),
                "file_count": int(ver_out["file_count"]),
                "total_bytes": int(ver_out["total_bytes"]),
                "purpose": str(ver_out["purpose"]),
            }
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "doctor" or (effective_cmd == "status" and getattr(args, "doctor", False)):
        from .diagnostics import inspect_daemon
        result = inspect_daemon(port=args.port, token_path=args.local_token_file or state / "local.token")
        print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
        return 0 if result["ok"] else 1
    if effective_cmd == "status" and getattr(args, "table", False) and not getattr(args, "json_output", False):
        from .simple import quickstart
        from .vgpu_oss import OpenVGPUManager
        qs = quickstart(state)
        active_slices = OpenVGPUManager(state).list_slices(active_only=True)
        print(_format_status_table(qs, active_slices))
        return 0
    if effective_cmd == "quickstart":
        from .simple import quickstart
        print(json.dumps(quickstart(state), indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd in {"security-audit", "audit"}:
        from .audit_report import (
            enrich_audit_report_with_executive_models,
            load_fleet_snapshot_nofollow,
            render_executive_audit_html,
            write_executive_audit_html,
        )
        from .security_audit import format_security_audit_report, run_security_audit
        if getattr(args, "gpus", None) is not None and args.gpus < 1:
            raise Error("invalid_request", "--gpus must be >= 1", 400)
        raw_state = Path(os.path.abspath(os.path.expanduser(args.state_dir)))
        shim_p = Path(os.path.abspath(os.path.expanduser(args.shim_path))) if args.shim_path else None
        manifest_p = Path(os.path.abspath(os.path.expanduser(args.manifest))) if args.manifest else None
        fleet_snap = None
        if getattr(args, "fleet_json", None):
            fleet_p = Path(os.path.abspath(os.path.expanduser(args.fleet_json)))
            fleet_snap = load_fleet_snapshot_nofollow(fleet_p)
        report = run_security_audit(state_dir=raw_state, shim_path=shim_p, manifest_path=manifest_p)
        enrich_audit_report_with_executive_models(
            report,
            state_dir=raw_state,
            cloud_profile=getattr(args, "cloud", "multicloud"),
            pricing_term=getattr(args, "pricing_term", "1yr-committed"),
            gpu_model=getattr(args, "gpu_model", "h100"),
            gpu_count_override=getattr(args, "gpus", None),
            avg_vram_pct=getattr(args, "avg_vram_pct", 22.0),
            avg_sm_pct=getattr(args, "avg_sm_pct", 18.0),
            fleet_snapshot=fleet_snap,
        )
        html_written: Path | None = None
        if getattr(args, "html_output", None):
            html_written = write_executive_audit_html(
                Path(args.html_output),
                render_executive_audit_html(report),
            )
            report["html_report_path"] = str(html_written)
        if args.json_output:
            print(json.dumps(report, indent=2, sort_keys=True, allow_nan=False))
        else:
            out_txt = format_security_audit_report(report)
            if html_written is not None:
                out_txt += f"\n  [HTML] executive CFO + CISO shock report written to {html_written}"
            print(out_txt)
        if args.strict:
            return 0 if report["strict_ok"] else 1
        return 0 if report["ok"] else 1
    if effective_cmd in {"run", "exec"}:
        from .vgpu_oss import OpenVGPUManager, load_node_control, parse_mem_mb, parse_sm_pct
        mgr = OpenVGPUManager(state)
        raw_mem = args.mem
        if raw_mem is None or str(raw_mem).strip().lower() == "auto":
            ctrl_mem = load_node_control(state).get("default_mem_mb")
            if isinstance(ctrl_mem, int) and not isinstance(ctrl_mem, bool) and ctrl_mem >= 256:
                mem_mb = int(ctrl_mem)
            else:
                raise Error(
                    "invalid_request",
                    "provide -m/--mem (e.g. -m 16g) or link to a Fleet Console with a synced default VRAM policy",
                    400,
                )
        else:
            mem_mb = parse_mem_mb(raw_mem, gpu_total_mb=args.gpu_total_mb, gpu_index=args.gpu)
        sm_pct = parse_sm_pct(args.sm)
        cmd = args.slice_cmd[1:] if args.slice_cmd[:1] == ["--"] else args.slice_cmd
        return mgr.run_in_slice(
            gpu_index=args.gpu,
            mem_limit_mb=mem_mb,
            command=cmd,
            gpu_total_mb=args.gpu_total_mb,
            sm_limit_pct=sm_pct,
            name=args.name,
            owner=args.owner,
            policy=args.policy,
            force=args.force,
        )
    if effective_cmd == "slice":
        from .vgpu_oss import OpenVGPUManager, load_node_control, parse_mem_mb, parse_sm_pct
        if args.slice_action == "cdi":
            from .cdi import build_cdi_spec, generate_equal_slices, write_cdi_spec
            if args.slices < 1 or args.slices > 16:
                raise Error("invalid_request", "--slices must be between 1 and 16", 400)
            total_mb = args.total_mb if args.total_mb is not None else OpenVGPUManager.query_gpu_mem_mb(args.gpu)
            slices = generate_equal_slices(
                gpu_index=args.gpu,
                total_vram_mb=total_mb,
                count=args.slices,
                lib_host_path=args.shim,
            )
            res = build_cdi_spec(slices)
            if args.output:
                out_path = Path(os.path.abspath(os.path.expanduser(args.output)))
                write_cdi_spec(slices, out_path)
            print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
            return 0
        mgr = OpenVGPUManager(state)
        if args.slice_action == "create":
            raw_mem = args.mem
            if raw_mem is None or str(raw_mem).strip().lower() == "auto":
                ctrl_mem = load_node_control(state).get("default_mem_mb")
                if isinstance(ctrl_mem, int) and not isinstance(ctrl_mem, bool) and ctrl_mem >= 256:
                    mem_mb = int(ctrl_mem)
                else:
                    raise Error(
                        "invalid_request",
                        "provide -m/--mem (e.g. -m 16g) or link to a Fleet Console with a synced default VRAM policy",
                        400,
                    )
            else:
                mem_mb = parse_mem_mb(raw_mem, gpu_total_mb=args.gpu_total_mb, gpu_index=args.gpu)
            sm_pct = parse_sm_pct(getattr(args, "sm", None))
            res = mgr.create(
                gpu_index=args.gpu,
                mem_limit_mb=mem_mb,
                name=args.name,
                gpu_total_mb=args.gpu_total_mb,
                sm_limit_pct=sm_pct,
                owner=args.owner,
                policy=args.policy,
                force=args.force,
            )
        elif args.slice_action == "list":
            res = {"slices": mgr.list_slices(active_only=args.active)}
        elif args.slice_action == "stop":
            res = mgr.stop(args.slice_id)
        elif args.slice_action == "exec-reserved":
            cmd = args.slice_cmd[1:] if args.slice_cmd[:1] == ["--"] else args.slice_cmd
            return mgr.exec_reserved_slice(slice_id=args.slice_id, command=cmd)
        else:
            raw_mem = args.mem
            if raw_mem is None or str(raw_mem).strip().lower() == "auto":
                ctrl_mem = load_node_control(state).get("default_mem_mb")
                if isinstance(ctrl_mem, int) and not isinstance(ctrl_mem, bool) and ctrl_mem >= 256:
                    mem_mb = int(ctrl_mem)
                else:
                    raise Error(
                        "invalid_request",
                        "provide -m/--mem (e.g. -m 16g) or link to a Fleet Console with a synced default VRAM policy",
                        400,
                    )
            else:
                mem_mb = parse_mem_mb(raw_mem, gpu_total_mb=args.gpu_total_mb, gpu_index=args.gpu)
            sm_pct = parse_sm_pct(getattr(args, "sm", None))
            cmd = args.slice_cmd[1:] if args.slice_cmd[:1] == ["--"] else args.slice_cmd
            return mgr.run_in_slice(
                gpu_index=args.gpu,
                mem_limit_mb=mem_mb,
                command=cmd,
                gpu_total_mb=args.gpu_total_mb,
                sm_limit_pct=sm_pct,
                name=getattr(args, "name", ""),
                owner=getattr(args, "owner", None),
                policy=getattr(args, "policy", ""),
                force=getattr(args, "force", False),
            )
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "connect":
        from .extension import prepare_connect
        res = prepare_connect(state, enrollment_token=args.token, platform_url=args.platform_url, share_idle=args.share_idle)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "login":
        from .platform_jobs import PlatformClient
        res = PlatformClient(state).login(api_key=args.api_key, api_url=args.api_url, namespace=args.namespace)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "submit":
        from .platform_jobs import PlatformClient
        cmd = args.job_cmd[1:] if args.job_cmd[:1] == ["--"] else args.job_cmd
        res = PlatformClient(state).submit_job(
            name=args.name, image=args.image, command=cmd, gpu_type=args.gpu,
            gpu_count=args.count, interruptible=args.interruptible, dry_run=args.dry_run,
        )
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "jobs":
        from .platform_jobs import PlatformClient
        print(json.dumps(PlatformClient(state).list_jobs(), indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "share":
        from .platform_jobs import PlatformClient
        client = PlatformClient(state)
        if args.share_action == "on":
            res = client.share_on(enrollment_token=args.token, platform_url=args.platform_url)
        elif args.share_action == "off":
            res = client.share_off()
        else:
            res = client.share_status()
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if effective_cmd == "license":
        from .license import DEFAULT_SYSTEM_LICENSE_PATH, activate_enterprise_license, resolve_entitlement, verify_enterprise_license
        from .simple import _basic_gpu_summary
        if args.license_action == "status":
            res = resolve_entitlement(state, gpu_count=len(_basic_gpu_summary()))
        else:
            raw_tok = args.token if args.token else Path(args.file).read_text(encoding="utf-8")
            if args.license_action == "verify":
                res = verify_enterprise_license(raw_tok, gpu_count=args.gpu_count)
            else:
                dest = DEFAULT_SYSTEM_LICENSE_PATH if args.system else None
                res = activate_enterprise_license(state, raw_tok, dest_path=dest)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    bridge_token = token_file(args.bridge_token_file) if getattr(args, "bridge_token_file", None) else None
    if effective_cmd == "serve" and (bridge_token or args.allocation_authority == "standalone") and os.geteuid() != 0:
        raise Error("bridge_owner_required", "production allocation/bridge listeners must run as root", 403)
    service = Service(Store(state / "authority.sqlite3"),
                      NvidiaDockerBackend(allocation_authority=args.allocation_authority, enable_trusted_mps=args.enable_trusted_mps),
                      bridge_enabled=bridge_token is not None or
                          effective_cmd == "connection" and args.connection_action == "disconnect")
    request_key = getattr(args, "request_key", None) or str(uuid.uuid4())
    if effective_cmd in {"inventory", "status", "reconcile"}:
        result = getattr(service, effective_cmd.replace("-", "_"))()
    elif effective_cmd == "mig":
        from .simple import mig_list, mig_reset, mig_split
        if args.mig_action == "list":
            result = mig_list(service, gpu_selector=args.gpu)
        elif args.mig_action == "split":
            profiles = [p.strip() for p in args.profiles.split(",") if p.strip()]
            result = mig_split(service, gpu_selector=args.gpu, profiles=profiles)
        else:
            result = mig_reset(service, gpu_selector=args.gpu)
    elif effective_cmd == "train":
        from .simple import run_local_train
        targs = tuple(args.train_args[1:] if args.train_args[:1] == ["--"] else args.train_args)
        result = run_local_train(
            service,
            gpu_selector=args.gpu,
            image=args.image,
            code_directory=args.code,
            script=args.script,
            output_directory=args.outputs,
            data_directory=args.data,
            arguments=targs,
            ttl_seconds=args.ttl,
        )
    elif effective_cmd == "serve-model":
        from .simple import run_local_serve
        result = run_local_serve(
            service,
            gpu_selector=args.gpu,
            engine=args.engine,
            model_directory=args.model_dir,
            host_port=args.port,
            memory_fraction=args.memory_fraction,
            served_model=args.served_model,
            max_model_length=args.max_model_len,
            ttl_seconds=args.ttl,
        )
    elif effective_cmd == "reserve":
        host_resources = None
        if any(v is not None for v in (args.cpu_millis, args.memory_bytes, args.scratch_bytes)):
            if any(v is None for v in (args.cpu_millis, args.memory_bytes, args.scratch_bytes)):
                raise Error("invalid_request", "host budget requires CPU, memory and scratch values together", 400)
            host_resources = {"cpu_millis": args.cpu_millis, "memory_bytes": args.memory_bytes, "scratch_bytes": args.scratch_bytes}
        result = service.reserve(resources=args.resource, mode=args.mode,
                                 expires_at=time.time() + args.ttl_seconds, request_key=request_key,
                                 required_privacy=args.required_privacy, host_resources=host_resources)
    elif effective_cmd == "start":
        workload = json.load(sys.stdin) if args.workload == "-" else json.loads(Path(args.workload).read_text())
        result = service.start(args.lease_id, generation=args.generation, request_key=request_key, workload=workload)
    elif effective_cmd == "configure":
        result = service.configure(args.lease_id, generation=args.generation, request_key=request_key,
                                   plan=json.loads(Path(args.plan).read_text()))
    elif effective_cmd in {"drain", "release", "recover", "adopt-partitions"}:
        result = getattr(service, effective_cmd.replace("-", "_"))(args.lease_id, generation=args.generation, request_key=request_key)
    elif effective_cmd == "native-return":
        if args.allocation_authority != "standalone":
            raise Error("observe_only", "native return requires standalone allocation authority", 403)
        from .handback import Handback
        result = Handback(service, state).run(args.lease_id, generation=args.generation,
                                             request_key=request_key, api_key_name=args.api_key_name, recover=args.recover,
                                             recovery_token_file=args.recovery_token_file,
                                             recovery_api_key_name=args.recovery_api_key_name)
    elif effective_cmd == "native-handoff":
        result = service.native_handoff(args.lease_id, generation=args.generation, request_key=request_key,
                                        provisioner_reference=args.provisioner_reference)
    elif effective_cmd == "connection":
        from .connection import Connection
        connection = Connection(service, state)
        parameters = {}
        if args.connection_action in {"review", "connect"}:
            parameters = {field: getattr(args, field) for field in
                          ("platform_url", "namespace", "pool", "node", "token_file", "node_identity_file")}
        if args.connection_action == "connect":
            if args.participation == "enabled" and not bridge_token:
                raise Error("bridge_disabled", "enabled participation requires --bridge-token-file", 403)
            parameters.update(participation=args.participation, available_until=args.available_until, accept_terms_digest=args.accept_terms_digest,
                              required_compensation=args.required_compensation, terminal_native_return=args.terminal_native_return,
                              allowed_images=None if args.allow_qualified_jobs else (args.allow_image or ()))
        result = getattr(connection, args.connection_action)(**parameters)
    else:
        from .crypto import ensure_secure_dir
        ensure_secure_dir(state, mode=0o700, error_code="insecure_state_dir")
        lock_p = state / "daemon.lock"
        if lock_p.is_symlink():
            raise Error("insecure_lock_path", f"refusing symlinked daemon lock {lock_p}", 503)
        lock_flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        try:
            lock_fd = os.open(str(lock_p), lock_flags, 0o600)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise Error("insecure_lock_path", f"refusing symlinked daemon lock {lock_p}", 503) from None
            raise
        if not stat.S_ISREG(os.fstat(lock_fd).st_mode):
            os.close(lock_fd)
            raise Error("insecure_lock_path", f"daemon lock {lock_p} must be a regular file", 503)
        os.fchmod(lock_fd, 0o600)
        daemon_file = os.fdopen(lock_fd, "r+", encoding="utf-8")
        try:
            fcntl.flock(daemon_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            daemon_file.close()
            raise Error("daemon_running", "another daemon already owns this state directory") from None
        server = bridge_server = bridge_thread = local_server = local_thread = None
        try:
            local_path = Path(args.local_token_file) if args.local_token_file else state / "local.token"
            local_token = token_file(local_path, create=True)
            if bridge_token and hmac.compare_digest(local_token, bridge_token):
                raise Error("shared_token", "bridge and local API credentials must differ", 400)
            server = Server(("127.0.0.1", args.port), service, local_token)
            if os.geteuid() == 0:
                local_server = LocalUnixServer(args.local_socket, service, local_token)
                local_server.stop_event = server.stop_event
                local_thread = threading.Thread(target=local_server.serve_forever, daemon=True)
                local_thread.start()
            if bridge_token:
                from .connection import Connection
                bridge_server = BridgeUnixServer(args.bridge_socket, service, bridge_token)
                bridge_server.stop_event = server.stop_event
                connection = Connection(service, state)
                service.bridge_health_error = "connection_verification_pending"
                bridge_thread = threading.Thread(target=bridge_server.serve_forever, daemon=True)
                bridge_thread.start()
                threading.Thread(target=connection_worker, args=(server, connection), daemon=True).start()
            threading.Thread(target=server.maintain, daemon=True).start()
            print(json.dumps({"listening": f"http://127.0.0.1:{server.server_port}",
                              "bridge_url": "unix://" + str(bridge_server.path) if bridge_server else None,
                              "local_api_url": "unix://" + str(local_server.path) if local_server else None,
                              "local_token_file": str(local_path), "bridge_enabled": bridge_server is not None}), flush=True)
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if server:
                server.stop_event.set()
            if bridge_server:
                if bridge_thread:
                    bridge_server.shutdown()
                    bridge_thread.join()
                bridge_server.server_close()
            if local_server:
                if local_thread:
                    local_server.shutdown()
                    local_thread.join()
                local_server.server_close()
            if server:
                server.server_close()
            daemon_file.close()
        return 0
    print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
    return 0


def main(argv=None):
    root = parser()
    effective_argv = list(sys.argv[1:] if argv is None else argv)
    if not effective_argv or effective_argv in (["--help"], ["-h"]):
        root.print_help()
        return 0
    args = root.parse_args(argv)
    if args.command == "daemon":
        daemon_cmd = list(args.daemon_args)
        if daemon_cmd[:1] == ["--"]:
            daemon_cmd = daemon_cmd[1:]
        if not daemon_cmd or daemon_cmd in (["--help"], ["-h"]):
            print(_format_daemon_directory(), end="")
            return 0
        if daemon_cmd[0] == "daemon":
            print(json.dumps({"error": {"code": "invalid_request", "message": "nested daemon command is not valid"}}), file=sys.stderr)
            return 1
        forwarded = ["--state-dir", args.state_dir, "--allocation-authority", args.allocation_authority]
        if args.enable_trusted_mps:
            forwarded.append("--enable-trusted-mps")
        forwarded.extend(daemon_cmd)
        args = root.parse_args(forwarded)
    raw_state = Path(os.path.abspath(os.path.expanduser(args.state_dir)))
    state = raw_state if raw_state.is_symlink() else (raw_state.parent.resolve() / raw_state.name)
    cmd_name = _telemetry_command_name(args)
    try:
        return _run_cli_command(args, state)
    except (Error, ValueError, OSError) as exc:
        error = exc.as_dict() if isinstance(exc, Error) else {"error": {"code": "local_failure", "message": str(exc)}}
        print(json.dumps(error), file=sys.stderr)
        return 1
    finally:
        if cmd_name != "telemetry.disable":
            from .telemetry import maybe_send_telemetry_ping
            maybe_send_telemetry_ping(cmd_name, state_dir=state)


if __name__ == "__main__":
    raise SystemExit(main())
