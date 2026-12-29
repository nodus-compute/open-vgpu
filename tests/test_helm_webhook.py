"""The webhook's CEL matchConditions run for every pod created in the cluster, with failurePolicy: Fail."""
from __future__ import annotations

import re
import unittest
from pathlib import Path

WEBHOOK = Path(__file__).resolve().parents[1] / "charts" / "open-vgpu" / "templates" / "webhook.yaml"


class TestWebhookMatchConditions(unittest.TestCase):
    def test_optional_request_fields_are_checked_before_use(self) -> None:
        """The API server leaves subResource out for a normal create, and reading a missing key is an
        error that rejects the pod."""
        text = WEBHOOK.read_text(encoding="utf-8")
        reads = len(re.findall(r"request\.subResource\s*==", text))
        guarded = len(re.findall(r"has\(request\.subResource\)\s*&&\s*request\.subResource\s*==", text))
        self.assertGreater(reads, 0)
        self.assertEqual(reads, guarded)


if __name__ == "__main__":
    unittest.main()
