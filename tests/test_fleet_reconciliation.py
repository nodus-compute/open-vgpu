"""End-to-end verification for Workstream 2:
  1. v0.5.0 version bump, OPEN_VGPU_STATE_DIR default, dashboard command fix, and /opt shim lookup.
  2. tools/install.py bootstrap on pre-mounted Kubernetes DirectoryOrCreate lib directories.
  3. 17,424-byte shared.shm live VRAM + OOM denial reader and dead-PID zombie slice reaper.
  4. Bidirectional Fleet Hub control-plane reconciliation (cordon gate, desired_workloads, desired_stops).
  5. Resilient watch loop, background daemon lifecycle (link --daemon/status/stop), and install-service.
"""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import signal
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

import open_vgpu
from open_vgpu import vgpu_oss
from open_vgpu.cli import main as cli_main
from open_vgpu.dashboard import HTML as DASHBOARD_HTML
from open_vgpu.errors import Error
from open_vgpu.fleet_link import (
    collect_local_fleet_node,
    fleet_daemon_status,
    fleet_daemon_stop,
    fleet_install_service,
    fleet_link_status,
    fleet_link_sync,
    fleet_link_watch_loop,
    load_fleet_link,
)
from open_vgpu.telemetry import OPT_OUT_ENV_VARS, reset_telemetry_guard
from open_vgpu.vgpu_oss import (
    MAX_STOPPED_SLICE_RECORDS,
    SHREG_HEADER_BYTES,
    SHREG_MAGIC,
    SHREG_NSLOT,
    SHREG_SLOT_BYTES,
    SHREG_TOTAL_BYTES,
    OpenVGPUManager,
    ensure_open_shim,
    load_node_control,
    read_shared_shm_stats,
)

ROOT = Path(__file__).resolve().parents[1]


def _write_shreg_image(
    path: Path,
    *,
    oom_denials: int = 0,
    slots: list[tuple[int, int, dict[int, int]]] | None = None,
    magic: int = SHREG_MAGIC,
    nslot: int = SHREG_NSLOT,
) -> Path:
    buf = bytearray(SHREG_TOTAL_BYTES)
    struct.pack_into("<IIQ", buf, 0, magic, nslot, oom_denials)
    for idx, (pid, slot_denials, per_dev_bytes) in enumerate(slots or []):
        if idx >= SHREG_NSLOT:
            break
        off = SHREG_HEADER_BYTES + idx * SHREG_SLOT_BYTES
        struct.pack_into("<ii", buf, off, int(pid), int(slot_denials))
        used_arr = [int(per_dev_bytes.get(d, 0)) for d in range(16)]
        struct.pack_into("<16Q", buf, off + 8, *used_arr)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(bytes(buf))
    return path


