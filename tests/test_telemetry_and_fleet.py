"""Comprehensive unit & integration test suite for:
  1. Transparent, zero-PII opt-out anonymous telemetry (`open_vgpu.telemetry` & `open-vgpu telemetry`).
  2. Live multi-node fleet sync (`open_vgpu.fleet_link` & `open-vgpu link`).
  3. Standalone local fractional-GPU UI server (`open-vgpu ui` & `open_vgpu.dashboard`).
  4. GitHub Issue #91 dynamic container/Helm workflow tags & `vgpu.nodus-compute.ai` URL migration.
"""
from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import os
import re
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

from open_vgpu import __version__
from open_vgpu.cli import main as cli_main
from open_vgpu.dashboard import HTML as DASHBOARD_HTML
from open_vgpu.errors import Error
from open_vgpu.extension import prepare_connect
from open_vgpu.fleet_link import (
    FLEET_NODE_SCHEMA,
    collect_local_fleet_node,
    create_local_ui_server,
    fleet_link_status,
    fleet_link_sync,
    fleet_link_unlink,
    load_fleet_link,
    save_fleet_link,
)
from open_vgpu.license import (
    LICENSE_PREFIX,
    _B,
    _L,
    _ed_mul,
    _enc_point,
    activate_enterprise_license,
    resolve_tier,
)
from open_vgpu.telemetry import (
    CI_ENV_VARS,
    OPT_OUT_ENV_VARS,
    TELEMETRY_SCHEMA,
    build_telemetry_payload,
    check_telemetry_enabled,
    detect_ci,
    get_or_create_install_id,
    maybe_send_telemetry_ping,
    reset_telemetry_guard,
    telemetry_status,
)
from open_vgpu.vgpu_oss import OpenVGPUManager

ROOT = Path(__file__).resolve().parents[1]


def _make_test_ed25519_license(seed_byte: int = 19) -> tuple[str, str]:
    seed = bytes([seed_byte]) * 32
    h = bytearray(hashlib.sha512(seed).digest())
    h[0] &= 248
    h[31] &= 127
    h[31] |= 64
    a = int.from_bytes(h[:32], "little")
    prefix = bytes(h[32:])
    pub = _enc_point(_ed_mul(_B, a))
    claims = {
        "version": 1,
        "product": "nodus_fabric_enterprise",
        "license_id": "lic_airgap_001",
        "org_id": "org_airgap",
        "customer": "Airgap Defense Corp",
        "max_gpus": 64,
        "expires_at": "2030-01-01T00:00:00Z",
        "features": ["green_contexts", "vmm_balloon", "cc_on"],
        "require_idle_sharing": False,
    }
    payload_b64 = base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode("utf-8")).rstrip(b"=").decode("ascii")
    msg = f"{LICENSE_PREFIX}.{payload_b64}".encode("ascii")
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _L
    r_enc = _enc_point(_ed_mul(_B, r))
    k = int.from_bytes(hashlib.sha512(r_enc + pub + msg).digest(), "little") % _L
    s_int = (r + k * a) % _L
    sig_b64 = base64.urlsafe_b64encode(r_enc + s_int.to_bytes(32, "little")).rstrip(b"=").decode("ascii")
    return f"{LICENSE_PREFIX}.{payload_b64}.{sig_b64}", pub.hex()


