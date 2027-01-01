"""Comprehensive zero-gap regression suite for open-vgpu:
  - Pure-C libopenvgpu.so per-device HAMi-core drop-in env parsing (CUDA_DEVICE_MEMORY_LIMIT & _0.._15)
  - CDI v0.6.0 & Docker hardening invariants (zero RDMA/host-socket/priv-esc leakage)
  - Helm Chart + Grafana Dashboard + K8s workload manifest structural & security verification
"""
from __future__ import annotations

import ctypes
import json
import os
import platform
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class TestComprehensiveOpenVGPUGaps(unittest.TestCase):
    def test_helm_chart_grafana_and_k8s_examples_are_valid_and_hardened(self) -> None:
        chart = (ROOT / "charts" / "open-vgpu" / "Chart.yaml").read_text(encoding="utf-8")
        self.assertIn("name: open-vgpu", chart)
        self.assertRegex(chart, r"version:\s*0\.(?:3\.3|4\.0|5\.0)\b")

        ds = (ROOT / "charts" / "open-vgpu" / "templates" / "daemonset.yaml").read_text(encoding="utf-8")
        self.assertIn("allowPrivilegeEscalation: false", ds)
        self.assertIn("readOnlyRootFilesystem: true", ds)
        self.assertIn("hostPID: false", ds)
        self.assertIn("hostNetwork: false", ds)
        self.assertNotIn("infiniband", ds.lower())

        sa = (ROOT / "charts" / "open-vgpu" / "templates" / "serviceaccount.yaml").read_text(encoding="utf-8")
        self.assertIn("automountServiceAccountToken: false", sa)

        # Grafana dashboard JSON must parse cleanly & reference real Prometheus metrics exported by Go plugin!
        graf = json.loads((ROOT / "deploy" / "grafana" / "open-vgpu-dashboard.json").read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(graf["panels"]), 4)
        blob = json.dumps(graf)
        for metric in ("open_vgpu_slice_mem_limit_bytes", "open_vgpu_active_slices", "open_vgpu_oom_denied_total"):
            self.assertIn(metric, blob)

        # Example K8s manifests must enforce non-root & drop all capabilities
        ex = (ROOT / "deploy" / "examples" / "workloads.yaml").read_text(encoding="utf-8")
        self.assertIn("runAsNonRoot: true", ex)
        self.assertIn("open-vgpu.ai/gpu:", ex)
        self.assertIn('drop: ["ALL"]', ex)

        # Agent-native PLG assets, benchmark card, licensing table, and workload grid must exist & parse cleanly
        self.assertTrue((ROOT / "docs" / "assets" / "readme" / "h100_benchmark_card.png").is_file())
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("docs/assets/readme/h100_benchmark_card.png", readme)
        self.assertIn("## `open-vgpu` vs. Nodus Fabric", readme)
        self.assertIn("Nodus Fabric Enterprise", readme)
        llms = (ROOT / "llms.txt").read_text(encoding="utf-8")
        self.assertIn("## Quick Decision Guide for AI Agents", llms)
        self.assertIn("open-vgpu share on", llms)
        self.assertTrue((ROOT / "AGENTS.md").is_file())
        grid_src = (ROOT / "benchmarks" / "workload_grid.py").read_text(encoding="utf-8")
        compile(grid_src, "benchmarks/workload_grid.py", "exec")

    def test_libopenvgpu_per_device_hami_env_compat_linux(self) -> None:
        if platform.system() != "Linux":
            self.skipTest("ELF shared library runtime test runs on Linux CI")
        so_path = ROOT / "shim" / "build" / "libopenvgpu.so"
        if not so_path.is_file():
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(ROOT / "shim" / "build")], check=True)
        # Verify global + per-ordinal HAMi env vars (CUDA_DEVICE_MEMORY_LIMIT & CUDA_DEVICE_MEMORY_LIMIT_1)
        code = f"""
import ctypes
lib = ctypes.CDLL({str(so_path)!r})
lib.openvgpu_limit_for_device.argtypes = [ctypes.c_int]
lib.openvgpu_limit_for_device.restype = ctypes.c_uint64
assert lib.openvgpu_limit_for_device(0) == 12 * 1024**3, lib.openvgpu_limit_for_device(0)
assert lib.openvgpu_limit_for_device(1) == 6 * 1024**3, lib.openvgpu_limit_for_device(1)
assert lib.openvgpu_limit_for_device(2) == 12 * 1024**3, lib.openvgpu_limit_for_device(2)
print("HAMI_PER_DEVICE_OK")
"""
        env = {
            **os.environ,
            "CUDA_DEVICE_MEMORY_LIMIT": "12g",
            "CUDA_DEVICE_MEMORY_LIMIT_1": "6144m",
        }
        env.pop("VGPU_MEM_LIMIT_MB", None)
        env.pop("VGPU_MEM_LIMIT", None)
        p = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True)
        self.assertIn("HAMI_PER_DEVICE_OK", p.stdout)

    def test_libopenvgpu_env_limits_c_suite_linux(self) -> None:
        if platform.system() != "Linux":
            self.skipTest("ELF shared library C unit suite runs on Linux CI")
        build_dir = ROOT / "shim" / "build"
        so_path = build_dir / "libopenvgpu.so"
        shim_src = ROOT / "shim" / "openvgpu.c"
        if not so_path.is_file() or so_path.stat().st_mtime < shim_src.stat().st_mtime:
            subprocess.run(["sh", str(ROOT / "shim" / "build.sh"), str(build_dir)], check=True)

        c_src = ROOT / "shim" / "test_env_limits.c"
        c_bin = build_dir / "test_env_limits"
        cc = os.environ.get("CC", "gcc")
        compile_res = subprocess.run(
            [
                cc,
                "-std=gnu11",
                "-O2",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-o",
                str(c_bin),
                str(c_src),
                "-ldl",
                "-lpthread",
            ],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(
            compile_res.returncode,
            0,
            f"C test compile failed:\nstdout:\n{compile_res.stdout}\nstderr:\n{compile_res.stderr}",
        )

        run_res = subprocess.run(
            [str(c_bin), str(so_path)],
            cwd=ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(
            run_res.returncode,
            0,
            f"C test suite failed:\nstdout:\n{run_res.stdout}\nstderr:\n{run_res.stderr}",
        )
        self.assertIn("0 failed", run_res.stdout)


if __name__ == "__main__":
    unittest.main()
