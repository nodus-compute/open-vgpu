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
from .service import Service
from .store import Store
from .privacy import REQUIREMENTS


def parser():
    p = argparse.ArgumentParser(prog="open-vgpu")
    p.add_argument("--version", action="version", version=__version__)
    p.add_argument("--state-dir", default=str(Path.home() / ".local/state/open-vgpu"))
    p.add_argument("--allocation-authority", choices=["observe", "standalone", "kubernetes"], default="observe",
                   help="standalone explicitly makes this service allocation owner; observe is read-only")
    p.add_argument("--enable-trusted-mps", action="store_true", help="allow cooperative MPS pools (no tenant isolation)")
    sub = p.add_subparsers(dest="command", required=True)
    for command in ("inventory", "status", "reconcile"):
        sub.add_parser(command)
    doctor = sub.add_parser("doctor", help="read live daemon health and capacity without changing state")
    doctor.add_argument("--port", type=int, default=7441)
    doctor.add_argument("--local-token-file", help="daemon's local read token; defaults to STATE_DIR/local.token")

    sub.add_parser("quickstart", help="inspect local GPUs, OSS status, and optional Nodus Fabric runtime")

    sec_p = sub.add_parser("security-audit", help="audit shim integrity, loader hygiene, permissions, K8s posture, and isolation boundaries")
    sec_p.add_argument("--json", action="store_true", dest="json_output", help="emit machine-readable JSON audit report")
    sec_p.add_argument("--strict", action="store_true", help="exit non-zero on WARN as well as FAIL")
    sec_p.add_argument("--shim-path", default=None, help="explicit path to libopenvgpu.so to inspect")
    sec_p.add_argument("--manifest", default=None, help="optional Kubernetes YAML or JSON manifest to audit")

    mig_p = sub.add_parser("mig", help="one-command hardware MIG partitioning")
    mig_sub = mig_p.add_subparsers(dest="mig_action", required=True)
    mig_sp = mig_sub.add_parser("split", help="split a MIG-capable GPU into hardware partitions")
    mig_sp.add_argument("--gpu", default="0", help="GPU index or GPU-... UUID")
    mig_sp.add_argument("--profiles", required=True, help="comma-separated MIG profiles, e.g. 3g.20gb,3g.20gb")
    mig_rs = mig_sub.add_parser("reset", help="disable MIG and restore whole-GPU mode")
    mig_rs.add_argument("--gpu", default="0", help="GPU index or GPU-... UUID")

    sl_p = sub.add_parser("slice", help="software fractional vGPU memory slicing on any NVIDIA GPU (libopenvgpu.so)")
    sl_sub = sl_p.add_subparsers(dest="slice_action", required=True)
    sl_c = sl_sub.add_parser("create", help="reserve a software vGPU memory slice")
    sl_c.add_argument("--gpu", type=int, default=0)
    sl_c.add_argument("--mem", required=True, help="VRAM cap, e.g. 12g, 8192m")
    sl_c.add_argument("--name", default="")
    sl_c.add_argument("--gpu-total-mb", type=int, default=None)
    sl_l = sl_sub.add_parser("list", help="list software vGPU slices")
    sl_l.add_argument("--active", action="store_true")
    sl_s = sl_sub.add_parser("stop", help="release a software vGPU slice")
    sl_s.add_argument("slice_id")
    sl_r = sl_sub.add_parser("run", help="run any command inside a hard-fenced software vGPU slice")
    sl_r.add_argument("--gpu", type=int, default=0)
    sl_r.add_argument("--mem", required=True, help="VRAM cap, e.g. 12g, 8192m")
    sl_r.add_argument("--gpu-total-mb", type=int, default=None)
    sl_r.add_argument("slice_cmd", nargs=argparse.REMAINDER, help="command to run after --")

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
    conn_p.add_argument("--token", required=True, help="BYOC enrollment token (nodus_et_...) from console.nodus-compute.ai")
    conn_p.add_argument("--platform-url", default="https://api.nodus-compute.ai")
    conn_p.add_argument("--share-idle", action="store_true", help="enable encrypted idle-capacity monetization")

    login_p = sub.add_parser("login", help="save a Nodus API key so you can submit overflow jobs to Nodus Cloud")
    login_p.add_argument("--api-key", required=True)
    login_p.add_argument("--api-url", default="https://api.nodus-compute.ai")
    login_p.add_argument("--namespace", default="default")

    sub_p = sub.add_parser("submit", help="submit a training or inference job directly to Nodus Cloud")
    sub_p.add_argument("--name", required=True, help="job name")
    sub_p.add_argument("--image", required=True, help="container image")
    sub_p.add_argument("--gpu", default="a100", help="target accelerator class (e.g. a100, h100, l40s)")
    sub_p.add_argument("--count", type=int, default=1, help="number of GPUs")
    sub_p.add_argument("--interruptible", action="store_true", help="opt into cheaper interruptible idle capacity")
    sub_p.add_argument("--dry-run", action="store_true", help="print job manifest without submitting")
    sub_p.add_argument("job_cmd", nargs=argparse.REMAINDER, help="command to run after --")

    sub.add_parser("jobs", help="list jobs submitted to Nodus Cloud")

    share_p = sub.add_parser("share", help="one-command toggle to route Nodus demand onto your idle GPUs")
    share_sub = share_p.add_subparsers(dest="share_action", required=True)
    sh_on = share_sub.add_parser("on", help="enable idle-capacity demand routing (installs/activates Nodus Fabric)")
    sh_on.add_argument("--token", default=None, help="BYOC enrollment token (nodus_et_...) on first enable")
    sh_on.add_argument("--platform-url", default="https://api.nodus-compute.ai")
    share_sub.add_parser("off", help="pause idle-capacity sharing (keep GPUs 100%% local)")
    share_sub.add_parser("status", help="show idle-sharing and Nodus Fabric status")

    lic_p = sub.add_parser("license", help="inspect Model A tier or activate an offline Nodus Fabric Enterprise license")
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
            lp.add_argument("--system", action="store_true", help="install system-wide at /etc/nodus/enterprise-license.key")

    tel_p = sub.add_parser("telemetry", help="inspect or configure transparent zero-PII opt-out usage telemetry")
    tel_sub = tel_p.add_subparsers(dest="telemetry_action", required=True)
    tel_sub.add_parser("status", help="show telemetry status, opt-out env vars, and sample anonymous payload")
    tel_sub.add_parser("enable", help="enable anonymous opt-out telemetry in <state_dir>/telemetry.json")
    tel_sub.add_parser("disable", help="disable anonymous telemetry in <state_dir>/telemetry.json")

    link_p = sub.add_parser("link", help="sync local fractional-GPU telemetry to a live shareable fleet dashboard")
    link_p.add_argument("link_action", nargs="?", choices=["sync", "status", "unlink"], default="sync",
                        help="link action (default: register if needed and sync)")
    link_p.add_argument("--hub-url", default=None, help="fleet hub URL (default: $OPEN_VGPU_HUB_URL or https://vgpu.nodus-compute.ai)")
    link_p.add_argument("--token", default=None, help="existing fleet write token (ovgpu_wt_...) to join multiple nodes into one fleet")
    link_p.add_argument("--name", default=None, help="fleet name on initial creation")
    link_p.add_argument("--node-id", default=None, help="optional override for hostname")
    link_p.add_argument("--watch", action="store_true", help="continuous sync loop")
    link_p.add_argument("--interval", type=float, default=10.0, help="sync interval in seconds for --watch (default: 10)")
    link_p.add_argument("--status", action="store_true", help="print saved link status without network mutation")
    link_p.add_argument("--unlink", action="store_true", help="remove local saved fleet_link.json")

    ui_p = sub.add_parser("ui", help="launch standalone local fractional-GPU silicon console on loopback")
    ui_p.add_argument("--host", default="127.0.0.1", help="loopback bind address (default: 127.0.0.1)")
    ui_p.add_argument("--port", type=int, default=8484, help="listen port (default: 8484)")
    ui_p.add_argument("--open", action="store_true", dest="open_browser", help="open local console in browser")
    ui_p.add_argument("--once", action="store_true", help="handle a single HTTP request and exit")
    ui_p.add_argument("--dump-json", action="store_true", help="print /v1/local-fleet JSON snapshot and exit")
    ui_p.add_argument("--node-id", default=None, help="optional override for hostname")
    ui_p.add_argument("--allow-remote", action="store_true", help="explicitly permit binding local UI to a non-loopback address")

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
            q.add_argument("--recovery-token-file", help="private file for a temporary same-org recovery key; it must also be retired")
            q.add_argument("--recovery-api-key-name", help="exact temporary recovery key name")
        if command == "start":
            q.add_argument("--workload", required=True, help="JSON file, or - for stdin")
        if command == "configure":
            q.add_argument("--plan", required=True, help="MIG JSON plan file")
        if command == "native-handoff":
            q.add_argument("--provisioner-reference", required=True, help="sticky local-only intent; native return is unsupported")
    server = sub.add_parser("serve")
    server.add_argument("--port", type=int, default=7441)
    server.add_argument("--local-token-file")
    server.add_argument("--bridge-token-file")
    server.add_argument("--bridge-socket", default="/run/open-vgpu/bridge.sock")
    server.add_argument("--local-socket", default="/run/open-vgpu/local.sock")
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


