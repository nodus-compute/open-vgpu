"""Customer-outcome tests for the offline executive CFO FinOps + CISO CVE audit report."""
from __future__ import annotations

import contextlib
import io
import json
import os
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from open_vgpu.audit_report import (
    enrich_audit_report_with_executive_models,
    render_executive_audit_html,
    write_executive_audit_html,
)
from open_vgpu.cli import main as cli_main
from open_vgpu.errors import Error
from open_vgpu.security_audit import run_security_audit
from open_vgpu.vgpu_oss import OpenVGPUManager


WHOLE_GPU_WASTE_MANIFEST = """
apiVersion: apps/v1
kind: Deployment
metadata:
  name: prod-vllm-microservices
spec:
  replicas: 8
  template:
    spec:
      securityContext:
        runAsNonRoot: true
        runAsUser: 1000
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: vllm
          image: vllm/vllm-openai:v0.9.1
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
          resources:
            limits:
              nvidia.com/gpu: "1"
"""


XSS_AND_CVE_MANIFEST = """
apiVersion: v1
kind: Pod
metadata:
  name: "evil-<script>alert(1)</script>"
spec:
  hostPID: true
  containers:
    - name: ray-vuln
      image: "rayproject/ray:2.40.0"
      command: ["ray", "start", "--head", "--dashboard-host=0.0.0.0"]
      ports:
        - containerPort: 8265
      resources:
        limits:
          nvidia.com/gpu: "2"
"""


def _strip_html_to_visible_prose(raw_html: str) -> str:
    no_style = re.sub(r"<style\b[^>]*>.*?</style>", " ", raw_html, flags=re.DOTALL | re.IGNORECASE)
    no_pre = re.sub(r"<pre\b[^>]*>.*?</pre>", " ", no_style, flags=re.DOTALL | re.IGNORECASE)
    no_tags = re.sub(r"<[^>]+>", " ", no_pre)
    for ent in ("&amp;", "&lt;", "&gt;", "&quot;", "&#x27;"):
        no_tags = no_tags.replace(ent, " ")
    return no_tags


