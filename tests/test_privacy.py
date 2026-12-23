"""Privacy requirements are software claims only; nothing here attests a runtime."""
import unittest

from open_vgpu import privacy
from open_vgpu.errors import Error


class PrivacyRequirementTests(unittest.TestCase):
    def refused(self, value):
        with self.assertRaises(Error) as result:
            privacy.require(value)
        return result.exception

    def test_trusted_host_is_the_only_requirement_this_backend_satisfies(self):
        self.assertEqual(privacy.REQUIREMENTS, ("trusted_host", "host_confidential"))
        self.assertIsNone(privacy.require("trusted_host"))

    def test_host_confidential_is_recognized_but_refused_as_unavailable(self):
        error = self.refused("host_confidential")
        self.assertEqual((error.code, error.status), ("privacy_unavailable", 409))
        self.assertIn("attested", str(error))
        self.assertIn("trusts the host operator", str(error))
        self.assertEqual(error.as_dict(), {"error": {"code": "privacy_unavailable", "message": str(error)}})

    def test_unknown_or_near_miss_names_are_invalid_requests_not_unavailable(self):
        for value in ("", "confidential", "TRUSTED_HOST", "Host_Confidential", " trusted_host",
                      "trusted_host ", "trusted_host\n", "host_confidential\x00", "trusted-host",
                      "trusted_host,host_confidential"):
            with self.subTest(value=value):
                error = self.refused(value)
                self.assertEqual((error.code, error.status), ("invalid_privacy_requirement", 400))
                self.assertIn("trusted_host or host_confidential", str(error))

    def test_non_string_values_never_satisfy_or_select_a_requirement(self):
        # Unhashable and container values must reach the same refusal, not a TypeError.
        for value in (None, True, False, 0, 1, 1.0, b"trusted_host", ["trusted_host"], ("trusted_host",),
                      {"trusted_host"}, {"trusted_host": True}, privacy.REQUIREMENTS):
            with self.subTest(value=value):
                error = self.refused(value)
                self.assertEqual((error.code, error.status), ("invalid_privacy_requirement", 400))

    def test_object_that_only_compares_equal_to_a_requirement_is_refused(self):
        class Lookalike:
            def __eq__(self, other):
                return other == "trusted_host"

            def __hash__(self):
                return hash("trusted_host")

        self.assertIn(Lookalike(), privacy.REQUIREMENTS)
        error = self.refused(Lookalike())
        self.assertEqual((error.code, error.status), ("invalid_privacy_requirement", 400))


class PrivacyCapabilityTests(unittest.TestCase):
    def test_capabilities_admit_operator_access_and_no_confidential_execution(self):
        self.assertEqual(privacy.capabilities(), {
            "supported_requirements": ["trusted_host"],
            "host_operator_may_access_workload": True,
            "confidential_execution": {"available": False, "reason": "attested_execution_unavailable"}})

    def test_advertised_requirements_are_exactly_those_require_accepts(self):
        supported = privacy.capabilities()["supported_requirements"]
        self.assertTrue(set(supported) <= set(privacy.REQUIREMENTS))
        for value in privacy.REQUIREMENTS:
            with self.subTest(value=value):
                if value in supported:
                    self.assertIsNone(privacy.require(value))
                else:
                    with self.assertRaises(Error) as result:
                        privacy.require(value)
                    self.assertEqual(result.exception.code, "privacy_unavailable")

    def test_callers_cannot_mutate_later_capability_reports(self):
        first = privacy.capabilities()
        first["supported_requirements"].append("host_confidential")
        first["host_operator_may_access_workload"] = False
        first["confidential_execution"]["available"] = True
        second = privacy.capabilities()
        self.assertEqual(second["supported_requirements"], ["trusted_host"])
        self.assertTrue(second["host_operator_may_access_workload"])
        self.assertFalse(second["confidential_execution"]["available"])
        with self.assertRaises(Error):
            privacy.require("host_confidential")


if __name__ == "__main__":
    unittest.main()
