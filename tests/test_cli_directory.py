"""Customer-outcome tests for the 8-command progressive-disclosure CLI directory and ergonomic workflows."""
from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from open_vgpu.cdi import CDI_KIND, CDI_SPEC_VERSION
from open_vgpu.cli import main as cli_main, parser
from open_vgpu.errors import Error
from open_vgpu.service import Service
from open_vgpu.simple import mig_list, mig_split
from open_vgpu.store import Store
from open_vgpu.vgpu_oss import OpenVGPUManager, parse_mem_mb, parse_sm_pct
from tests.test_oss_workflows import _FakeBackend
from tests.test_security_hardening import HARDENED_MANIFEST_YAML
from tests.test_telemetry_and_fleet import _MockFleetHub


class TestCLIDirectoryAndErgonomics(unittest.TestCase):
    def _run_cli(self, argv: list[str]) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        env_override = {} if "OPEN_VGPU_NO_ANALYTICS" in os.environ else {"OPEN_VGPU_NO_ANALYTICS": "1"}
        with mock.patch.dict(os.environ, env_override), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            rc = cli_main(argv)
        return rc, out.getvalue(), err.getvalue()

    def test_progressive_disclosure_directory_and_daemon_plumbing_help(self) -> None:
        primary_commands = ("run", "status", "slice", "mig", "audit", "ui", "share", "cloud")
        plumbing_commands = (
            "serve",
            "doctor",
            "inventory",
            "reconcile",
            "telemetry",
            "crypto",
            "connection",
            "reserve",
            "start",
            "drain",
            "release",
            "configure",
            "adopt-partitions",
            "recover",
            "native-handoff",
            "native-return",
        )

        rc_empty, out_empty, err_empty = self._run_cli([])
        self.assertEqual(rc_empty, 0)
        self.assertEqual(err_empty, "")

        rc_help, out_help, err_help = self._run_cli(["--help"])
        self.assertEqual(rc_help, 0)
        self.assertEqual(err_help, "")
        self.assertEqual(out_empty, out_help)

        parse_buf = io.StringIO()
        with contextlib.redirect_stdout(parse_buf), self.assertRaises(SystemExit) as exit_ctx:
            parser().parse_args(["--help"])
        self.assertEqual(exit_ctx.exception.code, 0)
        self.assertEqual(parse_buf.getvalue(), out_help)

        lines = out_help.strip().splitlines()
        self.assertLess(len(lines), 40)
        for cmd in primary_commands:
            self.assertRegex(out_help, rf"(?m)^\s+{cmd}\s+")
        for example in (
            "open-vgpu run -g 0 -m 12g -- python3 train.py",
            "open-vgpu audit -f deploy.yaml",
            "open-vgpu status --table",
            "open-vgpu daemon --help",
        ):
            self.assertIn(example, out_help)
        for hidden in ("native-handoff", "adopt-partitions", "native-return"):
            self.assertNotIn(hidden, out_help)

        daemon_buf = io.StringIO()
        with contextlib.redirect_stdout(daemon_buf), self.assertRaises(SystemExit) as daemon_exit:
            parser().parse_args(["daemon", "--help"])
        self.assertEqual(daemon_exit.exception.code, 0)
        daemon_help = daemon_buf.getvalue()
        for cmd in plumbing_commands:
            self.assertIn(cmd, daemon_help)

    def test_run_and_exec_percentage_mem_sm_cap_env_scrubbing_and_cleanup(self) -> None:
        self.assertEqual(parse_mem_mb("50%", gpu_total_mb=24576), 12288)
        self.assertIsNone(parse_sm_pct(None))
        self.assertIsNone(parse_sm_pct(""))
        self.assertEqual(parse_sm_pct("40%"), 40)
        self.assertEqual(parse_sm_pct(100), 100)
        for bad_sm in ("0", "101", "101%", "-5", "abc", True):
            with self.assertRaises(Error):
                parse_sm_pct(bad_sm)  # type: ignore[arg-type]
        for bad_mem in ("0%", "150%", "-10%"):
            with self.assertRaises(Error):
                parse_mem_mb(bad_mem, gpu_total_mb=24576)

        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state = base / "state"
            shim_dir = state / "bin"
            shim_dir.mkdir(parents=True)
            fake_shim = shim_dir / "libopenvgpu.so"
            fake_shim.write_bytes(b"shim-stub")

            env_out = base / "captured_env.json"
            probe_script = base / "probe.py"
            probe_script.write_text(
                "import json, os, pathlib, sys\n"
                "keys = ('VGPU_MEM_LIMIT_MB', 'VGPU_SM_LIMIT', 'CUDA_DEVICE_SM_LIMIT',\n"
                "        'VGPU_COMPUTE_PCT', 'VGPU_COMPUTE_ENFORCE', 'LD_AUDIT', 'CUDA_VISIBLE_DEVICES')\n"
                "pathlib.Path(sys.argv[1]).write_text(json.dumps({k: os.environ.get(k) for k in keys}))\n",
                encoding="utf-8",
            )

            hostile_env = {
                **os.environ,
                "OPEN_VGPU_NO_ANALYTICS": "1",
                "LD_AUDIT": "/tmp/hostile_audit.so",
                "CUDA_DEVICE_SM_LIMIT": "99",
                "VGPU_SM_LIMIT": "99",
                "VGPU_COMPUTE_PCT": "99",
                "VGPU_COMPUTE_ENFORCE": "1",
            }
            with mock.patch("open_vgpu.vgpu_oss.ensure_open_shim", return_value=fake_shim), mock.patch.dict(
                os.environ, hostile_env, clear=True
            ):
                rc, _, err = self._run_cli(
                    [
                        "--state-dir",
                        str(state),
                        "run",
                        "-g",
                        "0",
                        "-m",
                        "50%",
                        "--sm",
                        "40%",
                        "--name",
                        "train-slice",
                        "--gpu-total-mb",
                        "24576",
                        "--",
                        sys.executable,
                        str(probe_script),
                        str(env_out),
                    ]
                )
                self.assertEqual(rc, 0, err)
                captured = json.loads(env_out.read_text(encoding="utf-8"))
                self.assertEqual(captured["VGPU_MEM_LIMIT_MB"], "12288")
                self.assertEqual(captured["VGPU_SM_LIMIT"], "40")
                self.assertEqual(captured["CUDA_DEVICE_SM_LIMIT"], "40")
                self.assertEqual(captured["CUDA_VISIBLE_DEVICES"], "0")
                self.assertIsNone(captured["LD_AUDIT"])
                self.assertIsNone(captured["VGPU_COMPUTE_PCT"])
                self.assertIsNone(captured["VGPU_COMPUTE_ENFORCE"])

                mgr = OpenVGPUManager(state)
                self.assertEqual(mgr.committed_mb(0), 0)
                records = mgr.list_slices(active_only=False)
                self.assertEqual(len(records), 1)
                self.assertEqual(records[0]["state"], "stopped")
                self.assertEqual(records[0]["name"], "train-slice")
                self.assertEqual(records[0]["sm_limit_pct"], 40)

                env_out_exec = base / "captured_exec.json"
                rc_exec, _, err_exec = self._run_cli(
                    [
                        "--state-dir",
                        str(state),
                        "exec",
                        "-g",
                        "0",
                        "-m",
                        "4g",
                        "--sm",
                        "100%",
                        "--gpu-total-mb",
                        "24576",
                        "--",
                        sys.executable,
                        str(probe_script),
                        str(env_out_exec),
                    ]
                )
                self.assertEqual(rc_exec, 0, err_exec)
                captured_exec = json.loads(env_out_exec.read_text(encoding="utf-8"))
                self.assertEqual(captured_exec["VGPU_MEM_LIMIT_MB"], "4096")
                self.assertIsNone(captured_exec["VGPU_SM_LIMIT"])
                self.assertIsNone(captured_exec["CUDA_DEVICE_SM_LIMIT"])
                self.assertEqual(mgr.committed_mb(0), 0)

    def test_ergonomic_subcommands_and_legacy_backward_compatibility(self) -> None:
        hub = _MockFleetHub()
        try:
            with tempfile.TemporaryDirectory() as td:
                base = Path(td)
                state = base / "state"
                state.mkdir(mode=0o700)
                os.chmod(state, 0o700)

                shim_dir = base / "lib"
                shim_dir.mkdir(mode=0o700)
                os.chmod(shim_dir, 0o700)
                shim = shim_dir / "libopenvgpu.so"
                shim.write_bytes(b"\x7fELF-stub")
                os.chmod(shim, 0o755)

                manifest = base / "deploy.yaml"
                manifest.write_text(HARDENED_MANIFEST_YAML, encoding="utf-8")

                # 1. slice cdi with -g, --slices, --total-mb, -o
                cdi_file = base / "open-vgpu-cdi.json"
                rc, out, err = self._run_cli(
                    [
                        "--state-dir",
                        str(state),
                        "slice",
                        "cdi",
                        "-g",
                        "0",
                        "--slices",
                        "4",
                        "--total-mb",
                        "24576",
                        "-o",
                        str(cdi_file),
                    ]
                )
                self.assertEqual(rc, 0, err)
                cdi_doc = json.loads(out)
                self.assertEqual(cdi_doc["cdiVersion"], CDI_SPEC_VERSION)
                self.assertEqual(cdi_doc["kind"], CDI_KIND)
                self.assertEqual(len(cdi_doc["devices"]), 4)
                self.assertEqual(json.loads(cdi_file.read_text(encoding="utf-8")), cdi_doc)

                # 2. mig list via CLI and against populated _FakeBackend
                rc, out, err = self._run_cli(["--state-dir", str(state), "mig", "list"])
                self.assertEqual(rc, 0, err)
                mig_doc = json.loads(out)
                self.assertIn("gpus", mig_doc)
                self.assertIn("partitions", mig_doc)

                fake_backend = _FakeBackend()
                fake_service = Service(Store(base / "mig-authority.sqlite3"), fake_backend)
                mig_split(fake_service, gpu_selector="0", profiles=["3g.20gb", "3g.20gb"])
                populated_mig = mig_list(fake_service, gpu_selector="0")
                self.assertEqual(populated_mig["gpu_count"], 1)
                self.assertEqual(populated_mig["partition_count"], 2)

                # 3. audit -f <manifest> -j and legacy security-audit
                clean_audit_env = {
                    "PATH": str(base),
                    "HOME": str(base),
                    "OPEN_VGPU_NO_ANALYTICS": "1",
                }
                with mock.patch.dict(os.environ, clean_audit_env, clear=True):
                    rc, out, err = self._run_cli(
                        [
                            "--state-dir",
                            str(state),
                            "audit",
                            "-f",
                            str(manifest),
                            "--shim-path",
                            str(shim),
                            "-j",
                        ]
                    )
                    self.assertEqual(rc, 0, f"stdout={out}\nstderr={err}")
                    audit_doc = json.loads(out)
                    self.assertEqual(audit_doc["checks_by_id"]["k8s_manifest_posture"]["status"], "PASS")

                    rc_leg_audit, out_leg_audit, err_leg_audit = self._run_cli(
                        [
                            "--state-dir",
                            str(state),
                            "security-audit",
                            "--manifest",
                            str(manifest),
                            "--shim-path",
                            str(shim),
                            "--json",
                        ]
                    )
                    self.assertEqual(rc_leg_audit, 0, f"stdout={out_leg_audit}\nstderr={err_leg_audit}")
                    self.assertEqual(
                        json.loads(out_leg_audit)["checks_by_id"]["k8s_manifest_posture"]["status"],
                        "PASS",
                    )

                # 4. ui link, ui status, ui unlink and legacy link
                rc, out, err = self._run_cli(
                    ["--state-dir", str(state), "ui", "link", "--hub-url", hub.base_url, "--name", "dir-fleet"]
                )
                self.assertEqual(rc, 0, err)
                self.assertTrue(json.loads(out)["ok"])

                rc, out, err = self._run_cli(["--state-dir", str(state), "ui", "status"])
                self.assertEqual(rc, 0, err)
                self.assertTrue(json.loads(out)["linked"])

                rc, out, err = self._run_cli(["--state-dir", str(state), "link", "--status"])
                self.assertEqual(rc, 0, err)
                self.assertTrue(json.loads(out)["linked"])

                rc, out, err = self._run_cli(["--state-dir", str(state), "ui", "unlink"])
                self.assertEqual(rc, 0, err)
                self.assertTrue(json.loads(out)["unlinked"])

                # 5. cloud login, cloud submit --dry-run, cloud license status, and legacy login
                rc, out, err = self._run_cli(
                    ["--state-dir", str(state), "cloud", "login", "--api-key", "nodus_key_0123456789abcdef"]
                )
                self.assertEqual(rc, 0, err)
                self.assertEqual(json.loads(out)["namespace"], "default")

                rc, out, err = self._run_cli(
                    [
                        "--state-dir",
                        str(state),
                        "cloud",
                        "submit",
                        "--name",
                        "overflow-1",
                        "--image",
                        "pytorch/pytorch:latest",
                        "--dry-run",
                        "--",
                        "python3",
                        "train.py",
                    ]
                )
                self.assertEqual(rc, 0, err)
                self.assertEqual(json.loads(out)["manifest"]["metadata"]["name"], "overflow-1")

                rc, out, err = self._run_cli(["--state-dir", str(state), "cloud", "license", "status"])
                self.assertEqual(rc, 0, err)
                self.assertEqual(json.loads(out)["tier"], "open_vgpu_core")

                rc, out, err = self._run_cli(
                    ["--state-dir", str(state), "login", "--api-key", "nodus_key_abcdef0123456789"]
                )
                self.assertEqual(rc, 0, err)

                # 6. slice create (-g/-m/--sm), status --table, default status JSON, and legacy slice run
                rc, out, err = self._run_cli(
                    [
                        "--state-dir",
                        str(state),
                        "slice",
                        "create",
                        "-g",
                        "0",
                        "-m",
                        "8g",
                        "--sm",
                        "50%",
                        "--name",
                        "notebook-a",
                        "--gpu-total-mb",
                        "24576",
                    ]
                )
                self.assertEqual(rc, 0, err)
                created_slice = json.loads(out)
                self.assertEqual(created_slice["mem_limit_mb"], 8192)
                self.assertEqual(created_slice["sm_limit_pct"], 50)

                rc, table_out, err = self._run_cli(["--state-dir", str(state), "status", "--table"])
                self.assertEqual(rc, 0, err)
                self.assertIn("notebook-a", table_out)
                self.assertIn("8192 MiB", table_out)
                self.assertIn("50%", table_out)
                self.assertIn("open_vgpu_core", table_out)

                rc, json_status_out, err = self._run_cli(["--state-dir", str(state), "status"])
                self.assertEqual(rc, 0, err)
                self.assertIn("leases", json.loads(json_status_out))

                rc, _, err = self._run_cli(
                    ["--state-dir", str(state), "slice", "stop", created_slice["slice_id"]]
                )
                self.assertEqual(rc, 0, err)

                with mock.patch("open_vgpu.vgpu_oss.ensure_open_shim", return_value=shim):
                    rc_legacy_run, _, err_legacy_run = self._run_cli(
                        [
                            "--state-dir",
                            str(state),
                            "slice",
                            "run",
                            "--gpu",
                            "0",
                            "--mem",
                            "2g",
                            "--gpu-total-mb",
                            "24576",
                            "--",
                            sys.executable,
                            "-c",
                            "raise SystemExit(0)",
                        ]
                    )
                self.assertEqual(rc_legacy_run, 0, err_legacy_run)

                # 7. daemon telemetry status forwards --state-dir and dispatches cleanly
                rc, out, err = self._run_cli(["--state-dir", str(state), "daemon", "telemetry", "status"])
                self.assertEqual(rc, 0, err)
                self.assertEqual(json.loads(out)["sample_payload"]["schema"], "open_vgpu.telemetry.v1")
        finally:
            hub.close()


if __name__ == "__main__":
    unittest.main()