def _telemetry_command_name(args) -> str:
    for attr in ("slice_action", "mig_action", "share_action", "license_action", "connection_action", "telemetry_action", "crypto_action"):
        sub_val = getattr(args, attr, None)
        if sub_val:
            return f"{args.command}.{sub_val}"
    if args.command == "link":
        if getattr(args, "unlink", False) or getattr(args, "link_action", None) == "unlink":
            return "link.unlink"
        if getattr(args, "status", False) or getattr(args, "link_action", None) == "status":
            return "link.status"
        return "link.sync"
    return str(args.command)


def _run_cli_command(args, state: Path) -> int:
    if args.command == "telemetry":
        from .telemetry import set_telemetry_enabled, telemetry_status
        if args.telemetry_action == "status":
            res = telemetry_status(state)
        elif args.telemetry_action == "disable":
            res = set_telemetry_enabled(state, False)
        else:
            res = set_telemetry_enabled(state, True)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "link":
        from .fleet_link import fleet_link_status, fleet_link_sync, fleet_link_unlink
        if args.unlink or args.link_action == "unlink":
            res = fleet_link_unlink(state)
            print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
            return 0
        if args.status or args.link_action == "status":
            res = fleet_link_status(state)
            print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
            return 0
        if args.interval <= 0:
            raise Error("invalid_request", "--interval must be positive", 400)
        res = fleet_link_sync(state, hub_url=args.hub_url, token=args.token, name=args.name, node_id=args.node_id)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False), flush=True)
        if args.watch:
            try:
                while True:
                    time.sleep(args.interval)
                    res = fleet_link_sync(state, hub_url=args.hub_url, token=None, name=args.name, node_id=args.node_id)
                    print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False), flush=True)
            except KeyboardInterrupt:
                pass
        return 0
    if args.command == "ui":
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
    if args.command == "crypto":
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
    if args.command == "doctor":
        from .diagnostics import inspect_daemon
        result = inspect_daemon(port=args.port, token_path=args.local_token_file or state / "local.token")
        print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
        return 0 if result["ok"] else 1
    if args.command == "quickstart":
        from .simple import quickstart
        print(json.dumps(quickstart(state), indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "security-audit":
        from .security_audit import format_security_audit_report, run_security_audit
        raw_state = Path(os.path.abspath(os.path.expanduser(args.state_dir)))
        shim_p = Path(os.path.abspath(os.path.expanduser(args.shim_path))) if args.shim_path else None
        manifest_p = Path(os.path.abspath(os.path.expanduser(args.manifest))) if args.manifest else None
        report = run_security_audit(state_dir=raw_state, shim_path=shim_p, manifest_path=manifest_p)
        if args.json_output:
            print(json.dumps(report, indent=2, sort_keys=True, allow_nan=False))
        else:
            print(format_security_audit_report(report))
        if args.strict:
            return 0 if report["strict_ok"] else 1
        return 0 if report["ok"] else 1
    if args.command == "slice":
        from .vgpu_oss import OpenVGPUManager, parse_mem_mb
        mgr = OpenVGPUManager(state)
        if args.slice_action == "create":
            res = mgr.create(gpu_index=args.gpu, mem_limit_mb=parse_mem_mb(args.mem), name=args.name, gpu_total_mb=args.gpu_total_mb)
        elif args.slice_action == "list":
            res = {"slices": mgr.list_slices(active_only=args.active)}
        elif args.slice_action == "stop":
            res = mgr.stop(args.slice_id)
        else:
            cmd = args.slice_cmd[1:] if args.slice_cmd[:1] == ["--"] else args.slice_cmd
            return mgr.run_in_slice(gpu_index=args.gpu, mem_limit_mb=parse_mem_mb(args.mem), command=cmd, gpu_total_mb=args.gpu_total_mb)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "connect":
        from .extension import prepare_connect
        res = prepare_connect(state, enrollment_token=args.token, platform_url=args.platform_url, share_idle=args.share_idle)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "login":
        from .platform_jobs import PlatformClient
        res = PlatformClient(state).login(api_key=args.api_key, api_url=args.api_url, namespace=args.namespace)
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "submit":
        from .platform_jobs import PlatformClient
        cmd = args.job_cmd[1:] if args.job_cmd[:1] == ["--"] else args.job_cmd
        res = PlatformClient(state).submit_job(
            name=args.name, image=args.image, command=cmd, gpu_type=args.gpu,
            gpu_count=args.count, interruptible=args.interruptible, dry_run=args.dry_run,
        )
        print(json.dumps(res, indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "jobs":
        from .platform_jobs import PlatformClient
        print(json.dumps(PlatformClient(state).list_jobs(), indent=2, sort_keys=True, allow_nan=False))
        return 0
    if args.command == "share":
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
    if args.command == "license":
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
    if args.command == "serve" and (bridge_token or args.allocation_authority == "standalone") and os.geteuid() != 0:
        raise Error("bridge_owner_required", "production allocation/bridge listeners must run as root", 403)
    service = Service(Store(state / "authority.sqlite3"),
                      NvidiaDockerBackend(allocation_authority=args.allocation_authority, enable_trusted_mps=args.enable_trusted_mps),
                      bridge_enabled=bridge_token is not None or
                          args.command == "connection" and args.connection_action == "disconnect")
    request_key = getattr(args, "request_key", None) or str(uuid.uuid4())
    if args.command in {"inventory", "status", "reconcile"}:
        result = getattr(service, args.command.replace("-", "_"))()
    elif args.command == "mig":
        from .simple import mig_reset, mig_split
        if args.mig_action == "split":
            profiles = [p.strip() for p in args.profiles.split(",") if p.strip()]
            result = mig_split(service, gpu_selector=args.gpu, profiles=profiles)
        else:
            result = mig_reset(service, gpu_selector=args.gpu)
    elif args.command == "train":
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
    elif args.command == "serve-model":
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
    elif args.command == "reserve":
        host_resources = None
        if any(v is not None for v in (args.cpu_millis,args.memory_bytes,args.scratch_bytes)):
            if any(v is None for v in (args.cpu_millis,args.memory_bytes,args.scratch_bytes)):
                raise Error("invalid_request", "host budget requires CPU, memory and scratch values together", 400)
            host_resources = {"cpu_millis":args.cpu_millis,"memory_bytes":args.memory_bytes,"scratch_bytes":args.scratch_bytes}
        result = service.reserve(resources=args.resource, mode=args.mode,
                                 expires_at=time.time() + args.ttl_seconds, request_key=request_key,
                                 required_privacy=args.required_privacy, host_resources=host_resources)
    elif args.command == "start":
        workload = json.load(sys.stdin) if args.workload == "-" else json.loads(Path(args.workload).read_text())
        result = service.start(args.lease_id, generation=args.generation, request_key=request_key, workload=workload)
    elif args.command == "configure":
        result = service.configure(args.lease_id, generation=args.generation, request_key=request_key,
                                   plan=json.loads(Path(args.plan).read_text()))
    elif args.command in {"drain", "release", "recover", "adopt-partitions"}:
        result = getattr(service, args.command.replace("-", "_"))(args.lease_id, generation=args.generation, request_key=request_key)
    elif args.command == "native-return":
        if args.allocation_authority != "standalone":
            raise Error("observe_only", "native return requires standalone allocation authority", 403)
        from .handback import Handback
        result = Handback(service, state).run(args.lease_id, generation=args.generation,
                                             request_key=request_key, api_key_name=args.api_key_name, recover=args.recover,
                                             recovery_token_file=args.recovery_token_file,
                                             recovery_api_key_name=args.recovery_api_key_name)
    elif args.command == "native-handoff":
        result = service.native_handoff(args.lease_id, generation=args.generation, request_key=request_key,
                                        provisioner_reference=args.provisioner_reference)
    elif args.command == "connection":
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
    args = parser().parse_args(argv)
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