class _MockFleetHub:
    """In-memory local ThreadingHTTPServer implementing /api/v1/fleet/{register,view-key,sync}."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.register_calls: list[dict[str, Any]] = []
        self.view_key_calls: list[dict[str, Any]] = []
        self.sync_calls: list[dict[str, Any]] = []
        self.fleets_by_token: dict[str, dict[str, Any]] = {}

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
                        fleet_id = f"flt_test_{idx:03d}"
                        wt = f"ovgpu_wt_secret_{idx:03d}_abcdef123456"
                        op = f"ovgpu_op_operator_{idx:03d}_555555aaaa"
                        vk = f"ovgpu_vk_public_{idx:03d}_987654fedcba"
                        dash = f"{base_url}/fleet#key={vk}"
                        rec = {
                            "fleet_id": fleet_id,
                            "write_token": wt,
                            "operator_key": op,
                            "view_key": vk,
                            "dashboard_url": dash,
                            "name": payload.get("name", ""),
                            "nodes": {},
                        }
                        hub.fleets_by_token[wt] = rec
                        self._reply(200, {
                            "ok": True,
                            "fleet_id": fleet_id,
                            "write_token": wt,
                            "operator_key": op,
                            "view_key": vk,
                            "dashboard_url": dash,
                        })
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
                        self._reply(200, {
                            "ok": True,
                            "fleet_id": fleet["fleet_id"],
                            "operator_key": fleet["operator_key"],
                            "view_key": fleet["view_key"],
                            "dashboard_url": fleet["dashboard_url"],
                        })
                        return

                    if self.path == "/api/v1/fleet/sync":
                        hub.sync_calls.append({"token": tok, "node": payload})
                        fleet["nodes"][payload["node_id"]] = payload
                        self._reply(200, {
                            "ok": True,
                            "fleet_id": fleet["fleet_id"],
                            "node_id": payload["node_id"],
                            "nodes_in_fleet": len(fleet["nodes"]),
                        })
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


class TestTelemetryAndFleetUpgrade(unittest.TestCase):
    def setUp(self) -> None:
        reset_telemetry_guard()
        self._clean_env_keys = (*OPT_OUT_ENV_VARS, "OPEN_VGPU_CONFIG_DIR", "OPEN_VGPU_TELEMETRY_URL", "OPEN_VGPU_HUB_URL")
        self._saved_env = {k: os.environ.get(k) for k in self._clean_env_keys}
        for k in OPT_OUT_ENV_VARS:
            os.environ.pop(k, None)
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

    def test_01_env_opt_out_open_vgpu_no_analytics_truthy_variants(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            for truthy in ("1", "true", "TRUE", "yes", "YES", "on", "On"):
                with mock.patch.dict(os.environ, {"OPEN_VGPU_NO_ANALYTICS": truthy}):
                    enabled, reason = check_telemetry_enabled(st)
                    self.assertFalse(enabled, f"expected opt-out for OPEN_VGPU_NO_ANALYTICS={truthy!r}")
                    self.assertIn("OPEN_VGPU_NO_ANALYTICS", reason)
                    reset_telemetry_guard()
                    called = []
                    sent = maybe_send_telemetry_ping(
                        "slice.list",
                        state_dir=st,
                        force_in_tests=True,
                        opener=mock.Mock(open=lambda *a, **kw: called.append(a)),
                    )
                    self.assertFalse(sent)
                    self.assertEqual(called, [])

            for falsy in ("0", "false", "FALSE", "no", "off", ""):
                with mock.patch.dict(os.environ, {"OPEN_VGPU_NO_ANALYTICS": falsy}):
                    enabled, _ = check_telemetry_enabled(st)
                    self.assertTrue(enabled, f"expected enabled for OPEN_VGPU_NO_ANALYTICS={falsy!r}")

    def test_02_env_opt_out_do_not_track_and_scarf_no_analytics(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            with mock.patch.dict(os.environ, {"OPEN_VGPU_NO_TELEMETRY": "1"}):
                enabled, reason = check_telemetry_enabled(st)
                self.assertFalse(enabled)
                self.assertIn("OPEN_VGPU_NO_TELEMETRY", reason)
            with mock.patch.dict(os.environ, {"DO_NOT_TRACK": "1"}):
                enabled, reason = check_telemetry_enabled(st)
                self.assertFalse(enabled)
                self.assertIn("DO_NOT_TRACK", reason)
            with mock.patch.dict(os.environ, {"SCARF_NO_ANALYTICS": "1"}):
                enabled, reason = check_telemetry_enabled(st)
                self.assertFalse(enabled)
                self.assertIn("SCARF_NO_ANALYTICS", reason)

    def test_03_cli_telemetry_disable_status_enable_and_global_config(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            initial = self._run_cli_json(["--state-dir", td, "telemetry", "status"])
            self.assertTrue(initial["enabled"])
            self.assertEqual(initial["sample_payload"]["schema"], TELEMETRY_SCHEMA)
            self.assertEqual(initial["opt_out_env"], "OPEN_VGPU_NO_ANALYTICS=1 or DO_NOT_TRACK=1")

            dis = self._run_cli_json(["--state-dir", td, "telemetry", "disable"])
            self.assertFalse(dis["enabled"])
            cfg_file = st / "telemetry.json"
            self.assertTrue(cfg_file.is_file())
            self.assertEqual(os.stat(cfg_file).st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(cfg_file.read_text())["enabled"], False)

            after_dis = self._run_cli_json(["--state-dir", td, "telemetry", "status"])
            self.assertFalse(after_dis["enabled"])

            en = self._run_cli_json(["--state-dir", td, "telemetry", "enable"])
            self.assertTrue(en["enabled"])
            after_en = self._run_cli_json(["--state-dir", td, "telemetry", "status"])
            self.assertTrue(after_en["enabled"])

        # Global ~/.config/open-vgpu/telemetry.json fallback opt-out when state_dir has no telemetry.json
        with tempfile.TemporaryDirectory() as td_fresh:
            global_cfg = Path(self._tmp_cfg.name) / "telemetry.json"
            global_cfg.write_text('{"enabled": false}\n', encoding="utf-8")
            status_g = self._run_cli_json(["--state-dir", td_fresh, "telemetry", "status"])
            self.assertFalse(status_g["enabled"])

    def test_04_enterprise_license_nodus_lic_v1_auto_suppresses_telemetry(self) -> None:
        tok, pub_hex = _make_test_ed25519_license()
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            activate_enterprise_license(st, tok, pubkey_hex=pub_hex)
            self.assertEqual(resolve_tier(st, pubkey_hex=pub_hex), "fabric_enterprise")
            st_report = telemetry_status(st, pubkey_hex=pub_hex)
            self.assertFalse(st_report["enabled"])
            self.assertIn("Enterprise", st_report["reason"])

            # Also verify both tier aliases ('enterprise_licensed' & 'fabric_enterprise') via open_vgpu.license.resolve_tier
            for tier_alias in ("enterprise_licensed", "fabric_enterprise"):
                with mock.patch("open_vgpu.license.resolve_tier", return_value=tier_alias):
                    cli_st = self._run_cli_json(["--state-dir", td, "telemetry", "status"])
                    self.assertFalse(cli_st["enabled"])
                    reset_telemetry_guard()
                    called = []
                    sent = maybe_send_telemetry_ping(
                        "slice.run",
                        state_dir=st,
                        force_in_tests=True,
                        opener=mock.Mock(open=lambda *a, **kw: called.append(a)),
                    )
                    self.assertFalse(sent)
                    self.assertEqual(called, [])

    def test_05_test_runner_guard_and_telemetry_disable_skip(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            # Default call inside unittest without force_in_tests/opener/endpoint must never fire
            reset_telemetry_guard()
            self.assertFalse(maybe_send_telemetry_ping("quickstart", state_dir=st))

            # `telemetry.disable` command itself must never send a ping even with force_in_tests=True
            called = []
            reset_telemetry_guard()
            self.assertFalse(
                maybe_send_telemetry_ping(
                    "telemetry.disable",
                    state_dir=st,
                    force_in_tests=True,
                    opener=mock.Mock(open=lambda *a, **kw: called.append(a)),
                )
            )
            self.assertEqual(called, [])

    def test_06_telemetry_payload_schema_v1_and_zero_pii(self) -> None:
        with tempfile.TemporaryDirectory() as secret_dir_parent:
            st = Path(secret_dir_parent) / "pii-user-alice-secret-folder"
            st.mkdir()
            mgr = OpenVGPUManager(st)
            for _ in range(3):
                mgr.create(gpu_index=0, mem_limit_mb=4096, gpu_total_mb=81920)

            fake_smi = lambda: "NVIDIA H100 80GB HBM3, 81920\nNVIDIA H100 80GB HBM3, 81920\n"
            payload = build_telemetry_payload(
                "slice.run",
                state_dir=st,
                surface="cli",
                gpu_probe=fake_smi,
            )
            expected_keys = {
                "schema",
                "install_id",
                "version",
                "surface",
                "command",
                "os",
                "arch",
                "gpu_count",
                "gpu_models",
                "total_vram_mib",
                "active_slices",
                "tier",
                "ci",
            }
            self.assertEqual(set(payload.keys()), expected_keys)
            self.assertEqual(payload["schema"], "open_vgpu.telemetry.v1")
            self.assertRegex(payload["install_id"], r"^[0-9a-f]{64}$")
            self.assertEqual(payload["version"], __version__)
            self.assertEqual(payload["surface"], "cli")
            self.assertEqual(payload["command"], "slice.run")
            self.assertEqual(payload["gpu_count"], 2)
            self.assertEqual(payload["gpu_models"], ["NVIDIA H100 80GB HBM3"])
            self.assertEqual(payload["total_vram_mib"], 163840)
            self.assertEqual(payload["active_slices"], 3)
            self.assertEqual(payload["tier"], "oss")
            self.assertIsInstance(payload["ci"], bool)

            # Verify fabric_shared tier detection
            (st / "connect.json").write_text('{"mode": "Execute"}\n', encoding="utf-8")
            (st / "share-state.json").write_text('{"sharing_enabled": true}\n', encoding="utf-8")
            shared_payload = build_telemetry_payload("slice.list", state_dir=st, gpu_probe=fake_smi)
            self.assertEqual(shared_payload["tier"], "fabric_shared")

            # Zero PII leakage check: directory name and raw telemetry_id seed must not appear
            raw_seed = (st / "telemetry_id").read_text(encoding="utf-8").strip()
            blob = json.dumps(payload)
            self.assertNotIn("pii-user-alice-secret-folder", blob)
            self.assertNotIn(raw_seed, blob)

    def test_07_ci_environment_detection(self) -> None:
        clean_ci_env = {k: "" for k in CI_ENV_VARS}
        self.assertFalse(detect_ci(clean_ci_env))
        self.assertFalse(detect_ci({**clean_ci_env, "CI": "false", "GITHUB_ACTIONS": "0"}))
        for var in CI_ENV_VARS:
            self.assertTrue(detect_ci({**clean_ci_env, var: "true"}), f"expected ci=True for {var}=true")

    def test_08_persistent_hashed_install_id_and_absent_state_immutability(self) -> None:
        with tempfile.TemporaryDirectory() as td1, tempfile.TemporaryDirectory() as td2:
            st1, st2 = Path(td1), Path(td2)
            id1_first = get_or_create_install_id(st1)
            id1_second = get_or_create_install_id(st1)
            id2 = get_or_create_install_id(st2)
            self.assertEqual(id1_first, id1_second)
            self.assertNotEqual(id1_first, id2)
            self.assertEqual(len(id1_first), 64)
            self.assertEqual(os.stat(st1 / "telemetry_id").st_mode & 0o777, 0o600)

            absent = st1 / "does-not-exist"
            with mock.patch("platform.node", side_effect=AssertionError("must not read hostname")):
                sample_id = get_or_create_install_id(absent, allow_persist=False)
                self.assertEqual(len(sample_id), 64)
                self.assertFalse(absent.exists())

                fresh_first_run = st1 / "first-run-uncreated"
                persisted_first = get_or_create_install_id(fresh_first_run, allow_persist=True)
                self.assertTrue((fresh_first_run / "telemetry_id").is_file())
                self.assertEqual(persisted_first, get_or_create_install_id(fresh_first_run, allow_persist=True))
                self.assertNotEqual(persisted_first, sample_id)

    def test_09_once_per_process_guard_against_live_http_server(self) -> None:
        received: list[dict[str, Any]] = []
        got_ping = threading.Event()

        class PingHandler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def do_POST(self) -> None:
                n = int(self.headers.get("Content-Length", "0"))
                received.append(json.loads(self.rfile.read(n).decode("utf-8")))
                got_ping.set()
                self.send_response(202)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

        srv = ThreadingHTTPServer(("127.0.0.1", 0), PingHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        endpoint = f"http://127.0.0.1:{srv.server_address[1]}/api/v1/telemetry/ping"
        try:
            with tempfile.TemporaryDirectory() as td, mock.patch.dict(os.environ, {"GITHUB_ACTIONS": "true"}):
                reset_telemetry_guard()
                first = maybe_send_telemetry_ping(
                    "slice.create",
                    state_dir=td,
                    endpoint=endpoint,
                    gpu_probe=lambda: "",
                )
                second = maybe_send_telemetry_ping(
                    "slice.list",
                    state_dir=td,
                    endpoint=endpoint,
                    gpu_probe=lambda: "",
                )
                third = maybe_send_telemetry_ping(
                    "quickstart",
                    state_dir=td,
                    endpoint=endpoint,
                    gpu_probe=lambda: "",
                )
                self.assertTrue(first)
                self.assertFalse(second)
                self.assertFalse(third)
                self.assertTrue(got_ping.wait(timeout=2.0))
                self.assertEqual(len(received), 1)
                self.assertEqual(received[0]["schema"], "open_vgpu.telemetry.v1")
                self.assertEqual(received[0]["command"], "slice.create")
                self.assertTrue(received[0]["ci"])
        finally:
            srv.shutdown()
            srv.server_close()
            t.join(timeout=2)

    def test_10_telemetry_total_silence_on_refused_http500_and_timeout(self) -> None:
        # 1. Connection refused (closed local port)
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        dead_port = sock.getsockname()[1]
        sock.close()

        # 2. HTTP 500 + hanging server
        release_hang = threading.Event()

        class FaultyHandler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def do_POST(self) -> None:
                _ = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                if self.path == "/hang":
                    release_hang.wait(2.5)
                self.send_response(500)
                self.send_header("Content-Length", "11")
                self.end_headers()
                self.wfile.write(b"server boom")

        srv = ThreadingHTTPServer(("127.0.0.1", 0), FaultyHandler)
        srv.daemon_threads = True
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        port = srv.server_address[1]
        try:
            with tempfile.TemporaryDirectory() as td:
                for url, max_elapsed in (
                    (f"http://127.0.0.1:{dead_port}/api/v1/telemetry/ping", 1.8),
                    (f"http://127.0.0.1:{port}/http500", 1.8),
                    (f"http://127.0.0.1:{port}/hang", 1.8),
                ):
                    reset_telemetry_guard()
                    out, err = io.StringIO(), io.StringIO()
                    t0 = time.monotonic()
                    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                        maybe_send_telemetry_ping(
                            "slice.list",
                            state_dir=td,
                            endpoint=url,
                            gpu_probe=lambda: "",
                        )
                    elapsed = time.monotonic() - t0
                    self.assertEqual(out.getvalue(), "")
                    self.assertEqual(err.getvalue(), "")
                    self.assertLess(elapsed, max_elapsed, f"telemetry exceeded join bound for {url}: {elapsed:.2f}s")
        finally:
            release_hang.set()
            srv.shutdown()
            srv.server_close()
            t.join(timeout=2)

    def test_11_collect_local_fleet_node_multi_slice_aggregation(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            s1 = self._run_cli_json(["--state-dir", td, "slice", "create", "--gpu", "0", "--mem", "12g", "--name", "qwen-serve", "--gpu-total-mb", "81920"])
            s2 = self._run_cli_json(["--state-dir", td, "slice", "create", "--gpu", "0", "--mem", "24g", "--name", "lora-train", "--gpu-total-mb", "81920"])

            node = collect_local_fleet_node(Path(td), node_id="macbook-dev-01", gpu_probe=lambda: "")
            self.assertEqual(node["schema"], FLEET_NODE_SCHEMA)
            self.assertEqual(node["node_id"], "macbook-dev-01")
            self.assertEqual(node["physical_gpus"], 1)
            self.assertEqual(node["active_slices"], 2)
            self.assertEqual(node["reserved_mb"], 36864)
            self.assertEqual(node["free_mb"], 81920 - 36864)
            self.assertEqual(node["stranded_vram_mb"], 81920 - 36864)
            self.assertEqual(node["packing_ratio"], 2.0)
            self.assertGreater(node["estimated_hourly_savings_usd"], 0.0)

            gpu0 = node["gpus"][0]
            self.assertEqual(gpu0["index"], 0)
            self.assertTrue(gpu0["synthetic"])
            self.assertEqual(gpu0["memory_total_mb"], 81920)
            self.assertEqual(gpu0["reserved_mb"], 36864)
            self.assertEqual(gpu0["free_mb"], 45056)
            self.assertEqual(gpu0["packing_ratio"], 2.0)
            self.assertEqual([s["slice_id"] for s in gpu0["slices"]], [s1["slice_id"], s2["slice_id"]])
            self.assertEqual([s["name"] for s in node["slices"]], ["qwen-serve", "lora-train"])

    def test_12_collect_local_fleet_node_stopped_slice_and_physical_nvidia_smi_probe(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            mgr = OpenVGPUManager(st)
            a = mgr.create(gpu_index=0, mem_limit_mb=12288, name="s-a", gpu_total_mb=81920)
            b = mgr.create(gpu_index=0, mem_limit_mb=24576, name="s-b", gpu_total_mb=81920)
            mgr.create(gpu_index=1, mem_limit_mb=16384, name="s-c", gpu_total_mb=81920)
            mgr.stop(a["slice_id"])

            fake_smi = lambda: (
                "0, GPU-aaaa-0000, NVIDIA H100 80GB HBM3, 81920, 20000, 64, 58, 410.5\n"
                "1, GPU-bbbb-1111, NVIDIA H100 80GB HBM3, 81920, 12000, 35, 51, 295.0\n"
            )
            node = collect_local_fleet_node(st, node_id="hgx-node-1", gpu_probe=fake_smi)
            self.assertEqual(node["physical_gpus"], 2)
            self.assertEqual(node["active_slices"], 2)
            self.assertEqual(node["reserved_mb"], 24576 + 16384)
            self.assertEqual(node["packing_ratio"], 1.0)
            self.assertFalse(node["gpus"][0]["synthetic"])
            self.assertEqual(node["gpus"][0]["reserved_mb"], 24576)
            self.assertEqual([s["slice_id"] for s in node["gpus"][0]["slices"]], [b["slice_id"]])
            self.assertEqual(node["gpus"][0]["temperature_c"], 58.0)
            self.assertEqual(node["gpus"][0]["power_draw_w"], 410.5)
            self.assertEqual(node["gpus"][1]["reserved_mb"], 16384)

    def test_13_fleet_link_e2e_register_sync_and_0600_credentials(self) -> None:
        hub = _MockFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                self._run_cli_json(["--state-dir", td, "slice", "create", "--gpu", "0", "--mem", "12g", "--gpu-total-mb", "81920"])
                res = self._run_cli_json([
                    "--state-dir", td,
                    "link",
                    "--hub-url", hub.base_url,
                    "--name", "alpha-cluster",
                    "--node-id", "worker-01",
                ])
                self.assertTrue(res["ok"])
                self.assertEqual(res["fleet_id"], "flt_test_001")
                self.assertEqual(res["node_id"], "worker-01")
                self.assertEqual(res["gpus_reported"], 1)
                self.assertEqual(res["active_slices"], 1)
                self.assertIn("/fleet#key=ovgpu_vk_public_001_", res["dashboard_url"])

                link_file = Path(td) / "fleet_link.json"
                self.assertTrue(link_file.is_file())
                self.assertEqual(os.stat(link_file).st_mode & 0o777, 0o600)
                raw_disk = link_file.read_text(encoding="utf-8")
                self.assertNotIn("ovgpu_op_", raw_disk)
                self.assertNotIn("ovgpu_wt_", raw_disk)
                saved = load_fleet_link(Path(td))
                assert saved is not None
                self.assertTrue(saved["write_token"].startswith("ovgpu_wt_"))
                self.assertTrue(saved["operator_key"].startswith("ovgpu_op_"))
                st_info = fleet_link_status(Path(td))
                self.assertTrue(st_info["has_operator_key"])
                self.assertNotIn("operator_key", st_info)
                self.assertEqual(len(hub.register_calls), 1)
                self.assertEqual(len(hub.sync_calls), 1)
        finally:
            hub.close()

    def _watch(self, sync_results, link_states):
        from open_vgpu.cli import _handle_fleet_link
        out, err = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as td, \
                mock.patch("open_vgpu.fleet_link.fleet_link_sync", side_effect=sync_results) as sync, \
                mock.patch("open_vgpu.fleet_link.load_fleet_link", side_effect=link_states), \
                mock.patch("open_vgpu.cli.time.sleep"), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = _handle_fleet_link(Path(td), action="link", hub_url=None, token=None, name=None,
                                      node_id=None, watch=True, interval=1.0)
        return code, sync.call_count, err.getvalue()

    def test_fleet_link_watch_retries_hub_errors_and_stops_once_unlinked(self) -> None:
        ok = {"ok": True}
        code, syncs, err = self._watch(
            [ok, Error("fleet_hub_http_error", "fleet hub returned HTTP 503", 503), ok],
            [{"fleet_id": "f"}, {"fleet_id": "f"}, None],
        )
        self.assertEqual(code, 0)
        self.assertEqual(syncs, 3)
        self.assertIn("fleet sync failed", err)
        self.assertIn("fleet link removed", err)

    def test_fleet_link_watch_still_exits_when_the_hub_rejects_the_token(self) -> None:
        with self.assertRaises(Error) as caught:
            self._watch([{"ok": True}, Error("fleet_hub_http_error", "fleet hub returned HTTP 401", 401)],
                        [{"fleet_id": "f"}])
        self.assertEqual(caught.exception.status, 401)

    def test_14_fleet_link_subsequent_sync_reuses_saved_write_token(self) -> None:
        hub = _MockFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                first = fleet_link_sync(Path(td), hub_url=hub.base_url, name="reuse-fleet", node_id="node-1")
                OpenVGPUManager(Path(td)).create(gpu_index=0, mem_limit_mb=8192, gpu_total_mb=81920)
                second = fleet_link_sync(Path(td), hub_url=hub.base_url, node_id="node-1")
                self.assertEqual(first["fleet_id"], second["fleet_id"])
                self.assertEqual(second["active_slices"], 1)
                self.assertEqual(len(hub.register_calls), 1)
                self.assertEqual(len(hub.sync_calls), 2)
        finally:
            hub.close()

    def test_15_fleet_link_multinode_join_with_existing_write_token(self) -> None:
        hub = _MockFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td_a, tempfile.TemporaryDirectory() as td_b:
                OpenVGPUManager(Path(td_a)).create(gpu_index=0, mem_limit_mb=12288, gpu_total_mb=81920)
                OpenVGPUManager(Path(td_b)).create(gpu_index=0, mem_limit_mb=16384, gpu_total_mb=81920)

                res_a = self._run_cli_json(["--state-dir", td_a, "link", "--hub-url", hub.base_url, "--node-id", "node-a"])
                shared_wt = load_fleet_link(Path(td_a))["write_token"]  # type: ignore[index]

                res_b = self._run_cli_json([
                    "--state-dir", td_b,
                    "link",
                    "--hub-url", hub.base_url,
                    "--token", shared_wt,
                    "--node-id", "node-b",
                ])
                self.assertTrue(res_b["ok"])
                self.assertEqual(res_b["fleet_id"], res_a["fleet_id"])
                self.assertEqual(res_b["dashboard_url"], res_a["dashboard_url"])
                self.assertEqual(len(hub.register_calls), 1)
                self.assertEqual(len(hub.view_key_calls), 1)
                self.assertEqual(set(hub.fleets_by_token[shared_wt]["nodes"].keys()), {"node-a", "node-b"})
        finally:
            hub.close()

    def test_16_fleet_link_status_and_unlink_without_network_mutation(self) -> None:
        hub = _MockFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                self._run_cli_json(["--state-dir", td, "link", "--hub-url", hub.base_url, "--node-id", "node-s"])
                before_counts = (len(hub.register_calls), len(hub.view_key_calls), len(hub.sync_calls))

                st_res = self._run_cli_json(["--state-dir", td, "link", "--status"])
                self.assertTrue(st_res["linked"])
                self.assertEqual(st_res["fleet_id"], "flt_test_001")
                self.assertNotIn("write_token", st_res)
                self.assertEqual((len(hub.register_calls), len(hub.view_key_calls), len(hub.sync_calls)), before_counts)

                ul_res = self._run_cli_json(["--state-dir", td, "link", "--unlink"])
                self.assertTrue(ul_res["unlinked"])
                self.assertFalse(ul_res["linked"])
                self.assertFalse((Path(td) / "fleet_link.json").exists())

                after_ul = fleet_link_status(Path(td))
                self.assertFalse(after_ul["linked"])
        finally:
            hub.close()

    def test_17_fleet_link_refuses_symlinks_and_insecure_http_remote_urls(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            st = Path(td)
            victim = st / "victim.txt"
            victim.write_text("do-not-touch", encoding="utf-8")
            link_path = st / "fleet_link.json"
            link_path.symlink_to(victim)

            with self.assertRaises(Error) as e_save:
                save_fleet_link(st, {"write_token": "ovgpu_wt_test"})
            self.assertEqual(e_save.exception.code, "insecure_fleet_link_file")

            with self.assertRaises(Error) as e_load:
                load_fleet_link(st)
            self.assertEqual(e_load.exception.code, "insecure_fleet_link_file")

            with self.assertRaises(Error) as e_unlink:
                fleet_link_unlink(st)
            self.assertEqual(e_unlink.exception.code, "insecure_fleet_link_file")

            cli_err = self._run_cli_json(["--state-dir", td, "link", "--status"], expect_rc=1)
            self.assertEqual(cli_err["error"]["code"], "insecure_fleet_link_file")
            self.assertEqual(victim.read_text(encoding="utf-8"), "do-not-touch")

        with tempfile.TemporaryDirectory() as td_clean:
            with self.assertRaises(Error) as e_url:
                fleet_link_sync(Path(td_clean), hub_url="http://remote.example.com")
            self.assertEqual(e_url.exception.code, "invalid_hub_url")

    def test_18_live_local_ui_server_endpoints_and_dashboard_backwards_compat(self) -> None:
        for required_contract in (
            "open-vgpu",
            "Burst Overflow",
            "Share Idle GPUs (Nodus Fabric)",
            "Sync to vgpu.nodus-compute.ai",
            "nodus.datacenter.v1",
            "/v1/local-fleet",
        ):
            self.assertIn(required_contract, DASHBOARD_HTML)

        with tempfile.TemporaryDirectory() as td:
            self._run_cli_json(["--state-dir", td, "slice", "create", "--gpu", "0", "--mem", "12g", "--name", "ui-slice-1", "--gpu-total-mb", "81920"])
            self._run_cli_json(["--state-dir", td, "slice", "create", "--gpu", "0", "--mem", "8g", "--name", "ui-slice-2", "--gpu-total-mb", "81920"])

            dumped = self._run_cli_json(["--state-dir", td, "ui", "--dump-json"])
            self.assertEqual(dumped["active_slices"], 2)

            srv = create_local_ui_server(Path(td), host="127.0.0.1", port=0, node_id="ui-test-host", gpu_probe=lambda: "")
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            base = f"http://127.0.0.1:{srv.server_address[1]}"
            no_proxy_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            try:
                with no_proxy_opener.open(f"{base}/healthz", timeout=5) as r_health:
                    self.assertEqual(r_health.status, 200)
                    self.assertEqual(json.loads(r_health.read().decode("utf-8")), {"ok": True})

                with no_proxy_opener.open(f"{base}/", timeout=5) as r_html:
                    self.assertEqual(r_html.status, 200)
                    self.assertIn("text/html", r_html.headers.get("Content-Type", ""))
                    html_text = r_html.read().decode("utf-8")
                    self.assertIn("Fractional-GPU Silicon Console", html_text)
                    self.assertIn("Share Idle GPUs (Nodus Fabric)", html_text)

                with no_proxy_opener.open(f"{base}/v1/local-fleet", timeout=5) as r_fleet:
                    self.assertEqual(r_fleet.status, 200)
                    fleet = json.loads(r_fleet.read().decode("utf-8"))
                    self.assertEqual(fleet["schema"], "open_vgpu.fleet.node.v1")
                    self.assertEqual(fleet["summary"]["physical_gpus"], 1)
                    self.assertEqual(fleet["summary"]["active_slices"], 2)
                    self.assertEqual(fleet["summary"]["reserved_mb"], 12288 + 8192)
                    self.assertEqual(fleet["summary"]["stranded_vram_mb"], 81920 - (12288 + 8192))
                    self.assertEqual(fleet["summary"]["packing_ratio"], 2.0)
                    self.assertGreater(fleet["summary"]["estimated_hourly_savings_usd"], 0.0)
                    self.assertEqual([s["name"] for s in fleet["slices"]], ["ui-slice-1", "ui-slice-2"])

                with self.assertRaises(urllib.error.HTTPError) as ctx_404:
                    no_proxy_opener.open(f"{base}/does-not-exist", timeout=5)
                self.assertEqual(ctx_404.exception.code, 404)
                ctx_404.exception.close()
            finally:
                srv.shutdown()
                srv.server_close()
                t.join(timeout=2)

    def test_19_publish_k8s_plugin_workflow_dynamic_tags_issue_91(self) -> None:
        wf = (ROOT / ".github" / "workflows" / "publish-k8s-plugin.yml").read_text(encoding="utf-8")
        for legacy_tag in ("0.3.0", "0.3.1", "0.3.2"):
            self.assertNotIn(legacy_tag, wf, f"publish-k8s-plugin.yml still hardcodes historical tag {legacy_tag}")
        self.assertIn(":edge", wf)
        self.assertIn(":sha-", wf)
        self.assertIn("refs/tags/v*", wf)
        self.assertIn("startsWith(github.ref, 'refs/tags/v') || github.event_name == 'workflow_dispatch'", wf)

        # Execute the exact bash tag computation block for both `main` push and `v0.3.3` release tag push
        m = re.search(r"id:\s*meta\s+run:\s*\|\n((?: {10}.*\n)+)", wf)
        self.assertIsNotNone(m, "could not locate meta step bash script in publish-k8s-plugin.yml")
        script = "\n".join(line[10:] for line in m.group(1).splitlines())  # type: ignore[union-attr]

        with tempfile.TemporaryDirectory() as td:
            out_main = Path(td) / "out_main.txt"
            subprocess.run(
                ["bash", "-c", script],
                env={
                    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                    "GITHUB_REF": "refs/heads/main",
                    "GITHUB_SHA": "abcdef0123456789abcdef0123456789abcdef01",
                    "GITHUB_OUTPUT": str(out_main),
                },
                check=True,
            )
            txt_main = out_main.read_text(encoding="utf-8")
            self.assertIn("ghcr.io/nodus-compute/open-vgpu-k8s-plugin:edge", txt_main)
            self.assertIn("ghcr.io/nodus-compute/open-vgpu-k8s-plugin:sha-abcdef012345", txt_main)
            self.assertNotIn(":latest", txt_main)

            out_tag = Path(td) / "out_tag.txt"
            subprocess.run(
                ["bash", "-c", script],
                env={
                    "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                    "GITHUB_REF": "refs/tags/v0.3.3",
                    "GITHUB_SHA": "abcdef0123456789abcdef0123456789abcdef01",
                    "GITHUB_OUTPUT": str(out_tag),
                },
                check=True,
            )
            txt_tag = out_tag.read_text(encoding="utf-8")
            self.assertIn("ghcr.io/nodus-compute/open-vgpu-k8s-plugin:0.3.3", txt_tag)
            self.assertIn("ghcr.io/nodus-compute/open-vgpu-k8s-plugin:latest", txt_tag)
            self.assertNotIn(":edge", txt_tag)

    def test_20_public_urls_migrated_to_vgpu_nodus_compute_ai(self) -> None:
        targets = (
            "pyproject.toml",
            "build_backend.py",
            "README.md",
            "LICENSING.md",
            "llms.txt",
            "install.sh",
            "src/open_vgpu/extension.py",
        )
        for rel in targets:
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertNotIn("data-center.nodus-compute.ai", text, f"legacy URL still present in {rel}")
            self.assertIn("https://vgpu.nodus-compute.ai", text, f"new vgpu.nodus-compute.ai URL missing in {rel}")

        with tempfile.TemporaryDirectory() as td:
            rec = prepare_connect(
                Path(td),
                enrollment_token="nodus_et_0123456789abcdef0123456789",
                platform_url="https://api.nodus-compute.ai",
                share_idle=False,
            )
            self.assertEqual(rec["console_url"], "https://vgpu.nodus-compute.ai")

    def test_21_real_subprocess_cli_telemetry_exit_hook_and_disable_skip(self) -> None:
        import sys as _sys

        received: list[dict[str, Any]] = []

        class SubprocPingHandler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                return

            def do_POST(self) -> None:
                n = int(self.headers.get("Content-Length", "0"))
                received.append(json.loads(self.rfile.read(n).decode("utf-8")))
                self.send_response(202)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

        srv = ThreadingHTTPServer(("127.0.0.1", 0), SubprocPingHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        ping_url = f"http://127.0.0.1:{srv.server_address[1]}/api/v1/telemetry/ping"
        try:
            with tempfile.TemporaryDirectory() as td:
                base_env = {
                    k: v
                    for k, v in os.environ.items()
                    if k not in (*OPT_OUT_ENV_VARS, "PYTEST_CURRENT_TEST", "OPEN_VGPU_TEST_MODE")
                }
                base_env["PYTHONPATH"] = str(ROOT / "src")
                base_env["OPEN_VGPU_TELEMETRY_URL"] = ping_url
                base_env["OPEN_VGPU_CONFIG_DIR"] = td

                # 1. Subprocess `slice list` (outside unittest!) fires exactly 1 ping and prints clean JSON
                p1 = subprocess.run(
                    [_sys.executable, "-m", "open_vgpu", "--state-dir", td, "slice", "list"],
                    env=base_env,
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=True,
                )
                self.assertEqual(json.loads(p1.stdout), {"slices": []})
                self.assertEqual(p1.stderr, "")
                self.assertEqual(len(received), 1)
                self.assertEqual(received[0]["command"], "slice.list")

                # 2. Subprocess `telemetry disable` must skip sending a ping itself!
                p2 = subprocess.run(
                    [_sys.executable, "-m", "open_vgpu", "--state-dir", td, "telemetry", "disable"],
                    env=base_env,
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=True,
                )
                self.assertFalse(json.loads(p2.stdout)["enabled"])
                self.assertEqual(len(received), 1)

                # 3. Subsequent subprocess `slice list` after `telemetry disable` sends 0 pings
                p3 = subprocess.run(
                    [_sys.executable, "-m", "open_vgpu", "--state-dir", td, "slice", "list"],
                    env=base_env,
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=True,
                )
                self.assertEqual(json.loads(p3.stdout), {"slices": []})
                self.assertEqual(len(received), 1)
        finally:
            srv.shutdown()
            srv.server_close()
            t.join(timeout=2)

    def test_22_cli_link_positional_actions_and_ui_once_mode(self) -> None:
        import sys as _sys

        hub = _MockFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                sync_res = self._run_cli_json(["--state-dir", td, "link", "sync", "--hub-url", hub.base_url, "--node-id", "pos-node"])
                self.assertTrue(sync_res["ok"])
                st_res = self._run_cli_json(["--state-dir", td, "link", "status"])
                self.assertTrue(st_res["linked"])
                ul_res = self._run_cli_json(["--state-dir", td, "link", "unlink"])
                self.assertTrue(ul_res["unlinked"])

                # Verify `open-vgpu ui --port 0 --once` serves one request and exits 0 cleanly
                env = {**os.environ, "PYTHONPATH": str(ROOT / "src"), "OPEN_VGPU_NO_ANALYTICS": "1"}
                with subprocess.Popen(
                    [_sys.executable, "-m", "open_vgpu", "--state-dir", td, "ui", "--port", "0", "--once"],
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                ) as proc:
                    try:
                        assert proc.stdout is not None
                        banner = json.loads(proc.stdout.readline())
                        url = banner["url"]
                        no_proxy = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                        with no_proxy.open(f"{url}/healthz", timeout=5) as resp:
                            self.assertEqual(json.loads(resp.read().decode("utf-8")), {"ok": True})
                            self.assertEqual((resp.headers.get("Connection") or "").lower(), "close")
                        self.assertEqual(proc.wait(timeout=5), 0)
                    finally:
                        if proc.poll() is None:
                            proc.kill()

                # Deterministic regression: `create_local_ui_server(..., once=True)` must complete
                # slow handlers synchronously inside `handle_request()` before `server_close()`.
                from open_vgpu.fleet_link import create_local_ui_server

                def _slow_probe() -> list[dict[str, object]]:
                    time.sleep(0.08)
                    return []

                once_srv = create_local_ui_server(
                    Path(td),
                    host="127.0.0.1",
                    port=0,
                    gpu_probe=_slow_probe,
                    once=True,
                )
                self.assertTrue(getattr(once_srv, "once", False))
                once_port = once_srv.server_address[1]

                def _serve_once_and_close() -> None:
                    try:
                        once_srv.handle_request()
                    finally:
                        once_srv.server_close()

                srv_thread = threading.Thread(target=_serve_once_and_close, daemon=True)
                srv_thread.start()
                try:
                    no_proxy = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                    with no_proxy.open(f"http://127.0.0.1:{once_port}/v1/local-fleet", timeout=5) as resp:
                        snap = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(snap["schema"], "open_vgpu.fleet.node.v1")
                finally:
                    srv_thread.join(timeout=5)
                    once_srv.server_close()
        finally:
            hub.close()

    def test_usage_report_tool_admin_and_public_fallback(self) -> None:
        import importlib.util
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        spec = importlib.util.spec_from_file_location("usage_report", ROOT / "tools" / "usage_report.py")
        assert spec and spec.loader
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt: str, *args: object) -> None:
                return

            def do_GET(self) -> None:
                if self.path == "/api/v1/telemetry/admin":
                    if self.headers.get("Authorization") == "Bearer test_adm_secret":
                        body = json.dumps({
                            "ok": True,
                            "dau": 14,
                            "wau": 42,
                            "mau": 109,
                            "human_installs_total": 130,
                            "physical_gpus_7d": 88,
                            "total_vram_gib_7d": 6840,
                            "physical_gpus_total": 112,
                            "active_slices_7d": 310,
                            "install_sh_downloads_total": 77,
                            "fleets_registered": 19,
                            "ci_installs_total": 5,
                            "ci_pings_total": 24,
                            "surfaces": {"cli": 80, "k8s_plugin": 50},
                            "top_gpu_models": [{"model": "NVIDIA H100 80GB HBM3", "count": 64}],
                            "top_asn_orgs": [{"asn_org": "CoreWeave", "count": 18}],
                        }).encode("utf-8")
                        self.send_response(200)
                    else:
                        body = b'{"ok":false,"error":"unauthorized"}'
                        self.send_response(401)
                elif self.path == "/api/v1/telemetry/public":
                    body = json.dumps({
                        "ok": True,
                        "human_installs_total": 130,
                        "active_installs_7d": 42,
                        "active_installs_30d": 109,
                        "physical_gpus_7d": 88,
                        "active_slices_7d": 310,
                        "install_sh_downloads": 77,
                        "fleets_registered": 19,
                        "surfaces": {"cli": 80, "k8s_plugin": 50},
                        "top_gpu_models": [{"model": "NVIDIA H100 80GB HBM3", "count": 64}],
                    }).encode("utf-8")
                    self.send_response(200)
                else:
                    body = b"{}"
                    self.send_response(404)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            base = f"http://127.0.0.1:{srv.server_port}"
            adm_rep = mod.collect_usage_report(hub_url=base, admin_token="test_adm_secret", include_external=False)
            self.assertEqual(adm_rep["telemetry_mode"], "admin")
            self.assertEqual(adm_rep["telemetry"]["physical_gpus_7d"], 88)
            txt = mod.format_report_text(adm_rep)
            self.assertIn("DAU=14 | WAU=42 | MAU=109", txt)
            self.assertIn("310 fractional slices", txt)

            pub_rep = mod.collect_usage_report(hub_url=base, admin_token="wrong_token", include_external=False)
            self.assertEqual(pub_rep["telemetry_mode"], "public")
            self.assertEqual(pub_rep["telemetry"]["active_installs_7d"], 42)
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
