"""CPU unit tests for open-source open-vgpu workflows and Part 2 extension seam."""
from __future__ import annotations

import json
import os
import socket
import socketserver
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler
from pathlib import Path

from open_vgpu.cli import main as cli_main
from open_vgpu.errors import Error
from open_vgpu.extension import EXTENSION_API_VERSION, prepare_connect, probe_extension
from open_vgpu.model import CleanupProof, Resource, Snapshot
from open_vgpu.service import Service
from open_vgpu.simple import mig_reset, mig_split, quickstart, run_local_serve, run_local_train
from open_vgpu.store import Store


class _FakeBackend:
    allocation_authority = "standalone"

    def __init__(self):
        self.mig_enabled = False
        self.profiles = []
        self.started = []

    def inventory(self):
        import time
        gpu_modes = ("gpu_configuration",) if self.mig_enabled else ("exclusive_gpu", "gpu_configuration")
        resources = [
            Resource(id="host-1", kind="host", parent=None, healthy=True, modes=("exclusive_host",)),
            Resource(id="GPU-1111", kind="gpu", parent="host-1", device_uuid="GPU-1111", name="A100",
                     memory_bytes=40 * 1024**3, modes=gpu_modes, healthy=True, details={"index": 0}),
        ]
        for i, prof in enumerate(self.profiles):
            resources.append(Resource(
                id=f"MIG-1111-{i}", kind="partition", parent="GPU-1111", device_uuid=f"MIG-1111-{i}",
                name=prof, memory_bytes=20 * 1024**3, modes=("hardware_partition",), healthy=True,
                details={"profile": prof},
            ))
        return Snapshot(host_id="host-1", observed_at=time.time(), resources=tuple(resources))

    def validate_workload(self, workload, lease):
        return workload

    def start(self, lease):
        self.started.append((lease["id"], lease.get("workload")))
        return {"lease_id": lease["id"], "generation": lease["generation"], "container_id": f"cid-{lease['id']}"}

    def configure_mig(self, lease, plan):
        self.mig_enabled = bool(plan.get("enabled"))
        self.profiles = list(plan.get("profiles", []))
        return self.inventory()

    def drain(self, lease):
        return None

    def cleanup(self, lease, *args, **kwargs):
        import time
        return CleanupProof(clean=True, observed_at=time.time(), lease_id=lease["id"],
                            generation=lease["generation"], resource_ids=tuple(lease["resources"]), evidence={})


