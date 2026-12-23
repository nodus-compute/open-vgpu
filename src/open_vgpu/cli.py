"""Local commands do not contact the Nodus platform."""
from __future__ import annotations

import argparse
import fcntl
import hmac
import json
import os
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


def main(argv=None):
    args = parser().parse_args(argv)
    state = Path(args.state_dir).expanduser().resolve()
    try:
        if args.command == "doctor":
            from .diagnostics import inspect_daemon
            result = inspect_daemon(port=args.port, token_path=args.local_token_file or state / "local.token")
            print(json.dumps(result, indent=2, sort_keys=True, allow_nan=False))
            return 0 if result["ok"] else 1
        if args.command == "quickstart":
            from .simple import quickstart
            print(json.dumps(quickstart(state), indent=2, sort_keys=True, allow_nan=False))
            return 0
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
            daemon_file = open(state / "daemon.lock", "a")
            try:
                fcntl.flock(daemon_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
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
    except (Error, ValueError, OSError) as exc:
        error = exc.as_dict() if isinstance(exc, Error) else {"error": {"code": "local_failure", "message": str(exc)}}
        print(json.dumps(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
