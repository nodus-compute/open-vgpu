"""An actual offline wheel install, activation and safe uninstall in temp dirs."""
import hashlib
import fcntl
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest

from open_vgpu import __version__
from open_vgpu.authority_fence import AuthorityFence
from open_vgpu.service import Service
from open_vgpu.store import Store
from tests.test_authority import Backend, Clock

ROOT = Path(__file__).resolve().parents[1]


class DistributionTests(unittest.TestCase):
    def test_schema4_refuses_published_dev14_without_changing_ownership(self):
        self.schema_downgrade("NODUS_PARTITION_LEGACY_WHEEL",
            "8ef7558a94a52f9ecb1319fa18431b727c7f9021e5d9134b99edb0f520efc625", "4")

    def test_schema5_refuses_published_dev15_without_changing_policy_or_ownership(self):
        self.schema_downgrade("NODUS_POLICY_LEGACY_WHEEL",
            "ea5d0929d5039cac947a2f28d90c038b9720fb978e07b985a880fd2d3ccdda05", "5")

    def schema_downgrade(self, variable, legacy_sha, schema):
        legacy_path = os.environ.get(variable)
        if not legacy_path:
            self.skipTest("offline published wheel required for schema"+schema+" downgrade verification: "+variable)
        legacy = Path(legacy_path).resolve()
        self.assertEqual(hashlib.sha256(legacy.read_bytes()).hexdigest(), legacy_sha)
        spec = importlib.util.spec_from_file_location("build_partition_compatibility", ROOT / "build_backend.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        # The real registry requires private, non-writable ancestry, unlike /tmp.
        with tempfile.TemporaryDirectory(prefix=".nodus-downgrade-", dir=Path.home().resolve()) as folder:
            base = Path(folder)
            wheel = base / "wheels" / builder.build_wheel(base / "wheels")
            prefix, state = base / "install", base / "state"
            command = [sys.executable, str(ROOT / "tools/install.py")]
            common = ["--prefix", str(prefix), "--state-dir", str(state)]
            for candidate in (legacy, wheel):
                installed = subprocess.run([*command, "install", *common, "--wheel", str(candidate)],
                                           capture_output=True, text=True, timeout=90)
                self.assertEqual(installed.returncode, 0, installed.stderr)
            clock = Clock()
            service = Service(Store(state / "authority.sqlite3"), Backend(clock), clock=clock)
            registry = base / "registry" / "fence.json"
            service.store.fence = AuthorityFence(registry, service.store.path)
            keeper = sqlite3.connect(service.store.path)
            try:
                keeper.execute("PRAGMA journal_mode=WAL")
                keeper.execute("PRAGMA wal_autocheckpoint=0")
                service.partitions.ensure_durable()
                held = service.reserve(resources=["GPU-aaaa"], mode="exclusive_gpu",
                                       expires_at=1100, request_key="schema4-held")
                if schema == "5":
                    from open_vgpu.partition_policy import PartitionPolicy
                    from tests.test_partition_policy import grant, NODE
                    from tests.test_mig_binding import BOOT
                    policy=PartitionPolicy(service,identity=lambda:{"node_id":NODE,"host_epoch":0},
                        local_images=lambda:None,boot_id=BOOT,boottime_ns=lambda:10_000_000_000)
                    service.bridge_enabled=True
                    policy.update(action="grant",context=policy.context,node_id=NODE,host_epoch=0,stream_epoch=1,
                        grant=grant(),freshness={"echoed_boottime_ns":10_000_000_000,"valid_for_ns":30_000_000_000,
                                                 "available_until_unix_millis":2000000})
                self.assertEqual(keeper.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0], schema)
                self.assertGreater((state / "authority.sqlite3-wal").stat().st_size, 32)
                before = list(keeper.iterdump())
                fence = registry.read_bytes()
                current = os.readlink(prefix / "current")
                manifest = (prefix / "installation.json").read_bytes()
                attempts = [
                    ["activate", *common, "--release", legacy_sha[:20]],
                    ["install", *common, "--wheel", str(legacy)],
                    ["install", "--prefix", str(base / "new-install"), "--state-dir", str(state),
                     "--wheel", str(legacy)],
                ]
                for args in attempts:
                    with self.subTest(action=args[:2]):
                        refused = subprocess.run([*command, *args], capture_output=True, text=True, timeout=90)
                        self.assertNotEqual(refused.returncode, 0)
                        self.assertIn("candidate cannot open the current authority state", refused.stderr)
                        self.assertEqual(os.readlink(prefix / "current"), current)
                        self.assertEqual((prefix / "installation.json").read_bytes(), manifest)
                        self.assertEqual(list(keeper.iterdump()), before)
                        self.assertEqual(registry.read_bytes(), fence)
                        self.assertEqual(service.get(held["id"])["state"], "reserved")
                self.assertFalse((base / "new-install").exists())
            finally:
                keeper.close()

    def test_locked_sqlite_compatibility_snapshot_has_deadline(self):
        spec = importlib.util.spec_from_file_location("installer_deadline", ROOT / "tools/install.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        with tempfile.TemporaryDirectory() as folder:
            state = Path(folder)
            database = state / "authority.sqlite3"
            owner = sqlite3.connect(database)
            try:
                owner.execute("CREATE TABLE history(value TEXT)")
                owner.execute("INSERT INTO history VALUES ('retained')")
                owner.commit()
                before = database.read_bytes()
                owner.execute("BEGIN EXCLUSIVE")
                started = time.monotonic()
                with self.assertRaisesRegex(RuntimeError, "state snapshot timed out; activation refused"):
                    installer.state_compatible(sys.executable, state, snapshot_timeout=0.15)
                self.assertLess(time.monotonic() - started, 1.5)
                self.assertTrue(owner.in_transaction)
                self.assertEqual(database.read_bytes(), before)
                self.assertEqual(owner.execute("SELECT value FROM history").fetchone(), ("retained",))
            finally:
                owner.close()

    def test_schema2_refuses_published_dev1_before_daemon_stop(self):
        # Supply the public immutable wheel offline. No test downloads and no
        # synthetic older implementation may stand in for this compatibility gate.
        legacy_path = os.environ.get("NODUS_DISTRIBUTION_LEGACY_WHEEL")
        if not legacy_path:
            self.skipTest("offline published dev1 wheel required for artifact compatibility qualification")
        legacy = Path(legacy_path).resolve()
        legacy_sha = "af84d890e652c6a62ae7b1672703691db8eb99df1f65920a2a5d3a34c49e67f9"
        self.assertEqual(hashlib.sha256(legacy.read_bytes()).hexdigest(), legacy_sha)
        spec = importlib.util.spec_from_file_location("build_compatibility", ROOT / "build_backend.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            wheel = base / "wheels" / builder.build_wheel(base / "wheels")
            prefix, state = base / "install", base / "state"
            common = [sys.executable, str(ROOT / "tools/install.py")]
            def install(action, *extra):
                return subprocess.run([*common, action, "--prefix", str(prefix), "--state-dir", str(state), *extra],
                                      capture_output=True, text=True, timeout=90)
            for candidate in (legacy, wheel):
                result = install("install", "--wheel", str(candidate))
                self.assertEqual(result.returncode, 0, result.stderr)
            current = json.loads(result.stdout)["release"]
            environment = {k: v for k, v in os.environ.items() if k not in {"PYTHONPATH", "PYTHONHOME"}}
            def status():
                return subprocess.run([str(prefix / "current/bin/open-vgpu"), "--state-dir", str(state), "status"],
                                      capture_output=True, text=True, env=environment, cwd=base)
            self.assertEqual(status().returncode, 0)
            self.assertEqual(install("activate", "--release", legacy_sha[:20]).returncode, 0)
            self.assertEqual(status().returncode, 0)  # Real schema1 rollback remains supported.
            self.assertEqual(install("activate", "--release", current).returncode, 0)
            # Keep the schema2 update in WAL: copying only the main database must
            # never incorrectly admit the older schema1 implementation.
            keeper = sqlite3.connect(state / "authority.sqlite3")
            try:
                keeper.execute("PRAGMA journal_mode=WAL")
                keeper.execute("PRAGMA wal_autocheckpoint=0")
                Service(Store(state / "authority.sqlite3"), object()).record_connection_attempt({"synthetic_fixture": True})
                self.assertTrue((state / "authority.sqlite3-wal").stat().st_size > 32)
                before = dict(keeper.execute("SELECT key,value FROM meta"))
                self.assertEqual(before["schema_version"], "2")
                active = os.readlink(prefix / "current")
                manifest = (prefix / "installation.json").read_bytes()
                with (state / "daemon.lock").open("a") as daemon:
                    fcntl.flock(daemon.fileno(), fcntl.LOCK_EX)
                    for action, extra in (("activate", ["--release", legacy_sha[:20]]),
                                          ("install", ["--wheel", str(legacy)])):
                        refused = install(action, *extra)
                        self.assertNotEqual(refused.returncode, 0)
                        self.assertIn("candidate cannot open the current authority state", refused.stderr)
                        self.assertNotIn("stop the daemon", refused.stderr)
                    # Also exercise a not-yet-installed wheel's temporary probe.
                    other_prefix = base / "new-prefix"
                    refused = subprocess.run([*common, "install", "--prefix", str(other_prefix), "--state-dir", str(state),
                                              "--wheel", str(legacy)], capture_output=True, text=True, timeout=90)
                    self.assertNotEqual(refused.returncode, 0)
                    self.assertIn("candidate cannot open the current authority state", refused.stderr)
                    self.assertFalse(other_prefix.exists())
                self.assertEqual(os.readlink(prefix / "current"), active)
                self.assertEqual((prefix / "installation.json").read_bytes(), manifest)
                self.assertEqual(dict(keeper.execute("SELECT key,value FROM meta")), before)
                self.assertEqual(status().returncode, 0)
            finally:
                keeper.close()

    def test_reproducible_build_offline_install_and_owned_uninstall(self):
        spec = importlib.util.spec_from_file_location("build_backend", ROOT / "build_backend.py")
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            name = builder.build_wheel(base / "one")
            other = builder.build_wheel(base / "two")
            self.assertEqual((base / "one" / name).read_bytes(), (base / "two" / other).read_bytes())
            wheel = base / "one" / name
            prefix, state = base / "install", base / "state"
            environment = {k: v for k, v in os.environ.items() if k not in {"PYTHONPATH", "PYTHONHOME"}}
            def installed_version():
                return subprocess.check_output([str(prefix / "current/bin/open-vgpu"), "--version"],
                                               text=True, env=environment, cwd=base).strip()
            command = [sys.executable, str(ROOT / "tools/install.py")]
            common = ["--prefix", str(prefix), "--state-dir", str(state)]
            result = subprocess.run([*command, "install", *common, "--wheel", str(wheel)], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            release = json.loads(result.stdout)["release"]
            version = installed_version()
            self.assertEqual(version, __version__)
            clock = Clock()
            service = Service(Store(state / "authority.sqlite3"), Backend(clock), clock=clock)
            lease = service.reserve(resources=["GPU-aaaa"], mode="exclusive_gpu", expires_at=1100, request_key="install-test")
            refused = subprocess.run([*command, "uninstall", *common], capture_output=True, text=True)
            self.assertNotEqual(refused.returncode, 0)
            self.assertTrue((prefix / "current/bin/open-vgpu").exists())
            service.release(lease["id"], generation=lease["generation"], request_key="clean")
            # Build a declared test-only successor and verify actual executable
            # upgrade followed by rollback to the original installed release.
            successor = base / "successor-source"
            shutil.copytree(ROOT / "src", successor / "src", ignore=shutil.ignore_patterns("__pycache__"))
            for name in ("LICENSE", "PROVENANCE.json"):
                shutil.copy2(ROOT / name, successor / name)
            init = successor / "src/open_vgpu/__init__.py"
            init.write_text(init.read_text().replace(__version__, "0.1.0.dev999"))
            builder.ROOT = successor
            builder.VERSION = "0.1.0.dev999"
            builder.DIST = f"{builder.NAME}-0.1.0.dev999.dist-info"
            builder.METADATA = builder.METADATA.replace(__version__, "0.1.0.dev999")
            next_name = builder.build_wheel(base / "next")
            upgraded = subprocess.run([*command, "install", *common, "--wheel", str(base/"next"/next_name)], capture_output=True, text=True)
            self.assertEqual(upgraded.returncode, 0, upgraded.stderr)
            self.assertEqual(installed_version(), "0.1.0.dev999")
            activated = subprocess.run([*command, "activate", *common, "--release", release], capture_output=True, text=True)
            self.assertEqual(activated.returncode, 0, activated.stderr)
            self.assertEqual(installed_version(), __version__)
            foreign = prefix / "releases" / release / "operator-data.txt"
            foreign.write_text("preserve this")
            removed = subprocess.run([*command, "uninstall", *common], capture_output=True, text=True)
            self.assertEqual(removed.returncode, 0, removed.stderr)
            self.assertTrue((state / "authority.sqlite3").exists())
            self.assertEqual(foreign.read_text(), "preserve this")
            self.assertFalse((prefix / "current").exists())


if __name__ == "__main__":
    unittest.main()
