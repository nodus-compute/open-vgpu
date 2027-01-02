"""Comprehensive security hardening tests for C11 shim, Python slice ledger, and security-audit CLI."""
from __future__ import annotations

import contextlib
import io
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from open_vgpu.cli import main as cli_main
from open_vgpu.errors import Error
from open_vgpu.security_audit import parse_k8s_manifests, run_security_audit
from open_vgpu.vgpu_oss import MAX_SLICE_MEM_MB, OpenVGPUManager, ensure_open_shim, parse_mem_mb

ROOT = Path(__file__).resolve().parents[1]


HARDENED_MANIFEST_YAML = """
apiVersion: apps/v1
kind: Deployment
metadata:
  name: qwen3-serving
spec:
  template:
    metadata:
      annotations:
        open-vgpu.nodus.ai/hardened: "true"
    spec:
      hostNetwork: false
      hostPID: false
      securityContext:
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: vllm
          image: vllm/vllm-openai:v0.9.1
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            privileged: false
          resources:
            limits:
              open-vgpu.ai/gpu: "1"
              open-vgpu.ai/gpumem: "16384"
"""

UNSAFE_MANIFEST_YAML = """
apiVersion: v1
kind: Pod
metadata:
  name: escape-pod
spec:
  hostNetwork: true
  hostPID: true
  volumes:
    - name: dockersock
      hostPath:
        path: /var/run/docker.sock
    - name: rdma
      hostPath:
        path: /dev/infiniband
  containers:
  - name: attacker
    image: ubuntu:24.04
    securityContext:
      privileged: true
"""

LEGACY_HAMI_MANIFEST_YAML = """
apiVersion: v1
kind: Pod
metadata:
  name: legacy-hami-pod
spec:
  securityContext:
    seccompProfile:
      type: RuntimeDefault
  volumes:
    - name: hami-hook
      hostPath:
        path: /usr/local/vgpu/libvgpu.so
  containers:
    - name: worker
      image: pytorch/pytorch:2.6.0
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
      resources:
        limits:
          nvidia.com/vgpu: "1"
          nvidia.com/gpumem: "8192"
"""