class _ControlPlaneFleetHub:
    """Programmable local Fleet Hub supporting bidirectional sync directives and fault injection."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.register_calls: list[dict[str, Any]] = []
        self.view_key_calls: list[dict[str, Any]] = []
        self.sync_calls: list[dict[str, Any]] = []
        self.fleets_by_token: dict[str, dict[str, Any]] = {}
        self.schedulable = "active"
        self.label = "rack-01"
        self.default_policy = "hard_cap"
        self.policy: dict[str, Any] | None = None
        self.desired_workloads: list[dict[str, Any]] = []
        self.desired_stops: list[Any] = []
        self.fail_next_sync_count = 0

        hub = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args: Any) -> None:
                return

            def _reply(self, code: int, body: dict[str, Any]) -> None:
                raw = json.dumps(body).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                auth = self.headers.get("Authorization", "")
                base_url = hub.base_url

                with hub.lock:
                    if self.path == "/api/v1/fleet/register":
                        hub.register_calls.append(payload)
                        idx = len(hub.register_calls)
                        fleet_id = f"flt_cp_{idx:03d}"
                        wt = f"ovgpu_wt_cp_{idx:03d}_abcdef123456"
                        op = f"ovgpu_op_cp_{idx:03d}_555555aaaa"
                        vk = f"ovgpu_vk_cp_{idx:03d}_987654fedcba"
                        dash = f"{base_url}/fleet#key={vk}"
                        op_url = f"{base_url}/fleet#key={op}"
                        hub.fleets_by_token[wt] = {
                            "fleet_id": fleet_id,
                            "write_token": wt,
                            "operator_key": op,
                            "view_key": vk,
                            "dashboard_url": dash,
                            "operator_url": op_url,
                            "nodes": {},
                        }
                        self._reply(
                            200,
                            {
                                "ok": True,
                                "fleet_id": fleet_id,
                                "write_token": wt,
                                "operator_key": op,
                                "view_key": vk,
                                "dashboard_url": dash,
                                "operator_url": op_url,
                            },
                        )
                        return

                    if not auth.startswith("Bearer "):
                        self._reply(401, {"error": "missing bearer token"})
                        return
                    tok = auth.removeprefix("Bearer ").strip()
                    fleet = hub.fleets_by_token.get(tok)
                    if fleet is None:
                        self._reply(403, {"error": "invalid write token"})
                        return

                    if self.path == "/api/v1/fleet/view-key":
                        hub.view_key_calls.append({"token": tok, "body": payload})
                        self._reply(
                            200,
                            {
                                "ok": True,
                                "fleet_id": fleet["fleet_id"],
                                "operator_key": fleet["operator_key"],
                                "view_key": fleet["view_key"],
                                "dashboard_url": fleet["dashboard_url"],
                                "operator_url": fleet["operator_url"],
                            },
                        )
                        return

                    if self.path == "/api/v1/fleet/sync":
                        if hub.fail_next_sync_count > 0:
                            hub.fail_next_sync_count -= 1
                            self._reply(500, {"error": "transient control plane error"})
                            return
                        hub.sync_calls.append({"token": tok, "node": payload})
                        fleet["nodes"][payload["node_id"]] = payload
                        sync_reply: dict[str, Any] = {
                            "ok": True,
                            "fleet_id": fleet["fleet_id"],
                            "node_id": payload["node_id"],
                            "nodes_in_fleet": len(fleet["nodes"]),
                            "schedulable": hub.schedulable,
                            "label": hub.label,
                            "default_policy": hub.default_policy,
                            "desired_workloads": list(hub.desired_workloads),
                            "desired_stops": list(hub.desired_stops),
                        }
                        if hub.policy is not None:
                            sync_reply["policy"] = dict(hub.policy)
                        self._reply(200, sync_reply)
                        return

                self._reply(404, {"error": "unknown route"})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


class TestFleetReconciliationAndDaemon(unittest.TestCase):
    def setUp(self) -> None:
        reset_telemetry_guard()
        self._env_keys = (
            *OPT_OUT_ENV_VARS,
            "OPEN_VGPU_CONFIG_DIR",
            "OPEN_VGPU_STATE_DIR",
            "OPEN_VGPU_HUB_URL",
            "OPEN_VGPU_WRITE_TOKEN",
            "OPEN_VGPU_FLEET_TOKEN",
            "OPEN_VGPU_ALLOW_REMOTE_EXEC",
            "OPEN_VGPU_OWNER",
            "OPEN_VGPU_SHIM_PATH",
            "OPEN_VGPU_REBUILD_SHIM",
        )
        self._saved_env = {k: os.environ.get(k) for k in self._env_keys}
        for k in self._env_keys:
            os.environ.pop(k, None)
        os.environ["OPEN_VGPU_NO_ANALYTICS"] = "1"
        self._tmp_cfg = tempfile.TemporaryDirectory()
        os.environ["OPEN_VGPU_CONFIG_DIR"] = self._tmp_cfg.name

    def tearDown(self) -> None:
        reset_telemetry_guard()
        for k, val in self._saved_env.items():
            if val is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = val
        self._tmp_cfg.cleanup()

    def _run_cli_json(self, argv: list[str], *, expect_rc: int = 0) -> dict[str, Any]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = cli_main(argv)
        self.assertEqual(rc, expect_rc, f"CLI rc={rc}, stdout={out.getvalue()!r}, stderr={err.getvalue()!r}")
        blob = out.getvalue() if expect_rc == 0 else err.getvalue()
        return json.loads(blob)

    def test_01_version_state_dir_env_dashboard_cmd_and_shim_opt_priority(self) -> None:
        self.assertEqual(open_vgpu.__version__, "0.5.0")
        pyproject_txt = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
        self.assertIn('version = "0.5.0"', pyproject_txt)

        self.assertIn('data-cmd="open-vgpu link"', DASHBOARD_HTML)
        self.assertNotIn('data-cmd="open-vgpu share link"', DASHBOARD_HTML)
        self.assertIn("open-vgpu v0.5.0", DASHBOARD_HTML)

        with tempfile.TemporaryDirectory() as td:
            env_state = Path(td) / "env-default-state"
            with mock.patch.dict(os.environ, {"OPEN_VGPU_STATE_DIR": str(env_state)}):
                created = self._run_cli_json(
                    ["slice", "create", "-g", "0", "-m", "4g", "--name", "from-env", "--gpu-total-mb", "24576"]
                )
                self.assertTrue((env_state / "slices" / "ledger.json").is_file())
                listed = self._run_cli_json(["slice", "list", "--active"])
                self.assertEqual([s["slice_id"] for s in listed["slices"]], [created["slice_id"]])

            fake_opt = Path(td) / "opt-lib" / "libopenvgpu.so"
            fake_opt.parent.mkdir(parents=True)
            fake_opt.write_bytes(b"prebuilt-opt-shim")
            build_out = Path(td) / "runtime-bin"

            with mock.patch.object(vgpu_oss, "DEFAULT_OPT_SHIM_PATH", fake_opt), mock.patch(
                "subprocess.run", side_effect=AssertionError("must not recompile when /opt shim exists")
            ):
                resolved = ensure_open_shim(build_out)
                self.assertEqual(resolved, fake_opt)

            # Symlink at DEFAULT_OPT_SHIM_PATH must never be trusted
            sym_opt = Path(td) / "opt-lib" / "symlink.so"
            sym_opt.symlink_to(fake_opt)
            fake_src = Path(td) / "shim-src"
            fake_src.mkdir()
            (fake_src / "openvgpu.c").write_text("int x = 1;\n", encoding="utf-8")
            (fake_src / "build.sh").write_text('cp "$(dirname "$0")/openvgpu.c" "$1/libopenvgpu.so"\n', encoding="utf-8")
            with mock.patch.object(vgpu_oss, "DEFAULT_OPT_SHIM_PATH", sym_opt), mock.patch.object(
                vgpu_oss, "_shim_src_dir", return_value=fake_src
            ):
                built = ensure_open_shim(build_out)
                self.assertEqual(built, build_out / "libopenvgpu.so")

            # OPEN_VGPU_REBUILD_SHIM=1 forces local build even when regular /opt shim exists
            rebuild_out = Path(td) / "rebuild-bin"
            with mock.patch.object(vgpu_oss, "DEFAULT_OPT_SHIM_PATH", fake_opt), mock.patch.object(
                vgpu_oss, "_shim_src_dir", return_value=fake_src
            ), mock.patch.dict(os.environ, {"OPEN_VGPU_REBUILD_SHIM": "1"}):
                rebuilt = ensure_open_shim(rebuild_out)
                self.assertEqual(rebuilt, rebuild_out / "libopenvgpu.so")

            # Custom OPEN_VGPU_SHIM_PATH overrides everything and rejects symlinks
            custom_so = Path(td) / "custom.so"
            custom_so.write_bytes(b"custom-shim")
            with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(custom_so)}):
                self.assertEqual(ensure_open_shim(build_out), custom_so)
            with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(sym_opt)}):
                with self.assertRaises(Error) as ctx_sym:
                    ensure_open_shim(build_out)
                self.assertEqual(ctx_sym.exception.code, "insecure_shim_path")

    def test_02_installer_initialize_prefix_allows_premounted_lib_and_rejects_foreign_trees(self) -> None:
        spec = importlib.util.spec_from_file_location("ovgpu_installer", ROOT / "tools" / "install.py")
        assert spec is not None and spec.loader is not None
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)

        # Case 1: Pre-existing prefix with empty lib directory (Kubernetes DirectoryOrCreate mount)
        with tempfile.TemporaryDirectory() as td:
            prefix = Path(td) / "opt-open-vgpu"
            lib_dir = prefix / "lib"
            lib_dir.mkdir(parents=True)
            orig_lib_inode = lib_dir.stat().st_ino
            manifest = installer.initialize_prefix(prefix, Path(td) / "state")
            self.assertEqual(manifest["product"], "open-vgpu")
            self.assertTrue((prefix / "installation.json").is_file())
            self.assertEqual(lib_dir.stat().st_ino, orig_lib_inode)
            self.assertEqual(prefix.stat().st_mode & 0o777, 0o755)

        # Case 2: Pre-existing prefix with lib/libopenvgpu.so already mounted
        with tempfile.TemporaryDirectory() as td:
            prefix = Path(td) / "opt-with-shim"
            shim_file = prefix / "lib" / "libopenvgpu.so"
            shim_file.parent.mkdir(parents=True)
            shim_file.write_bytes(b"\x7fELF-prebuilt")
            installer.initialize_prefix(prefix, Path(td) / "state")
            self.assertTrue((prefix / "installation.json").is_file())
            self.assertEqual(shim_file.read_bytes(), b"\x7fELF-prebuilt")

        # Case 3: Foreign files or symlinked lib must still be refused
        with tempfile.TemporaryDirectory() as td:
            foreign_prefix = Path(td) / "foreign-opt"
            (foreign_prefix / "bin").mkdir(parents=True)
            (foreign_prefix / "bin" / "other").write_text("foreign", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "empty dedicated prefix"):
                installer.initialize_prefix(foreign_prefix, Path(td) / "state")

            foreign_in_lib = Path(td) / "foreign-lib"
            (foreign_in_lib / "lib").mkdir(parents=True)
            (foreign_in_lib / "lib" / "unexpected.so").write_bytes(b"bad")
            with self.assertRaisesRegex(RuntimeError, "empty dedicated prefix"):
                installer.initialize_prefix(foreign_in_lib, Path(td) / "state")

            sym_lib_prefix = Path(td) / "sym-lib"
            sym_lib_prefix.mkdir()
            target_dir = Path(td) / "outside"
            target_dir.mkdir()
            (sym_lib_prefix / "lib").symlink_to(target_dir)
            with self.assertRaisesRegex(RuntimeError, "empty dedicated prefix"):
                installer.initialize_prefix(sym_lib_prefix, Path(td) / "state")

    def test_03_shared_shm_binary_parsing_idle_zero_and_compute_apps_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            mgr = OpenVGPUManager(st)
            s_active = mgr.create(gpu_index=0, mem_limit_mb=16384, name="vllm-worker", gpu_total_mb=81920)
            s_idle = mgr.create(gpu_index=0, mem_limit_mb=8192, name="idle-notebook", gpu_total_mb=81920)

            shm_path = Path(s_active["shared_path"])
            gib = 1024 * 1024 * 1024
            mib = 1024 * 1024
            _write_shreg_image(
                shm_path,
                oom_denials=7,
                slots=[
                    (os.getpid(), 2, {0: 2 * gib + 512 * mib, 1: 512 * mib}),
                    (99999991, 4, {0: 32 * gib}),
                ],
            )
            stats = read_shared_shm_stats(shm_path)
            self.assertTrue(stats["valid"])
            self.assertEqual(stats["oom_denials"], 7)
            self.assertEqual(stats["mem_used_mb"], 3072)
            self.assertEqual(stats["live_pids"], [os.getpid()])

            node = collect_local_fleet_node(st, node_id="shm-node", gpu_probe=lambda: "")
            by_id = {s["slice_id"]: s for s in node["slices"]}
            self.assertEqual(by_id[s_active["slice_id"]]["mem_used_mb"], 3072)
            self.assertEqual(by_id[s_active["slice_id"]]["used_mb"], 3072)
            self.assertEqual(by_id[s_active["slice_id"]]["oom_denials"], 7)
            # Idle slice must report 0 MiB used, never mem_limit_mb (8192)
            self.assertEqual(by_id[s_idle["slice_id"]]["mem_used_mb"], 0)
            self.assertEqual(by_id[s_idle["slice_id"]]["used_mb"], 0)
            self.assertEqual(node["denials"], 7)

            # Verify nvidia-smi compute-apps fallback when shared.shm has 0 bytes for a live PID
            mgr._mark_slice_running(s_idle["slice_id"], pid=os.getpid(), command=["python3", "unwrapped.py"])
            node_fb = collect_local_fleet_node(
                st,
                node_id="shm-node",
                gpu_probe=lambda: "",
                compute_apps_probe=lambda: f"{os.getpid()}, 1536\n",
            )
            by_id_fb = {s["slice_id"]: s for s in node_fb["slices"]}
            self.assertEqual(by_id_fb[s_idle["slice_id"]]["mem_used_mb"], 1536)
            self.assertEqual(by_id_fb[s_idle["slice_id"]]["state"], "running")

    def test_04_live_running_pid_tracking_dead_pid_reaper_and_monotonic_denials_archival(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            fake_shim = st / "fake_libopenvgpu.so"
            fake_shim.write_bytes(b"shim")
            mgr = OpenVGPUManager(st)

            # 1. Verify run_in_slice transitions ledger record to state="running" with live PID
            ready_file = st / "running.ready"
            release_file = st / "running.release"
            hold_script = st / "hold.py"
            hold_script.write_text(
                "import os, pathlib, sys, time\n"
                "pathlib.Path(sys.argv[1]).write_text(str(os.getpid()))\n"
                "while not pathlib.Path(sys.argv[2]).exists():\n"
                "    time.sleep(0.02)\n",
                encoding="utf-8",
            )
            rc_holder: list[int] = []

            def _runner() -> None:
                with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(fake_shim)}):
                    rc_holder.append(
                        mgr.run_in_slice(
                            gpu_index=0,
                            mem_limit_mb=4096,
                            gpu_total_mb=24576,
                            sm_limit_pct=50,
                            name="live-proc",
                            owner="team/train",
                            policy="hard_cap",
                            command=[sys.executable, str(hold_script), str(ready_file), str(release_file)],
                        )
                    )

            t = threading.Thread(target=_runner, daemon=True)
            t.start()
            deadline = time.monotonic() + 10.0
            while not ready_file.is_file() and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertTrue(ready_file.is_file())
            child_pid = int(ready_file.read_text(encoding="utf-8").strip())

            active_now = mgr.list_slices(active_only=True)
            self.assertEqual(len(active_now), 1)
            self.assertEqual(active_now[0]["state"], "running")
            self.assertEqual(active_now[0]["pid"], child_pid)
            self.assertEqual(active_now[0]["owner"], "team/train")
            self.assertIn("hold.py", active_now[0]["command"])
            self.assertIsInstance(active_now[0]["started_at"], float)

            # Write 3 OOM denials into its shared.shm before letting it finish normally
            _write_shreg_image(Path(active_now[0]["shared_path"]), oom_denials=3)
            release_file.write_text("done", encoding="utf-8")
            t.join(timeout=10.0)
            self.assertEqual(rc_holder, [0])
            self.assertEqual(mgr.committed_mb(0), 0)
            self.assertFalse(Path(active_now[0]["shared_path"]).exists())
            self.assertEqual(mgr.total_oom_denials(), 3)

            # 2. Simulate SIGKILL crash leaving state="running" with dead PID in ledger
            crashed = mgr.create(gpu_index=0, mem_limit_mb=8192, name="crashed-job", gpu_total_mb=24576)
            sleeper = subprocess.Popen([sys.executable, "-c", "import time\ntime.sleep(60)\n"])
            try:
                mgr._mark_slice_running(crashed["slice_id"], pid=sleeper.pid, command=["python3", "boom.py"])
                _write_shreg_image(
                    Path(crashed["shared_path"]),
                    oom_denials=5,
                    slots=[(sleeper.pid, 5, {0: 1024 * 1024 * 512})],
                )
                sleeper.kill()
                sleeper.wait(timeout=5)
            finally:
                if sleeper.poll() is None:
                    sleeper.kill()
                    sleeper.wait(timeout=5)

            # Automatic zombie reaping inside committed_mb() and list_slices()
            self.assertEqual(mgr.committed_mb(0), 0)
            self.assertEqual(mgr.list_slices(active_only=True), [])
            self.assertFalse(Path(crashed["shared_path"]).exists())
            all_recs = {r["slice_id"]: r for r in mgr.list_slices(active_only=False)}
            self.assertEqual(all_recs[crashed["slice_id"]]["state"], "stopped")
            self.assertEqual(all_recs[crashed["slice_id"]]["stop_reason"], "process_exited")
            self.assertEqual(all_recs[crashed["slice_id"]]["oom_denials"], 5)
            self.assertEqual(mgr.total_oom_denials(), 8)

            # 3. Prune >128 stopped slices while preserving monotonic node total denials
            for idx in range(MAX_STOPPED_SLICE_RECORDS + 10):
                extra = mgr.create(gpu_index=0, mem_limit_mb=1024, name=f"ephemeral-{idx}", gpu_total_mb=24576)
                if idx < 4:
                    _write_shreg_image(Path(extra["shared_path"]), oom_denials=2)
                mgr.stop(extra["slice_id"])

            remaining_stopped = [r for r in mgr.list_slices(active_only=False) if r["state"] == "stopped"]
            self.assertLessEqual(len(remaining_stopped), MAX_STOPPED_SLICE_RECORDS)
            self.assertGreater(mgr.read_archived_oom_denials(), 0)
            self.assertEqual(os.stat(st / "oom_denials_archived.json").st_mode & 0o777, 0o600)
            self.assertEqual(mgr.total_oom_denials(), 8 + 4 * 2)
            snap = collect_local_fleet_node(st, node_id="reap-host", gpu_probe=lambda: "")
            self.assertEqual(snap["denials"], 16)

    def test_05_sm_compute_pct_owner_policy_env_tokens_and_operator_url_sync(self) -> None:
        hub = _ControlPlaneFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td_a, tempfile.TemporaryDirectory() as td_b, tempfile.TemporaryDirectory() as td_c:
                self._run_cli_json(
                    [
                        "--state-dir",
                        td_a,
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "12g",
                        "--sm",
                        "40%",
                        "--owner",
                        "team/vision",
                        "--policy",
                        "soft_warn",
                        "--name",
                        "vision-infer",
                        "--gpu-total-mb",
                        "81920",
                    ]
                )
                self._run_cli_json(
                    [
                        "--state-dir",
                        td_a,
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "16g",
                        "--sm",
                        "35%",
                        "--owner",
                        "team/llm",
                        "--policy",
                        "hard_cap",
                        "--name",
                        "llm-batch",
                        "--gpu-total-mb",
                        "81920",
                    ]
                )
                res_a = self._run_cli_json(
                    ["--state-dir", td_a, "link", "--hub-url", hub.base_url, "--node-id", "node-a"]
                )
                self.assertIn("#key=ovgpu_op_cp_001_", res_a["operator_url"])
                self.assertIn("#key=ovgpu_vk_cp_001_", res_a["dashboard_url"])
                raw_disk = (Path(td_a) / "fleet_link.json").read_text(encoding="utf-8")
                self.assertNotIn("ovgpu_op_", raw_disk)
                self.assertNotIn("ovgpu_wt_", raw_disk)

                synced_node = hub.sync_calls[-1]["node"]
                self.assertEqual(synced_node["gpus"][0]["compute_reserved_pct"], 75)
                slices_by_name = {s["name"]: s for s in synced_node["slices"]}
                self.assertEqual(slices_by_name["vision-infer"]["compute_pct"], 40)
                self.assertEqual(slices_by_name["vision-infer"]["owner"], "team/vision")
                self.assertEqual(slices_by_name["vision-infer"]["policy"], "soft_warn")
                self.assertEqual(slices_by_name["llm-batch"]["compute_pct"], 35)
                self.assertEqual(slices_by_name["llm-batch"]["owner"], "team/llm")

                wt = load_fleet_link(Path(td_a))["write_token"]  # type: ignore[index]

                # Join node-b via OPEN_VGPU_WRITE_TOKEN env var
                with mock.patch.dict(os.environ, {"OPEN_VGPU_WRITE_TOKEN": wt}):
                    res_b = self._run_cli_json(
                        ["--state-dir", td_b, "link", "--hub-url", hub.base_url, "--node-id", "node-b"]
                    )
                self.assertEqual(res_b["fleet_id"], res_a["fleet_id"])
                self.assertEqual(res_b["operator_url"], res_a["operator_url"])

                # Join node-c via OPEN_VGPU_FLEET_TOKEN env var
                with mock.patch.dict(os.environ, {"OPEN_VGPU_FLEET_TOKEN": wt}):
                    res_c = self._run_cli_json(
                        ["--state-dir", td_c, "link", "--hub-url", hub.base_url, "--node-id", "node-c"]
                    )
                self.assertEqual(res_c["fleet_id"], res_a["fleet_id"])
                self.assertEqual(set(hub.fleets_by_token[wt]["nodes"].keys()), {"node-a", "node-b", "node-c"})
        finally:
            hub.close()

    def test_06_cordon_and_draining_gate_with_force_and_console_bypass(self) -> None:
        hub = _ControlPlaneFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                st = Path(td)
                fake_shim = st / "fake_shim.so"
                fake_shim.write_bytes(b"shim")
                hub.schedulable = "cordoned"
                hub.label = "maint-rack"
                sync_res = fleet_link_sync(st, hub_url=hub.base_url, node_id="cordon-node", gpu_probe=lambda: "")
                self.assertEqual(sync_res["schedulable"], "cordoned")
                self.assertEqual(os.stat(st / "node_control.json").st_mode & 0o777, 0o600)
                self.assertEqual(load_node_control(st)["schedulable"], "cordoned")

                # Local CLI slice create is blocked with 409 node_cordoned
                err_create = self._run_cli_json(
                    ["--state-dir", td, "slice", "create", "-g", "0", "-m", "4g", "--gpu-total-mb", "24576"],
                    expect_rc=1,
                )
                self.assertEqual(err_create["error"]["code"], "node_cordoned")
                self.assertIn("--force", err_create["error"]["message"])

                # Local CLI run is also blocked without --force
                with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(fake_shim)}):
                    err_run = self._run_cli_json(
                        [
                            "--state-dir",
                            td,
                            "run",
                            "-g",
                            "0",
                            "-m",
                            "4g",
                            "--gpu-total-mb",
                            "24576",
                            "--",
                            sys.executable,
                            "-c",
                            "pass",
                        ],
                        expect_rc=1,
                    )
                self.assertEqual(err_run["error"]["code"], "node_cordoned")

                # --force bypasses the cordon gate
                forced = self._run_cli_json(
                    [
                        "--state-dir",
                        td,
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "4g",
                        "--force",
                        "--gpu-total-mb",
                        "24576",
                    ]
                )
                self.assertEqual(forced["state"], "reserved")

                # Draining also enforces the gate
                hub.schedulable = "draining"
                fleet_link_sync(st, hub_url=hub.base_url, node_id="cordon-node", gpu_probe=lambda: "")
                err_drain = self._run_cli_json(
                    ["--state-dir", td, "slice", "create", "-g", "0", "-m", "4g", "--gpu-total-mb", "24576"],
                    expect_rc=1,
                )
                self.assertEqual(err_drain["error"]["code"], "node_cordoned")

                # Uncordoning in hub restores normal local slice creation
                hub.schedulable = "active"
                fleet_link_sync(st, hub_url=hub.base_url, node_id="cordon-node", gpu_probe=lambda: "")
                unblocked = self._run_cli_json(
                    ["--state-dir", td, "slice", "create", "-g", "0", "-m", "4g", "--gpu-total-mb", "24576"]
                )
                self.assertEqual(unblocked["state"], "reserved")
        finally:
            hub.close()

    def test_07_bidirectional_desired_workloads_remote_exec_desired_stops_and_orphan_cleanup(self) -> None:
        hub = _ControlPlaneFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                st = Path(td)
                fake_shim = st / "fake_libopenvgpu.so"
                fake_shim.write_bytes(b"shim")
                mgr = OpenVGPUManager(st)
                local_cli_slice = mgr.create(
                    gpu_index=0, mem_limit_mb=4096, name="keep-local", gpu_total_mb=81920, owner="cli/user"
                )

                env_dump = st / "remote_exec_env.json"
                done_dump = st / "oneshot_done.txt"
                worker_script = st / "remote_worker.py"
                worker_script.write_text(
                    "import json\n"
                    "import os\n"
                    "import pathlib\n"
                    "import sys\n"
                    "import time\n"
                    "keys = ('LD_PRELOAD', 'VGPU_MEM_LIMIT_MB', 'VGPU_SHARED', 'VGPU_SM_LIMIT', 'CUDA_VISIBLE_DEVICES')\n"
                    "payload = {k: os.environ.get(k) for k in keys}\n"
                    "payload['pid'] = os.getpid()\n"
                    "pathlib.Path(sys.argv[1]).write_text(json.dumps(payload))\n"
                    "time.sleep(60)\n",
                    encoding="utf-8",
                )
                oneshot_script = st / "oneshot_worker.py"
                oneshot_script.write_text(
                    "import pathlib\n"
                    "import sys\n"
                    "pathlib.Path(sys.argv[1]).write_text('ok')\n",
                    encoding="utf-8",
                )

                hub.desired_workloads = [
                    {
                        "workload_id": "wl-unassigned",
                        "node_id": "",
                        "name": "unassigned-job",
                        "gpu_index": 0,
                        "mem_limit_mb": 8192,
                    },
                    {
                        "workload_id": "wl-other-node",
                        "node_id": "node-99",
                        "name": "other-node-job",
                        "gpu_index": 0,
                        "mem_limit_mb": 8192,
                    },
                    {
                        "workload_id": "wl-reserve-01",
                        "node_id": "node-01",
                        "name": "console-reserved",
                        "gpu_index": 0,
                        "mem_limit_mb": 12288,
                        "compute_pct": 30,
                        "owner": "console/alice",
                        "policy": "hard_cap",
                        "command": f"{sys.executable} {oneshot_script} {done_dump}",
                    },
                ]

                # 1. Default allow_remote_exec=False reserves capacity for node-01 only without running command
                res1 = fleet_link_sync(
                    st,
                    hub_url=hub.base_url,
                    node_id="node-01",
                    allow_remote_exec=False,
                    gpu_probe=lambda: "0, GPU-0000, NVIDIA H100 80GB HBM3, 81920, 1024, 5, 42, 120.0\n",
                )
                self.assertEqual(res1["active_slices"], 2)
                self.assertFalse(done_dump.exists())
                # Immediate follow-up sync posted updated slice inventory back to hub within the same call
                self.assertEqual(len(hub.sync_calls), 2)
                reported_ids = {s["slice_id"] for s in hub.sync_calls[-1]["node"]["slices"]}
                self.assertEqual(reported_ids, {local_cli_slice["slice_id"], "wl-reserve-01"})

                # 2. Schedule executable workload + one-shot workload with allow_remote_exec=True
                hub.desired_workloads.extend(
                    [
                        {
                            "workload_id": "wl-exec-long",
                            "node_id": "node-01",
                            "name": "vllm-remote",
                            "gpu_index": 0,
                            "mem_limit_mb": 16384,
                            "compute_pct": 45,
                            "owner": "console/ops",
                            "policy": "hard_cap",
                            "command": f'"{sys.executable}" "{worker_script}" "{env_dump}"',
                        },
                        {
                            "workload_id": "wl-exec-oneshot",
                            "node_id": "node-01",
                            "name": " short-eval",
                            "gpu_index": 0,
                            "mem_limit_mb": 4096,
                            "compute_pct": 20,
                            "owner": "console/eval",
                            "policy": "hard_cap",
                            "command": f'"{sys.executable}" "{oneshot_script}" "{done_dump}"',
                        },
                    ]
                )
                with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(fake_shim)}):
                    fleet_link_sync(
                        st,
                        hub_url=hub.base_url,
                        node_id="node-01",
                        allow_remote_exec=True,
                        gpu_probe=lambda: "0, GPU-0000, NVIDIA H100 80GB HBM3, 81920, 1024, 5, 42, 120.0\n",
                    )

                deadline = time.monotonic() + 10.0
                while (not env_dump.is_file() or not done_dump.is_file()) and time.monotonic() < deadline:
                    time.sleep(0.05)
                self.assertTrue(env_dump.is_file())
                self.assertTrue(done_dump.is_file())
                captured_env = json.loads(env_dump.read_text(encoding="utf-8"))
                self.assertEqual(captured_env["LD_PRELOAD"], str(fake_shim))
                self.assertEqual(captured_env["VGPU_MEM_LIMIT_MB"], "16384")
                self.assertEqual(captured_env["VGPU_SM_LIMIT"], "45")
                self.assertEqual(captured_env["CUDA_VISIBLE_DEVICES"], "0")
                long_pid = int(captured_env["pid"])

                # Wait for oneshot to finish and confirm re-sync does NOT endlessly re-run completed workload
                wait_stop = time.monotonic() + 10.0
                while time.monotonic() < wait_stop:
                    recs_map = {r["slice_id"]: r for r in mgr.list_slices(active_only=False)}
                    if recs_map.get("wl-exec-oneshot", {}).get("state") == "stopped":
                        break
                    time.sleep(0.05)
                done_dump.unlink()
                with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(fake_shim)}):
                    fleet_link_sync(
                        st,
                        hub_url=hub.base_url,
                        node_id="node-01",
                        allow_remote_exec=True,
                        gpu_probe=lambda: "0, GPU-0000, NVIDIA H100 80GB HBM3, 81920, 1024, 5, 42, 120.0\n",
                    )
                time.sleep(0.2)
                self.assertFalse(done_dump.exists())
                # Long-running worker PID is still the exact original child (no duplicate spawn)
                active_map = {r["slice_id"]: r for r in mgr.list_slices(active_only=True)}
                self.assertEqual(active_map["wl-exec-long"]["pid"], long_pid)
                self.assertEqual(active_map["wl-exec-long"]["state"], "running")

                # 3. desired_stops terminates wl-exec-long gracefully and releases its slice
                hub.desired_stops = ["wl-exec-long"]
                hub.desired_workloads = [w for w in hub.desired_workloads if w["workload_id"] != "wl-exec-long"]
                fleet_link_sync(
                    st,
                    hub_url=hub.base_url,
                    node_id="node-01",
                    allow_remote_exec=True,
                    gpu_probe=lambda: "0, GPU-0000, NVIDIA H100 80GB HBM3, 81920, 1024, 5, 42, 120.0\n",
                )
                with self.assertRaises(ProcessLookupError):
                    os.kill(long_pid, 0)
                active_after_stop = {r["slice_id"] for r in mgr.list_slices(active_only=True)}
                self.assertNotIn("wl-exec-long", active_after_stop)
                self.assertIn("wl-reserve-01", active_after_stop)
                self.assertIn(local_cli_slice["slice_id"], active_after_stop)

                # 4. Clearing desired_workloads releases orphan console slices while keeping local CLI slices
                hub.desired_stops = []
                hub.desired_workloads = []
                res_final = fleet_link_sync(
                    st,
                    hub_url=hub.base_url,
                    node_id="node-01",
                    allow_remote_exec=True,
                    gpu_probe=lambda: "0, GPU-0000, NVIDIA H100 80GB HBM3, 81920, 1024, 5, 42, 120.0\n",
                )
                self.assertEqual(res_final["active_slices"], 1)
                final_active = [r["slice_id"] for r in mgr.list_slices(active_only=True)]
                self.assertEqual(final_active, [local_cli_slice["slice_id"]])
        finally:
            hub.close()

    def test_08_resilient_watch_loop_daemon_lifecycle_and_install_service(self) -> None:
        hub = _ControlPlaneFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                st = Path(td)
                # 1. Watch loop survives transient HTTP 500 without crashing
                fleet_link_sync(st, hub_url=hub.base_url, node_id="watch-node", gpu_probe=lambda: "")
                before_syncs = len(hub.sync_calls)
                hub.fail_next_sync_count = 1
                out_buf, err_buf = io.StringIO(), io.StringIO()
                with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):
                    rc_watch = fleet_link_watch_loop(
                        st,
                        hub_url=hub.base_url,
                        node_id="watch-node",
                        interval=0.05,
                        max_iterations=3,
                        gpu_probe=lambda: "",
                    )
                self.assertEqual(rc_watch, 0)
                self.assertIn("warning: fleet sync iteration failed", err_buf.getvalue())
                self.assertEqual(len(hub.sync_calls), before_syncs + 2)

                # 2. Fail-fast auth check on link --daemon before spawning background daemon
                with tempfile.TemporaryDirectory() as td_bad:
                    bad_err = self._run_cli_json(
                        [
                            "--state-dir",
                            td_bad,
                            "link",
                            "--daemon",
                            "--hub-url",
                            hub.base_url,
                            "--token",
                            "ovgpu_wt_invalid_token",
                        ],
                        expect_rc=1,
                    )
                    self.assertEqual(bad_err["error"]["code"], "fleet_hub_http_error")
                    self.assertEqual(fleet_daemon_status(Path(td_bad)), (False, None))

                # 3. Start real background daemon via CLI, inspect status, verify heartbeats, and stop
                daemon_res = self._run_cli_json(
                    [
                        "--state-dir",
                        td,
                        "link",
                        "--daemon",
                        "--hub-url",
                        hub.base_url,
                        "--node-id",
                        "watch-node",
                        "--interval",
                        "0.12",
                    ]
                )
                try:
                    self.assertTrue(daemon_res["daemon_running"])
                    daemon_pid = int(daemon_res["daemon_pid"])
                    self.assertGreater(daemon_pid, 1)
                    self.assertIn("#key=ovgpu_op_", daemon_res["operator_url"])

                    st_running = self._run_cli_json(["--state-dir", td, "link", "status"])
                    self.assertTrue(st_running["daemon_running"])
                    self.assertEqual(st_running["daemon_pid"], daemon_pid)

                    syncs_start = len(hub.sync_calls)
                    wait_hb = time.monotonic() + 5.0
                    while len(hub.sync_calls) < syncs_start + 2 and time.monotonic() < wait_hb:
                        time.sleep(0.05)
                    self.assertGreaterEqual(len(hub.sync_calls), syncs_start + 2)
                finally:
                    stop_res = self._run_cli_json(["--state-dir", td, "link", "stop"])
                self.assertTrue(stop_res["stopped"])
                self.assertFalse(stop_res["daemon_running"])
                self.assertFalse((st / "fleet_agent.pid").exists())
                st_after = fleet_link_status(st)
                self.assertFalse(st_after["daemon_running"])

                # 4. install-service: test Linux systemd unit generation (mocked) and non-systemd fallback
                unit_dir = st / "systemd-units"
                ok_proc = subprocess.CompletedProcess(args=["systemctl"], returncode=0, stdout="", stderr="")
                with mock.patch("open_vgpu.fleet_link._systemd_available", return_value=True), mock.patch(
                    "open_vgpu.fleet_link.subprocess.run", return_value=ok_proc
                ) as run_mock:
                    svc_res = fleet_install_service(
                        st,
                        hub_url=hub.base_url,
                        node_id="watch-node",
                        interval=5.0,
                        allow_remote_exec=True,
                        unit_dir_override=unit_dir,
                        gpu_probe=lambda: "",
                    )
                self.assertIn(svc_res["service_mode"], {"systemd-user", "systemd-system"})
                unit_file = unit_dir / "open-vgpu-fleet.service"
                self.assertTrue(unit_file.is_file())
                unit_text = unit_file.read_text(encoding="utf-8")
                self.assertIn("open_vgpu.cli", unit_text)
                self.assertIn("--allow-remote-exec", unit_text)
                self.assertIn("Restart=always", unit_text)
                self.assertEqual(run_mock.call_count, 2)

                # Non-systemd fallback spawns background daemon cleanly
                with mock.patch("open_vgpu.fleet_link._systemd_available", return_value=False):
                    fb_res = fleet_install_service(
                        st,
                        hub_url=hub.base_url,
                        node_id="watch-node",
                        interval=0.2,
                        gpu_probe=lambda: "",
                    )
                try:
                    self.assertEqual(fb_res["service_mode"], "daemon_fallback")
                    self.assertTrue(fb_res["daemon_running"])
                finally:
                    fleet_daemon_stop(st)
        finally:
            hub.close()

    def test_09_synced_auto_slicing_policy_zero_flag_cli_and_guardrails(self) -> None:
        hub = _ControlPlaneFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                st = Path(td)
                fake_shim = st / "fake_policy_shim.so"
                fake_shim.write_bytes(b"shim")
                hub.default_policy = "binpack"
                hub.policy = {
                    "default_policy": "binpack",
                    "default_mem_mb": 16384,
                    "default_sm_pct": 45,
                    "headroom_mb": 4096,
                    "max_slices_per_gpu": 2,
                    "enforce_sm_cap": True,
                }

                fleet_link_sync(
                    st,
                    hub_url=hub.base_url,
                    node_id="policy-node-01",
                    allow_remote_exec=True,
                    gpu_probe=lambda: "0, GPU-0000, NVIDIA H100 80GB HBM3, 81920, 1024, 5, 42, 120.0\n",
                )
                self.assertTrue(hub.sync_calls[-1]["node"]["allow_remote_exec"])

                ctrl = load_node_control(st)
                self.assertEqual(ctrl["default_policy"], "binpack")
                self.assertEqual(ctrl["default_mem_mb"], 16384)
                self.assertEqual(ctrl["default_sm_pct"], 45)
                self.assertEqual(ctrl["headroom_mb"], 4096)
                self.assertEqual(ctrl["max_slices_per_gpu"], 2)
                self.assertTrue(ctrl["enforce_sm_cap"])

                # 1. Zero-flag `open-vgpu run -g 0` (no -m and no --sm) inherits synced 16384 MiB and 45% SM
                env_out = st / "auto_run_env.json"
                probe_py = st / "probe_auto_env.py"
                probe_py.write_text(
                    "import json, os, pathlib, sys\n"
                    "keys = ('VGPU_MEM_LIMIT_MB', 'VGPU_SM_LIMIT', 'CUDA_DEVICE_SM_LIMIT')\n"
                    "pathlib.Path(sys.argv[1]).write_text(json.dumps({k: os.environ.get(k) for k in keys}))\n",
                    encoding="utf-8",
                )
                with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(fake_shim)}):
                    rc = cli_main(
                        [
                            "--state-dir",
                            td,
                            "run",
                            "-g",
                            "0",
                            "--gpu-total-mb",
                            "81920",
                            "--",
                            sys.executable,
                            str(probe_py),
                            str(env_out),
                        ]
                    )
                self.assertEqual(rc, 0)
                auto_env = json.loads(env_out.read_text(encoding="utf-8"))
                self.assertEqual(auto_env["VGPU_MEM_LIMIT_MB"], "16384")
                self.assertEqual(auto_env["VGPU_SM_LIMIT"], "45")
                self.assertEqual(auto_env["CUDA_DEVICE_SM_LIMIT"], "45")

                # 2. Zero-flag `slice create` inherits 16384 MiB / 45% SM and enforces headroom, 100% SM cap, and max_slices_per_gpu
                s1 = self._run_cli_json(
                    ["--state-dir", td, "slice", "create", "-g", "0", "--name", "auto-s1", "--gpu-total-mb", "81920"]
                )
                self.assertEqual(s1["mem_limit_mb"], 16384)
                self.assertEqual(s1["sm_limit_pct"], 45)
                self.assertEqual(s1["policy"], "binpack")

                # Headroom guardrail: 81920 - 4096 headroom = 77824 usable, 16384 already committed -> 62000 MiB must fail
                err_headroom = self._run_cli_json(
                    [
                        "--state-dir",
                        td,
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "62000m",
                        "--sm",
                        "20%",
                        "--gpu-total-mb",
                        "81920",
                    ],
                    expect_rc=1,
                )
                self.assertEqual(err_headroom["error"]["code"], "insufficient_gpu_memory")

                # Strict 100% SM cap guardrail: 45% + 60% = 105% > 100% -> must fail with insufficient_gpu_compute
                err_sm = self._run_cli_json(
                    [
                        "--state-dir",
                        td,
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "8g",
                        "--sm",
                        "60%",
                        "--gpu-total-mb",
                        "81920",
                    ],
                    expect_rc=1,
                )
                self.assertEqual(err_sm["error"]["code"], "insufficient_gpu_compute")

                # Second auto slice fits (45% + 45% = 90% <= 100%, 32768 <= 77824, 2 <= max_slices_per_gpu=2)
                s2 = self._run_cli_json(
                    ["--state-dir", td, "slice", "create", "-g", "0", "--name", "auto-s2", "--gpu-total-mb", "81920"]
                )
                self.assertEqual(s2["mem_limit_mb"], 16384)
                self.assertEqual(s2["sm_limit_pct"], 45)

                # Third slice on GPU 0 hits max_slices_per_gpu=2 guardrail
                err_max = self._run_cli_json(
                    [
                        "--state-dir",
                        td,
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "4g",
                        "--sm",
                        "5%",
                        "--gpu-total-mb",
                        "81920",
                    ],
                    expect_rc=1,
                )
                self.assertEqual(err_max["error"]["code"], "max_slices_exceeded")
        finally:
            hub.close()


    def test_full_sm_fleet_default_counts_toward_local_budget(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            state = Path(td)
            vgpu_oss.save_node_control(state, {"default_sm_pct": 100, "enforce_sm_cap": True})
            manager = OpenVGPUManager(state)
            slice_args = {"gpu_index": 0, "mem_limit_mb": 1024, "gpu_total_mb": 81920}

            first = manager.create(**slice_args)
            self.assertEqual(first.get("sm_limit_pct"), 100)
            with self.assertRaises(Error) as exc:
                manager.create(**slice_args, sm_limit_pct=10)
            self.assertEqual(exc.exception.code, "insufficient_gpu_compute")


if __name__ == "__main__":
    unittest.main()
