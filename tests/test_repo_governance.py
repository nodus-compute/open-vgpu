"""Tests for open-vgpu repository governance, Model A licensing docs, and deterministic CLA checker."""
from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
_SPEC = importlib.util.spec_from_file_location("check_cla", ROOT / "tools" / "check_cla.py")
assert _SPEC and _SPEC.loader
check_cla = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(check_cla)


class TestRepoGovernanceAndCLA(unittest.TestCase):
    def test_governance_licensing_and_cla_files_exist_and_align(self) -> None:
        for rel in ("CLA.md", "LICENSING.md", "GOVERNANCE.md", "MAINTAINERS.md", ".github/cla-signatures.json", ".github/workflows/cla.yml"):
            p = ROOT / rel
            self.assertTrue(p.is_file(), f"missing {rel}")

        db = check_cla.load_cla_db()
        phrase = db["required_phrase"]
        self.assertIn(phrase, (ROOT / "CLA.md").read_text(encoding="utf-8"))
        self.assertIn(phrase, (ROOT / "CONTRIBUTING.md").read_text(encoding="utf-8"))

        lic = (ROOT / "LICENSING.md").read_text(encoding="utf-8")
        self.assertIn("Apache-2.0", lic)
        self.assertIn("Nodus Fabric Enterprise", lic)
        self.assertIn("Model A", lic)

    def test_cla_verification_exempt_unsigned_and_signed_flows(self) -> None:
        db = check_cla.load_cla_db()
        phrase = db["required_phrase"]

        # 1. Maintainer & bots pass automatically
        ok, _ = check_cla.verify_cla("vk1815918", db)
        self.assertTrue(ok)
        ok, _ = check_cla.verify_cla("dependabot[bot]", db)
        self.assertTrue(ok)

        # 2. New external contributor without signature fails closed with helpful instructions
        ok, msg = check_cla.verify_cla("new-contributor", db, comments=[{"author": "someone-else", "body": phrase}])
        self.assertFalse(ok)
        self.assertIn(phrase, msg)

        # 3. Same external contributor signing via PR comment passes
        ok, _ = check_cla.verify_cla("new-contributor", db, comments=[{"author": "New-Contributor", "body": f"Thanks! {phrase}"}])
        self.assertTrue(ok)

        # 4. Signing in PR body or recorded in signed_contributors passes
        ok, _ = check_cla.verify_cla("new-contributor", db, pr_body=f"Summary\n\n{phrase}")
        self.assertTrue(ok)
        db_with_record = {**db, "signed_contributors": [{"login": "recorded-dev", "signed_at": "2026-12-22"}]}
        ok, _ = check_cla.verify_cla("recorded-dev", db_with_record)
        self.assertTrue(ok)

    def test_ci_cla_and_helm_webhook_workflows_are_hardened(self) -> None:
        cla_wf = (ROOT / ".github" / "workflows" / "cla.yml").read_text(encoding="utf-8")
        self.assertNotIn(
            "pull_request_target",
            cla_wf,
            "cla.yml must use pull_request with base.sha checkout rather than pull_request_target",
        )
        self.assertIn("pull_request:", cla_wf)
        self.assertIn("github.event.pull_request.base.sha", cla_wf)

        ci_wf = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
        self.assertNotIn("allow-skip", ci_wf, "ci-ok must require every verification job strictly")
        for job_name in ("scope:", "test:", "test-k8s-go:", "test-rust:", "lint-helm:", "test-web:"):
            self.assertIn(job_name, ci_wf)
        self.assertIn("wrangler@4 deploy --dry-run", ci_wf)

        webhook_tpl = (ROOT / "charts" / "open-vgpu" / "templates" / "webhook.yaml").read_text(encoding="utf-8")
        self.assertIn(
            "(has(request.subResource) && request.subResource == 'ephemeralcontainers')",
            webhook_tpl,
            "webhook.yaml CEL matchConditions must guard optional request.subResource with has()",
        )


if __name__ == "__main__":
    unittest.main()