class TestExecutiveAuditReport(unittest.TestCase):
    def _fixture(self, base: Path) -> tuple[Path, Path, Path, Path]:
        state = base / "state"
        OpenVGPUManager(state)
        shim_dir = base / "lib"
        shim_dir.mkdir(mode=0o700)
        os.chmod(shim_dir, 0o700)
        shim = shim_dir / "libopenvgpu.so"
        shim.write_bytes(b"\x7fELF-stub")
        os.chmod(shim, 0o755)
        proc_status = base / "proc_status"
        proc_status.write_text("Name:\tpython3\nNoNewPrivs:\t1\nSeccomp:\t2\n", encoding="utf-8")
        fs_root = base / "root"
        fs_root.mkdir(mode=0o755)
        return state, shim, proc_status, fs_root

    def test_finops_two_stage_consolidation_and_64_gpu_vmware_double_tax(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, proc_status, fs_root = self._fixture(base)
            manifest = base / "whole-gpu.yaml"
            manifest.write_text(WHOLE_GPU_WASTE_MANIFEST, encoding="utf-8")

            report = run_security_audit(
                state_dir=state,
                shim_path=shim,
                manifest_path=manifest,
                environ={},
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
                nvidia_ctk_version="1.17.8",
                runc_version="1.2.8",
            )
            enrich_audit_report_with_executive_models(
                report,
                state_dir=state,
                cloud_profile="aws",
                pricing_term="1yr-committed",
                gpu_model="h100",
                avg_vram_pct=20.0,
                avg_sm_pct=15.0,
                probe_live_gpus=False,
            )
            fin = report["financial_model"]
            self.assertEqual(fin["inventory_source"], "kubernetes_manifest_inventory")
            self.assertEqual(fin["gpu_count"], 8)
            self.assertEqual(fin["stranded_capacity_pct"], 80.0)
            # 8 * $4.13/hr * 0.80 * 8760 = $231,544.32 -> $231,544/yr
            self.assertEqual(fin["annual_stranded_burn_usd"], 231544)
            # Stage 1 open-vgpu static 85% ceiling packs 8 * 20% = 1.60 / 0.85 -> ceil(1.88) = 2 GPUs (6 GPUs freed)
            self.assertEqual(fin["oss_consolidation"]["target_gpus"], 2)
            self.assertEqual(fin["oss_consolidation"]["eliminated_gpus"], 6)
            self.assertGreater(fin["oss_consolidation"]["annual_savings_usd"], 200000)
            # Stage 2 Nodus Fabric 1.25x VMM ceiling packs 1.60 / 1.25 -> ceil(1.28) = 2 GPUs + Green-Context lull recovery
            self.assertGreater(
                fin["fabric_unlock"]["total_annual_savings_usd"],
                fin["oss_consolidation"]["annual_savings_usd"],
            )

            # Verify 64-GPU Broadcom VCF + NVAIE 3-year double-tax benchmark ($1,420,800 net / $1,939,200 list)
            report64 = run_security_audit(
                state_dir=state,
                shim_path=shim,
                environ={},
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
            )
            enrich_audit_report_with_executive_models(
                report64,
                state_dir=state,
                cloud_profile="multicloud",
                gpu_model="h100",
                gpu_count_override=64,
                probe_live_gpus=False,
            )
            vmw = report64["financial_model"]["vmware_double_tax_3yr"]
            self.assertEqual(vmw["estimated_cpu_cores"], 1024)
            self.assertEqual(vmw["legacy_double_tax_3yr_net_usd"], 1_420_800)
            self.assertEqual(vmw["legacy_double_tax_3yr_list_usd"], 1_939_200)
            self.assertEqual(vmw["nodus_fabric_illustrative_3yr_usd"], 288_000)
            self.assertEqual(vmw["savings_vs_legacy_3yr_net_usd"], 1_132_800)

            # Verify Two-Tier Competitor Pricing & 3-Year TCO Comparison on 64x H100 Frontier HBM ($250/mo = $3,000/yr)
            comp_h100 = report64["financial_model"]["competitor_pricing_comparison"]
            self.assertEqual(comp_h100["frontier_hbm_gpu_count"], 64)
            self.assertEqual(comp_h100["inference_48g_gpu_count"], 0)
            self.assertEqual(comp_h100["nodus_turnkey_annual_usd"], 192_000)
            self.assertEqual(comp_h100["nvidia_nvaie_list_annual_usd"], 288_000)
            self.assertEqual(comp_h100["nodus_discount_vs_nvaie_list_pct"], 33.3)
            self.assertEqual(comp_h100["savings_vs_nvaie_list_3yr_usd"], 288_000)

            # Verify Inference Class (64x L40S <= 48 GB) pricing ($100/GPU/mo = $1,200/yr -> 73.3% cheaper than $4,500 NVAIE)
            report_l40s = run_security_audit(
                state_dir=state,
                shim_path=shim,
                environ={},
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
            )
            enrich_audit_report_with_executive_models(
                report_l40s,
                state_dir=state,
                cloud_profile="aws",
                gpu_model="l40s",
                gpu_count_override=64,
                probe_live_gpus=False,
            )
            comp_l40s = report_l40s["financial_model"]["competitor_pricing_comparison"]
            self.assertEqual(comp_l40s["inference_48g_gpu_count"], 64)
            self.assertEqual(comp_l40s["frontier_hbm_gpu_count"], 0)
            self.assertEqual(comp_l40s["nodus_turnkey_annual_usd"], 76_800)
            self.assertEqual(comp_l40s["nvidia_nvaie_list_annual_usd"], 288_000)
            self.assertEqual(comp_l40s["nodus_discount_vs_nvaie_list_pct"], 73.3)
            self.assertEqual(comp_l40s["savings_vs_nvaie_list_3yr_usd"], 633_600)
            self.assertGreater(comp_l40s["variable_savings_tax_18pct_annual_usd"], comp_l40s["nodus_turnkey_annual_usd"])

    def test_ciso_grade_xss_escaping_design_tokens_and_zero_prose_semicolons(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, proc_status, fs_root = self._fixture(base)
            manifest = base / "xss-cve.yaml"
            manifest.write_text(XSS_AND_CVE_MANIFEST, encoding="utf-8")

            report = run_security_audit(
                state_dir=state,
                shim_path=shim,
                manifest_path=manifest,
                environ={},
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
                nvidia_ctk_version="1.17.7",
                runc_version="1.2.7",
            )
            enrich_audit_report_with_executive_models(report, state_dir=state, probe_live_gpus=False)
            risk = report["risk_model"]
            self.assertEqual(risk["letter_grade"], "F")
            self.assertGreaterEqual(risk["cisa_kev_count"], 1)
            self.assertGreater(risk["expected_annual_loss_usd"], 1_000_000)
            self.assertGreater(risk["risk_reduction_with_nodus_fabric_usd"], 1_000_000)

            rendered = render_executive_audit_html(report)
            self.assertNotIn("<script>alert(1)</script>", rendered)
            self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", rendered)
            for required_token in ("--white: #fbfafa", "--purple: #654a7d", "--footer: #25202e", "NodusSeal"):
                self.assertIn(required_token, rendered)

            # Verify zero semicolons in visible prose (using a clean manifest without injected script semicolons)
            clean_report = run_security_audit(
                state_dir=state,
                shim_path=shim,
                environ={},
                euid=1000,
                proc_status_path=proc_status,
                fs_root=fs_root,
                nvidia_ctk_version="1.17.7",
                runc_version="1.2.7",
            )
            enrich_audit_report_with_executive_models(clean_report, state_dir=state, probe_live_gpus=False)
            clean_html = render_executive_audit_html(clean_report)
            visible_prose = _strip_html_to_visible_prose(clean_html)
            self.assertNotIn(";", visible_prose)

    def test_cli_html_and_fleet_json_enforce_nofollow_symlink_rejection(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            base = Path(td)
            state, shim, _, _ = self._fixture(base)

            # 1. Symlinked --html target is rejected fail-closed without clobbering victim
            victim = base / "victim.txt"
            victim.write_text("KEEP_SAFE", encoding="utf-8")
            sym_html = base / "report-link.html"
            sym_html.symlink_to(victim)
            with self.assertRaises(Error) as ctx:
                write_executive_audit_html(sym_html, "<html></html>")
            self.assertEqual(ctx.exception.code, "insecure_file_path")
            self.assertEqual(victim.read_text(encoding="utf-8"), "KEEP_SAFE")

            # 2. Valid --fleet-json + --html via CLI produces 0600 HTML and enriched JSON
            snap_file = base / "fleet.json"
            snap_file.write_text(
                json.dumps(
                    {
                        "gpus": [
                            {"index": 0, "name": "NVIDIA H100 80GB HBM3", "total_mb": 81920, "used_mb": 16384, "utilization_pct": 20, "slice_count": 1},
                            {"index": 1, "name": "NVIDIA H100 80GB HBM3", "total_mb": 81920, "used_mb": 16384, "utilization_pct": 15, "slice_count": 1},
                        ]
                    }
                ),
                encoding="utf-8",
            )
            out_html = base / "exec-report.html"
            clean_env = {"PATH": str(base), "HOME": str(base), "OPEN_VGPU_NO_ANALYTICS": "1"}
            buf = io.StringIO()
            with mock.patch.dict(os.environ, clean_env, clear=True), contextlib.redirect_stdout(buf):
                rc = cli_main(
                    [
                        "--state-dir",
                        str(state),
                        "audit",
                        "--shim-path",
                        str(shim),
                        "--fleet-json",
                        str(snap_file),
                        "--cloud",
                        "azure",
                        "--html",
                        str(out_html),
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0)
            self.assertTrue(out_html.is_file())
            self.assertEqual(os.lstat(out_html).st_mode & 0o777, 0o600)
            doc = json.loads(buf.getvalue())
            self.assertEqual(doc["schema_version"], "open_vgpu.audit.executive.v1")
            self.assertEqual(doc["financial_model"]["inventory_source"], "fleet_json_snapshot")
            self.assertEqual(doc["financial_model"]["cloud_profile"], "azure")
            self.assertEqual(doc["financial_model"]["gpu_count"], 2)
            self.assertEqual(doc["html_report_path"], str(out_html))

            # 3. Symlinked --fleet-json rejected via CLI with exit code 1
            sym_snap = base / "sym-fleet.json"
            sym_snap.symlink_to(snap_file)
            err_buf = io.StringIO()
            with mock.patch.dict(os.environ, clean_env, clear=True), contextlib.redirect_stderr(err_buf):
                rc_sym = cli_main(
                    [
                        "--state-dir",
                        str(state),
                        "audit",
                        "--shim-path",
                        str(shim),
                        "--fleet-json",
                        str(sym_snap),
                    ]
                )
            self.assertEqual(rc_sym, 1)
            self.assertIn("insecure_file_path", err_buf.getvalue())


if __name__ == "__main__":
    unittest.main()
