import tempfile
import unittest
import contextlib
import io
import json
from pathlib import Path

from open_vgpu.cli import main, parser, sync_connection
from open_vgpu.service import Service
from open_vgpu.store import Store
from tests.test_authority import Backend, Clock


class CliTests(unittest.TestCase):
    def test_confidential_reserve_stops_before_gpu_inventory_or_allocation(self):
        with tempfile.TemporaryDirectory() as folder:
            stderr, stdout = io.StringIO(), io.StringIO()
            with contextlib.redirect_stderr(stderr), contextlib.redirect_stdout(stdout):
                result = main(["--state-dir", folder, "--allocation-authority", "standalone", "reserve",
                               "--resource", "GPU-aaaa", "--mode", "exclusive_gpu", "--ttl-seconds", "60",
                               "--required-privacy", "host_confidential"])
            self.assertEqual(result, 1)
            self.assertEqual(json.loads(stderr.getvalue())["error"]["code"], "privacy_unavailable")
            self.assertEqual(stdout.getvalue(), "")
            with Store(Path(folder) / "authority.sqlite3").connection() as db:
                self.assertEqual(db.execute("SELECT count(*) FROM leases").fetchone()[0], 0)
                self.assertIsNone(db.execute("SELECT value FROM meta WHERE key='inventory'").fetchone())

    def test_connection_flags_bind_scope_and_explicit_window(self):
        args = parser().parse_args(["connection", "connect", "--platform-url", "https://platform.example",
                                    "--namespace", "ns", "--pool", "pool", "--node", "node", "--token-file", "cloud.token",
                                    "--bridge-token-file", "bridge.token", "--available-until", "1234", "--allow-qualified-jobs"])
        self.assertEqual(args.required_compensation, "CashUSD")
        self.assertEqual(args.node_identity_file, "/var/lib/nodus/node.json")
        self.assertEqual(args.available_until, 1234)

    def test_share_help_lists_off_action(self):
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout), self.assertRaises(SystemExit) as exit_:
            parser().parse_args(["share", "--help"])
        self.assertEqual(exit_.exception.code, 0)
        self.assertIn("100% local", stdout.getvalue())

    def test_unexpected_connection_failure_revokes_runtime_admission_in_memory(self):
        class Broken:
            def sync(self):
                raise ValueError("malformed external protocol")
        class Healthy:
            def sync(self):
                return {"connected": True, "active": True}
        with tempfile.TemporaryDirectory() as folder:
            clock = Clock()
            service = Service(Store(Path(folder) / "authority.sqlite3"), Backend(clock), clock=clock, bridge_enabled=True)
            service.bridge_policy(enabled=True, policy_revision=1, authorization_id="auth", consent_reference="consent", expires_at=2000)
            claim = service.bridge_claim(platform_lease_id="platform", platform_epoch=1, policy_revision=1, idempotency_key="platform")
            values = {"platform_lease_id": "platform", "platform_epoch": 1, "generation": claim["generation"]}
            self.assertTrue(service.bridge_check(**values)["authorized"])
            result = sync_connection(service, Broken())
            self.assertFalse(result["active"])
            self.assertFalse(service.bridge_status()["available"])
            self.assertFalse(service.bridge_check(**values)["authorized"])
            self.assertTrue(service.bridge_inspect(platform_lease_id="platform", platform_epoch=1)["held"])
            sync_connection(service, Healthy())
            self.assertFalse(service.bridge_check(**values)["authorized"])
            self.assertFalse(service.bridge_policy_state()["enabled"])


if __name__ == "__main__":
    unittest.main()