class TestPythonSliceHardening(unittest.TestCase):
    def test_permissions_enforced_0700_and_0600(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            state = Path(td) / "state"
            mgr = OpenVGPUManager(state)
            self.assertEqual(os.lstat(mgr.vgpu_dir).st_mode & 0o777, 0o700)

            rec = mgr.create(gpu_index=0, mem_limit_mb=4096, gpu_total_mb=24576)
            sdir = mgr.vgpu_dir / rec["slice_id"]
            self.assertEqual(os.lstat(sdir).st_mode & 0o777, 0o700)
            self.assertEqual(os.lstat(mgr.ledger_path).st_mode & 0o777, 0o600)
            self.assertEqual(os.lstat(mgr.lock_path).st_mode & 0o777, 0o600)

    def test_symlinked_ledger_and_lock_rejected_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            victim = base / "victim.json"
            victim.write_text('{"keep": true}', encoding="utf-8")

            state = base / "state"
            mgr = OpenVGPUManager(state)
            mgr.ledger_path.symlink_to(victim)
            with self.assertRaises(Error) as ctx:
                mgr.create(gpu_index=0, mem_limit_mb=1024, gpu_total_mb=16384)
            self.assertEqual(ctx.exception.code, "unsafe_slice_ledger")
            self.assertEqual(victim.read_text(encoding="utf-8"), '{"keep": true}')

            mgr.ledger_path.unlink()
            mgr.lock_path.unlink(missing_ok=True)
            mgr.lock_path.symlink_to(victim)
            with self.assertRaises(Error) as lock_ctx:
                mgr.create(gpu_index=0, mem_limit_mb=1024, gpu_total_mb=16384)
            self.assertEqual(lock_ctx.exception.code, "unsafe_slice_ledger")
            self.assertEqual(victim.read_text(encoding="utf-8"), '{"keep": true}')

            sym_state = base / "sym_state"
            sym_state.symlink_to(state)
            with self.assertRaises(Error) as st_ctx:
                OpenVGPUManager(sym_state)
            self.assertEqual(st_ctx.exception.code, "unsafe_state_dir")

    def test_bounds_validation_for_gpu_index_and_mem_limit_mb(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            mgr = OpenVGPUManager(Path(td))
            for bad_gpu in (-1, -99, True, False):
                with self.assertRaises(Error) as ctx:
                    mgr.create(gpu_index=bad_gpu, mem_limit_mb=1024, gpu_total_mb=24576)  # type: ignore[arg-type]
                self.assertEqual(ctx.exception.code, "invalid_request")

            for bad_mem in (0, -512, MAX_SLICE_MEM_MB + 1, True, False):
                with self.assertRaises(Error) as ctx:
                    mgr.create(gpu_index=0, mem_limit_mb=bad_mem, gpu_total_mb=MAX_SLICE_MEM_MB * 2)  # type: ignore[arg-type]
                self.assertEqual(ctx.exception.code, "invalid_request")

            with self.assertRaises(Error):
                parse_mem_mb("99999t")
            self.assertEqual(parse_mem_mb("16t"), MAX_SLICE_MEM_MB)

    def test_slice_rejects_ambiguous_preload_paths_before_build_or_launch(self) -> None:
        env = {"OPEN_VGPU_REBUILD_SHIM": "1", "OPEN_VGPU_SHIM_PATH": ""}
        names = ("GPU Jobs", "gpu:jobs", "gpu\tjobs", "gpu\njobs", "job-$ORIGIN", "job-${LIB}", "$PLATFORM-run")
        with tempfile.TemporaryDirectory() as td, mock.patch.dict(os.environ, env):
            for name in names:
                with self.subTest(name=name):
                    manager = OpenVGPUManager(Path(td) / name)
                    with (
                        mock.patch("subprocess.run", side_effect=AssertionError("unexpected shim build")) as build,
                        mock.patch("subprocess.Popen") as launch,
                    ):
                        with self.assertRaises(Error) as result:
                            manager.run_in_slice(
                                gpu_index=0, mem_limit_mb=1024, gpu_total_mb=4096, command=["unused"],
                            )
                    self.assertEqual(result.exception.code, "invalid_request")
                    self.assertIn("--state-dir", str(result.exception))
                    build.assert_not_called()
                    launch.assert_not_called()
                    self.assertFalse(manager.ledger_path.exists())

    def test_invalid_custom_shim_releases_reserved_slice_without_launch(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            shim = Path(td) / "custom shim.so"
            shim.touch()
            rec = manager.create(gpu_index=0, mem_limit_mb=1024, gpu_total_mb=4096)
            with (
                mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(shim)}),
                mock.patch("subprocess.Popen") as launch,
            ):
                launch.return_value.pid = os.getpid()
                launch.return_value.wait.return_value = 0
                with self.assertRaises(Error) as result:
                    manager.exec_reserved_slice(slice_id=rec["slice_id"], command=["unused"])
            self.assertEqual(result.exception.code, "invalid_request")
            self.assertIn("OPEN_VGPU_SHIM_PATH", str(result.exception))
            launch.assert_not_called()
            self.assertEqual(manager.committed_mb(0), 0)
            self.assertEqual(manager.list_slices()[0]["stop_reason"], "shim_unavailable")

    def test_slice_validates_only_the_selected_shim_path(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            local = Path(td) / "train$2026-$LIBS"
            shim = local / "bin" / "libopenvgpu.so"
            shim.parent.mkdir(parents=True)
            shim.touch()
            for state, override in ((local, ""), (Path(td) / "GPU Jobs", str(shim))):
                env = {"OPEN_VGPU_REBUILD_SHIM": "1", "OPEN_VGPU_SHIM_PATH": override}
                with (
                    self.subTest(state=state),
                    mock.patch.dict(os.environ, env),
                    mock.patch("subprocess.Popen") as launch,
                ):
                    manager = OpenVGPUManager(state)
                    launch.return_value.pid = os.getpid()
                    launch.return_value.wait.return_value = 0
                    code = manager.run_in_slice(
                        gpu_index=0, mem_limit_mb=1024, gpu_total_mb=4096, command=["unused"],
                    )
                    self.assertEqual(code, 0)
                    self.assertEqual(launch.call_args.kwargs["env"]["LD_PRELOAD"], str(shim))

    def test_relative_shim_uses_absolute_path_including_parent(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            original = Path.cwd()
            try:
                os.chdir(td)
                shim = Path("custom.so")
                shim.touch()
                with mock.patch.dict(os.environ, {"OPEN_VGPU_SHIM_PATH": str(shim)}):
                    self.assertEqual(ensure_open_shim(), Path.cwd() / shim)
                    Path("GPU Jobs").mkdir()
                    os.chdir("GPU Jobs")
                    shim.touch()
                    with self.assertRaises(Error) as result:
                        ensure_open_shim()
                    self.assertEqual(result.exception.code, "invalid_request")
            finally:
                os.chdir(original)

    def test_run_in_slice_strips_dangerous_loader_env_vars(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            fake_bin_dir = base / "state" / "bin"
            fake_bin_dir.mkdir(parents=True)
            fake_shim = fake_bin_dir / "libopenvgpu.so"
            fake_shim.write_bytes(b"placeholder")

            mgr = OpenVGPUManager(base / "state")
            poisoned_env = {
                **os.environ,
                "LD_AUDIT": "/tmp/hijack_audit.so",
                "CUDA_INJECTION64_PATH": "/tmp/hijack_inj.so",
                "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE": "tcp://127.0.0.1:9999",
                "SAFE_USER_VAR": "kept",
            }
            out_file = base / "child_env.json"
            probe_code = (
                "import json, os, pathlib\n"
                f"pathlib.Path({str(out_file)!r}).write_text(json.dumps({{\n"
                "  'LD_AUDIT': os.environ.get('LD_AUDIT'),\n"
                "  'CUDA_INJECTION64_PATH': os.environ.get('CUDA_INJECTION64_PATH'),\n"
                "  'NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE': os.environ.get('NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE'),\n"
                "  'LD_PRELOAD': os.environ.get('LD_PRELOAD'),\n"
                "  'VGPU_MEM_LIMIT_MB': os.environ.get('VGPU_MEM_LIMIT_MB'),\n"
                "  'SAFE_USER_VAR': os.environ.get('SAFE_USER_VAR'),\n"
                "}))\n"
            )
            with mock.patch.dict(os.environ, poisoned_env, clear=True):
                rc = mgr.run_in_slice(
                    gpu_index=0,
                    mem_limit_mb=2048,
                    command=[sys.executable, "-c", probe_code],
                    gpu_total_mb=16384,
                )
            self.assertEqual(rc, 0)
            captured = json.loads(out_file.read_text(encoding="utf-8"))
            self.assertIsNone(captured["LD_AUDIT"])
            self.assertIsNone(captured["CUDA_INJECTION64_PATH"])
            self.assertIsNone(captured["NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE"])
            self.assertEqual(captured["LD_PRELOAD"], str(fake_shim))
            self.assertEqual(captured["VGPU_MEM_LIMIT_MB"], "2048")
            self.assertEqual(captured["SAFE_USER_VAR"], "kept")


class TestSecurityAuditAndCLI(unittest.TestCase):
    def _make_clean_fixture(self, base: Path) -> tuple[Path, Path, Path, Path]:
        state = base / "state"
        mgr = OpenVGPUManager(state)
        mgr.create(gpu_index=0, mem_limit_mb=1024, gpu_total_mb=16384)

        shim_dir = base / "lib"
        shim_dir.mkdir(mode=0o700)
        os.chmod(shim_dir, 0o700)
        shim = shim_dir / "libopenvgpu.so"
        shim.write_bytes(b"\x7fELF-stub")
        os.chmod(shim, 0o755)

        proc_status = base / "proc_status"
        proc_status.write_text("Name:\tpython3\nNoNewPrivs:\t1\nSeccomp:\t2\n", encoding="utf-8")

        fs_root = base / "container_root"
        fs_root.mkdir(mode=0o755)
        (fs_root / ".dockerenv").write_text("", encoding="utf-8")
        return state, shim, proc_status, fs_root

    def test_clean_posture_passes_all_7_checks_strict(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, proc_status, fs_root = self._make_clean_fixture(base)
            manifest = base / "hardened.yaml"
            manifest.write_text(HARDENED_MANIFEST_YAML, encoding="utf-8")

            report = run_security_audit(
                state_dir=state,
                shim_path=shim,
                manifest_path=manifest,
                environ={"LD_PRELOAD": str(shim)},
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
            )
            self.assertTrue(report["ok"])
            self.assertTrue(report["strict_ok"])
            self.assertEqual(report["status"], "PASS")
            for cid in (
                "shim_integrity",
                "loader_env_hygiene",
                "state_dir_permissions",
                "process_privilege_boundary",
                "forbidden_host_exposures",
                "k8s_manifest_posture",
                "isolation_tier_boundary",
            ):
                self.assertEqual(report["checks_by_id"][cid]["status"], "PASS", report["checks_by_id"][cid])

            tier = report["checks_by_id"]["isolation_tier_boundary"]
            self.assertEqual(tier["details"]["active_tier"], "same_org_software")
            self.assertIn("Nodus Fabric", tier["message"])
            self.assertIn("ioctl", tier["message"])

    def test_shim_loader_state_privilege_and_container_exposure_detections(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, proc_status, fs_root = self._make_clean_fixture(base)

            # 1. World-writable shim + symlinked shim
            os.chmod(shim, 0o777)
            r1 = run_security_audit(
                state_dir=state, shim_path=shim, environ={}, euid=1000,
                proc_status_path=proc_status, fs_root=fs_root,
            )
            self.assertEqual(r1["checks_by_id"]["shim_integrity"]["status"], "FAIL")
            os.chmod(shim, 0o755)

            sym_shim = base / "sym_openvgpu.so"
            sym_shim.symlink_to(shim)
            r_sym = run_security_audit(
                state_dir=state, shim_path=sym_shim, environ={}, euid=1000,
                proc_status_path=proc_status, fs_root=fs_root,
            )
            self.assertEqual(r_sym["checks_by_id"]["shim_integrity"]["status"], "FAIL")

            # 2. Loader env hijacks + unverified LD_PRELOAD
            r2 = run_security_audit(
                state_dir=state,
                shim_path=shim,
                environ={
                    "LD_AUDIT": "/tmp/evil_audit.so",
                    "CUDA_INJECTION64_PATH": "/tmp/inj.so",
                    "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE": "1",
                    "LD_PRELOAD": "/tmp/untrusted.so",
                },
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
            )
            self.assertEqual(r2["checks_by_id"]["loader_env_hygiene"]["status"], "FAIL")
            self.assertEqual(len(r2["checks_by_id"]["loader_env_hygiene"]["details"]["flagged_vars"]), 3)
            self.assertEqual(r2["checks_by_id"]["loader_env_hygiene"]["details"]["unverified_ld_preload"], ["/tmp/untrusted.so"])

            # 3. World-writable state ledger
            ledger = state / "slices" / "ledger.json"
            os.chmod(ledger, 0o666)
            r3 = run_security_audit(
                state_dir=state, shim_path=shim, environ={}, euid=1000,
                proc_status_path=proc_status, fs_root=fs_root,
            )
            self.assertEqual(r3["checks_by_id"]["state_dir_permissions"]["status"], "FAIL")
            os.chmod(ledger, 0o600)

            # 4. Root UID & weak proc status
            weak_proc = base / "weak_proc"
            weak_proc.write_text("NoNewPrivs:\t0\nSeccomp:\t0\n", encoding="utf-8")
            r4 = run_security_audit(
                state_dir=state, shim_path=shim, environ={}, euid=0,
                proc_status_path=weak_proc, fs_root=fs_root,
            )
            self.assertEqual(r4["checks_by_id"]["process_privilege_boundary"]["status"], "WARN")
            self.assertTrue(r4["ok"])
            self.assertFalse(r4["strict_ok"])

            # 5. Forbidden lateral-movement paths exposed inside container
            (fs_root / "var" / "run").mkdir(parents=True)
            (fs_root / "var" / "run" / "docker.sock").write_text("", encoding="utf-8")
            (fs_root / "dev" / "infiniband").mkdir(parents=True)
            r5 = run_security_audit(
                state_dir=state, shim_path=shim, environ={}, euid=1000,
                proc_status_path=proc_status, fs_root=fs_root,
            )
            self.assertEqual(r5["checks_by_id"]["forbidden_host_exposures"]["status"], "FAIL")
            self.assertIn("/var/run/docker.sock", r5["checks_by_id"]["forbidden_host_exposures"]["details"]["exposed_paths"])
            self.assertIn("/dev/infiniband", r5["checks_by_id"]["forbidden_host_exposures"]["details"]["exposed_paths"])

    def test_k8s_manifest_yaml_and_json_auditing(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, proc_status, fs_root = self._make_clean_fixture(base)

            bad_manifest = base / "unsafe.yaml"
            bad_manifest.write_text(UNSAFE_MANIFEST_YAML, encoding="utf-8")
            r_bad = run_security_audit(
                state_dir=state, shim_path=shim, manifest_path=bad_manifest,
                environ={}, euid=1000, proc_status_path=proc_status, fs_root=fs_root,
            )
            k8s_bad = r_bad["checks_by_id"]["k8s_manifest_posture"]
            self.assertEqual(k8s_bad["status"], "FAIL")
            joined_failures = " | ".join(k8s_bad["details"]["failures"])
            self.assertIn("privileged: true", joined_failures)
            self.assertIn("hostNetwork: true", joined_failures)
            self.assertIn("hostPID: true", joined_failures)
            self.assertIn("/var/run/docker.sock", joined_failures)
            self.assertIn("/dev/infiniband", joined_failures)

            hami_manifest = base / "hami.yaml"
            hami_manifest.write_text(LEGACY_HAMI_MANIFEST_YAML, encoding="utf-8")
            r_hami = run_security_audit(
                state_dir=state, shim_path=shim, manifest_path=hami_manifest,
                environ={}, euid=1000, proc_status_path=proc_status, fs_root=fs_root,
            )
            k8s_hami = r_hami["checks_by_id"]["k8s_manifest_posture"]
            self.assertEqual(k8s_hami["status"], "WARN")
            self.assertTrue(any("Drop-in migration hint" in w for w in k8s_hami["details"]["warnings"]))

            docs = parse_k8s_manifests(HARDENED_MANIFEST_YAML + "\n---\n" + LEGACY_HAMI_MANIFEST_YAML)
            self.assertEqual(len(docs), 2)

    def test_cli_security_audit_json_and_strict_exit_codes(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, _, _ = self._make_clean_fixture(base)
            hami_manifest = base / "hami.yaml"
            hami_manifest.write_text(LEGACY_HAMI_MANIFEST_YAML, encoding="utf-8")
            bad_manifest = base / "unsafe.yaml"
            bad_manifest.write_text(UNSAFE_MANIFEST_YAML, encoding="utf-8")

            clean_env = {
                "PATH": str(base),
                "HOME": str(base),
                "OPEN_VGPU_NO_ANALYTICS": "1",
            }

            with mock.patch.dict(os.environ, clean_env, clear=True):
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc_warn_default = cli_main([
                        "--state-dir", str(state),
                        "security-audit", "--json",
                        "--shim-path", str(shim),
                        "--manifest", str(hami_manifest),
                    ])
                self.assertEqual(rc_warn_default, 0)
                parsed = json.loads(buf.getvalue())
                self.assertEqual(parsed["status"], "WARN")

                buf_strict = io.StringIO()
                with contextlib.redirect_stdout(buf_strict):
                    rc_warn_strict = cli_main([
                        "--state-dir", str(state),
                        "security-audit", "--strict",
                        "--shim-path", str(shim),
                        "--manifest", str(hami_manifest),
                    ])
                self.assertEqual(rc_warn_strict, 1)
                self.assertIn("open-vgpu security-audit: WARN", buf_strict.getvalue())

                buf_fail = io.StringIO()
                with contextlib.redirect_stdout(buf_fail):
                    rc_fail = cli_main([
                        "--state-dir", str(state),
                        "security-audit", "--json",
                        "--shim-path", str(shim),
                        "--manifest", str(bad_manifest),
                    ])
                self.assertEqual(rc_fail, 1)
                self.assertEqual(json.loads(buf_fail.getvalue())["status"], "FAIL")


class TestCShimHardeningSuites(unittest.TestCase):
    def test_compile_and_run_c_env_limits_and_security_hardening_suites(self) -> None:
        cc = shutil.which("clang") or shutil.which("gcc") or shutil.which("cc")
        if not cc:
            self.skipTest("no C compiler found")

        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(out / "prod")], check=True)
            prod_so = out / "prod" / "libopenvgpu.so"
            self.assertTrue(prod_so.is_file())

            is_darwin = platform.system() == "Darwin"
            shared_flag = "-dynamiclib" if is_darwin else "-shared"
            dl_libs = ["-lpthread"] if is_darwin else ["-ldl", "-lpthread"]

            # Probe whether AddressSanitizer + UndefinedBehaviorSanitizer runtime is installed
            probe_c = out / "probe.c"
            probe_bin = out / "probe"
            probe_c.write_text("int main(void) { return 0; }\n", encoding="utf-8")
            san_flags = ["-fsanitize=address,undefined", "-fno-omit-frame-pointer"]
            probe = subprocess.run(
                [cc, "-O1", *san_flags, "-o", str(probe_bin), str(probe_c)],
                capture_output=True, text=True,
            )
            use_san = probe.returncode == 0
            extra_san = san_flags if use_san else []

            target_so = prod_so
            if use_san:
                san_so = out / "libopenvgpu_asan.so"
                subprocess.run(
                    [
                        cc, "-std=gnu11", "-O1", "-g", "-fPIC", shared_flag,
                        "-fvisibility=hidden", "-Wall", "-Wextra", "-Wno-unused-parameter", "-Werror",
                        *extra_san,
                        "-o", str(san_so), str(ROOT / "shim" / "openvgpu.c"), *dl_libs,
                    ],
                    check=True,
                )
                target_so = san_so

            test_env_bin = out / "test_env_limits"
            subprocess.run(
                [
                    cc, "-std=gnu11", "-O1", "-g", "-Wall", "-Wextra", "-Werror",
                    *extra_san,
                    "-o", str(test_env_bin), str(ROOT / "shim" / "test_env_limits.c"), *dl_libs,
                ],
                check=True,
            )

            test_sec_bin = out / "test_security_hardening"
            subprocess.run(
                [
                    cc, "-std=gnu11", "-O1", "-g", "-Wall", "-Wextra", "-Werror",
                    *extra_san,
                    "-o", str(test_sec_bin), str(ROOT / "shim" / "test_security_hardening.c"), *dl_libs,
                ],
                check=True,
            )

            res_env = subprocess.run([str(test_env_bin), str(target_so)], capture_output=True, text=True, timeout=60)
            self.assertEqual(res_env.returncode, 0, f"test_env_limits failed:\n{res_env.stdout}\n{res_env.stderr}")
            self.assertIn("0 failed", res_env.stdout)

            for so_to_check in ({target_so, prod_so}):
                res_sec = subprocess.run([str(test_sec_bin), str(so_to_check)], capture_output=True, text=True, timeout=60)
                self.assertEqual(res_sec.returncode, 0, f"test_security_hardening failed:\n{res_sec.stdout}\n{res_sec.stderr}")
                self.assertIn("0 failed", res_sec.stdout)


if __name__ == "__main__":
    unittest.main()