class TestOSSExtensionAndSimpleWorkflows(unittest.TestCase):
    def test_probe_extension_absent_and_present(self):
        with tempfile.TemporaryDirectory() as td:
            sock_path = str(Path(td) / "ext.sock")
            absent = probe_extension(sock_path)
            self.assertEqual(absent["api_version"], EXTENSION_API_VERSION)
            self.assertFalse(absent["installed"])
            self.assertEqual(absent["edition"], "open_source_core")

            # Start a tiny mock Unix HTTP extension server
            class H(BaseHTTPRequestHandler):
                def log_message(self, *a): pass
                def do_GET(self):
                    body = json.dumps({"version": "0.2.0", "features": ["vgpu", "enclave", "idle_harvester"]}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

            class UServer(socketserver.UnixStreamServer):
                pass

            srv = UServer(sock_path, H)
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                present = probe_extension(sock_path)
                self.assertTrue(present["installed"])
                self.assertTrue(present["healthy"])
                self.assertEqual(present["edition"], "nodus_fabric")
                self.assertIn("vgpu", present["features"])
            finally:
                srv.shutdown()
                srv.server_close()

    def test_prepare_connect_handoff(self):
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(Error):
                prepare_connect(Path(td), enrollment_token="bad_tok")
            res = prepare_connect(
                Path(td) / "it's a dir",
                enrollment_token="nodus_et_0123456789abcdef0123456789",
                platform_url="https://api.nodus-compute.ai",
                share_idle=True,
            )
            self.assertEqual(res["mode"], "Execute")
            self.assertIn("/install/nodus-fabric.sh", res["install_fabric_command"])
            self.assertIn("/install/nodusd.sh", res["install_fabric_command"])
            # TOK assignment + header expansion must evaluate cleanly even with quotes/spaces in state_dir.
            tok_assign = res["install_fabric_command"].split("; ", 1)[0]
            shown = subprocess.run(
                ["sh", "-c", f'{tok_assign}; printf "%s" "Authorization: Bearer $(cat "$TOK")"'],
                capture_output=True, text=True, check=True,
            ).stdout
            self.assertEqual(shown, "Authorization: Bearer " + Path(res["bootstrap_token_file"]).read_text().strip())
            self.assertTrue(Path(res["nodusd_env_file"]).is_file())
            self.assertEqual(os.stat(res["bridge_token_file"]).st_mode & 0o777, 0o600)

    def test_simple_mig_train_and_serve(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td)
            backend = _FakeBackend()
            (p / "state").mkdir()
            service = Service(Store(p / "state" / "authority.sqlite3"), backend)

            # One-command MIG split & reset
            sp = mig_split(service, gpu_selector="0", profiles=["3g.20gb", "3g.20gb"])
            self.assertEqual(sp["profiles"], ["3g.20gb", "3g.20gb"])
            self.assertTrue(backend.mig_enabled)

            # One-command local training on MIG partition
            code_dir = p / "code"
            code_dir.mkdir()
            (code_dir / "train.py").write_text("print('ok')\n")
            out_dir = p / "outputs"
            tr = run_local_train(
                service,
                gpu_selector="MIG-1111-0",
                image="pytorch/pytorch@sha256:" + "a" * 64,
                code_directory=str(code_dir),
                script="train.py",
                output_directory=str(out_dir),
            )
            self.assertEqual(tr["mode"], "hardware_partition")
            self.assertEqual(tr["lease"]["state"], "active")
            service.release(tr["lease"]["id"], generation=tr["lease"]["generation"], request_key="rel-train")

            # Reset MIG back to whole GPU
            rs = mig_reset(service, gpu_selector="0")
            self.assertFalse(rs["mig_enabled"])

            # One-command local vLLM serve on whole GPU
            model_dir = p / "model"
            model_dir.mkdir()
            (model_dir / "config.json").write_text("{}\n")
            sv = run_local_serve(service, gpu_selector="0", engine="vllm", model_directory=str(model_dir), host_port=18123)
            self.assertEqual(sv["engine"], "vllm")
            self.assertEqual(sv["endpoint"], "http://127.0.0.1:18123/v1")

    def test_cli_quickstart_and_connect(self):
        with tempfile.TemporaryDirectory() as td:
            self.assertEqual(cli_main(["--state-dir", td, "quickstart"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "connect", "--token", "nodus_et_0123456789abcdef0123456789"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "login", "--api-key", "nodus_key_0123456789abcdef", "--namespace", "my-team"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "submit", "--name", "burst-1", "--image", "pytorch/pytorch:latest",
                                       "--gpu", "a100", "--interruptible", "--dry-run", "--", "python3", "train.py"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "share", "on", "--token", "nodus_et_0123456789abcdef0123456789"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "share", "status"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "share", "off"]), 0)
            from open_vgpu.dashboard import HTML
            self.assertIn("open-vgpu", HTML)
            self.assertIn("Burst Overflow", HTML)
            self.assertIn("Share Idle GPUs (Nodus Fabric)", HTML)
            self.assertEqual(cli_main(["--state-dir", td, "slice", "create", "--gpu", "0", "--mem", "12g", "--gpu-total-mb", "40960"]), 0)
            self.assertEqual(cli_main(["--state-dir", td, "slice", "list", "--active"]), 0)
            from open_vgpu.vgpu_oss import OpenVGPUManager
            mgr = OpenVGPUManager(Path(td))
            self.assertEqual(mgr.committed_mb(0), 12288)
            with self.assertRaises(Error):
                mgr.create(gpu_index=0, mem_limit_mb=30000, gpu_total_mb=40960)


if __name__ == "__main__":
    unittest.main()
