"""MIG plan and command-sequence tests over scripted inventories; no nvidia-smi or GPU is exercised."""
import copy
import unittest
from dataclasses import replace

from open_vgpu.errors import Error
from open_vgpu.model import Resource, Snapshot
from open_vgpu.partitioning import configure_mig, validate_plan

GPU = "GPU-aaaa"
OTHER = "GPU-bbbb"
LEASE = {"mode": "gpu_configuration", "resources": [GPU]}


def gpu(mig_mode, *, uuid=GPU, **changes):
    resource = Resource(uuid, "gpu", "host-a", uuid, modes=("exclusive_gpu", "gpu_configuration"), healthy=True,
                        details={"mig_mode": mig_mode})
    return replace(resource, **changes)


def partitions(*profiles, parent=GPU):
    return tuple(Resource(f"MIG-{parent[4:]}-{index}", "partition", parent, f"MIG-{parent[4:]}-{index}",
                          modes=("hardware_partition",), healthy=True, details={"profile": profile})
                 for index, profile in enumerate(profiles))


def snapshot(*resources):
    return Snapshot("host-a", 1000, (Resource("host-a", "host", None, healthy=True), *resources))


class Driver:
    """Scripted inventory observations plus a command log, standing in for the backend."""
    def __init__(self, *snapshots, fail=None):
        self.snapshots = list(snapshots)
        self.observed = 0
        self.calls = []
        self.fail = fail

    def inventory(self):
        self.observed += 1
        return self.snapshots.pop(0)

    def command(self, args, **kw):
        self.calls.append((args, kw))
        if self.fail in args:
            raise Error("fixture_unavailable", "fixture driver refused " + self.fail, 503)
        return ""


def step(*args, timeout):
    return (["nvidia-smi", *args], {"timeout": timeout})


DESTROY = [step("mig", "-i", GPU, "-dci", timeout=30), step("mig", "-i", GPU, "-dgi", timeout=30)]


class MigPlanValidationTests(unittest.TestCase):
    def refused(self, plan):
        with self.assertRaises(Error) as result:
            validate_plan(plan)
        self.assertEqual((result.exception.code, result.exception.status), ("invalid_mig_plan", 400))
        return result.exception

    def test_accepts_explicit_profiles_and_empty_plans_without_changing_them(self):
        for plan in ({"enabled": False, "profiles": []}, {"enabled": True, "profiles": []},
                     {"enabled": True, "profiles": ["1g.10gb"]},
                     {"enabled": True, "profiles": ["3g.20gb", "3g.20gb", "1g.5gb"]},
                     {"enabled": True, "profiles": ["1g.10gb+me", "7g.80gb", "12g.120gb"]},
                     {"enabled": True, "profiles": ["1g.10gb"] * 32}):
            with self.subTest(plan=plan):
                before = copy.deepcopy(plan)
                self.assertIsNone(validate_plan(plan))
                self.assertEqual(plan, before)

    def test_plan_must_be_exactly_an_enabled_boolean_and_a_profiles_field(self):
        for plan in (None, [], "enabled", ["enabled", "profiles"], {}, {"enabled": True}, {"profiles": []},
                     {"enabled": True, "profiles": [], "gpu": GPU},
                     {"enabled": 1, "profiles": []}, {"enabled": 0, "profiles": []},
                     {"enabled": "true", "profiles": []}, {"enabled": None, "profiles": []}):
            with self.subTest(plan=plan):
                self.assertIn("enabled boolean and profiles list", str(self.refused(plan)))

    def test_profiles_must_be_a_bounded_list_of_strings(self):
        for profiles in (None, "1g.10gb", ("1g.10gb",), {"1g.10gb"}, {"1g.10gb": 1}, ["1g.10gb"] * 33,
                         [None], [1], [b"1g.10gb"], [["1g.10gb"]], ["1g.10gb", None]):
            with self.subTest(profiles=profiles):
                self.refused({"enabled": True, "profiles": profiles})

    def test_profile_names_cannot_smuggle_options_separators_or_whitespace(self):
        # Accepted names are joined with commas into one nvidia-smi -cgi argument.
        for name in ("", "all", "1g", "1g.10", "1g10gb", "10gb", "0g.10gb", "1g.0gb", "01g.10gb", "1g.010gb",
                     "1G.10GB", "1g.10gb+ME", "1g.10gb+", "1g.10gb+me+me", "1c.3g.20gb", "1g.10gb,1g.10gb",
                     " 1g.10gb", "1g.10gb ", "1g.10gb\n", "1g.10gb\x00", "-C", "--help", "1g.10gb -C",
                     "1g.10gb;reboot"):
            with self.subTest(name=name):
                self.refused({"enabled": True, "profiles": [name]})
                self.refused({"enabled": True, "profiles": ["1g.10gb", name]})

    def test_disabled_plan_cannot_carry_profiles(self):
        error = self.refused({"enabled": False, "profiles": ["1g.10gb"]})
        self.assertIn("disabled mode has no profiles", str(error))


class MigConfigurationTests(unittest.TestCase):
    def refused(self, driver, lease, plan):
        with self.assertRaises(Error) as result:
            configure_mig(driver, lease, plan)
        return result.exception

    def test_invalid_plan_is_refused_before_lease_inventory_or_driver_commands(self):
        driver = Driver()
        for lease in (LEASE, {"mode": "exclusive_gpu", "resources": []}):
            error = self.refused(driver, lease, {"enabled": False, "profiles": ["1g.10gb"]})
            self.assertEqual((error.code, error.status), ("invalid_mig_plan", 400))
        self.assertEqual((driver.observed, driver.calls), (0, []))

    def test_requires_a_configuration_lease_on_exactly_one_gpu_before_inventory(self):
        driver = Driver()
        leases = [{"mode": mode, "resources": [GPU]}
                  for mode in ("exclusive_gpu", "exclusive_host", "hardware_partition", "trusted_mps")]
        leases += [{"mode": "gpu_configuration", "resources": resources} for resources in ([], [GPU, OTHER])]
        for lease in leases:
            with self.subTest(lease=lease):
                error = self.refused(driver, lease, {"enabled": True, "profiles": ["1g.10gb"]})
                self.assertEqual((error.code, error.status), ("configuration_lease_required", 409))
        self.assertEqual((driver.observed, driver.calls), (0, []))

    def test_parent_must_be_present_healthy_idle_and_configurable_before_any_command(self):
        cases = {"absent": snapshot(gpu("Disabled", uuid=OTHER)),
                 "unhealthy": snapshot(gpu("Disabled", healthy=False)),
                 "busy": snapshot(gpu("Disabled", busy=True)),
                 "not configurable": snapshot(gpu("Disabled", modes=("exclusive_gpu",)))}
        for name, before in cases.items():
            with self.subTest(case=name):
                driver = Driver(before)
                error = self.refused(driver, LEASE, {"enabled": True, "profiles": ["1g.10gb"]})
                self.assertEqual((error.code, error.status), ("resource_changed", 409))
                self.assertEqual((driver.observed, driver.calls), (1, []))

    def test_matching_mode_and_profile_multiset_changes_nothing(self):
        cases = [(snapshot(gpu("Disabled")), {"enabled": False, "profiles": []}),
                 (snapshot(gpu("Enabled")), {"enabled": True, "profiles": []}),
                 (snapshot(gpu("Enabled"), *partitions("3g.20gb", "1g.10gb", "3g.20gb")),
                  {"enabled": True, "profiles": ["1g.10gb", "3g.20gb", "3g.20gb"]})]
        for before, plan in cases:
            with self.subTest(plan=plan):
                driver = Driver(before)
                self.assertIs(configure_mig(driver, LEASE, plan), before)
                self.assertEqual((driver.observed, driver.calls), (1, []))

    def test_enable_then_create_keeps_plan_order_and_returns_the_verified_inventory(self):
        plan = {"enabled": True, "profiles": ["3g.20gb", "1g.10gb", "3g.20gb"]}
        after = snapshot(gpu("Enabled"), *partitions("1g.10gb", "3g.20gb", "3g.20gb"))
        driver = Driver(snapshot(gpu("Disabled")), after)
        self.assertIs(configure_mig(driver, LEASE, plan), after)
        self.assertEqual(driver.calls, [step("-i", GPU, "-mig", "1", timeout=60),
                                        step("mig", "-i", GPU, "-cgi", "3g.20gb,1g.10gb,3g.20gb", "-C", timeout=60)])
        self.assertEqual(driver.observed, 2)

    def test_reshape_destroys_compute_then_gpu_instances_before_creating(self):
        before = snapshot(gpu("Enabled"), *partitions("1g.10gb", "1g.10gb"))
        after = snapshot(gpu("Enabled"), *partitions("3g.20gb", "3g.20gb"))
        driver = Driver(before, after)
        self.assertIs(configure_mig(driver, LEASE, {"enabled": True, "profiles": ["3g.20gb", "3g.20gb"]}), after)
        self.assertEqual(driver.calls, DESTROY + [step("mig", "-i", GPU, "-cgi", "3g.20gb,3g.20gb", "-C", timeout=60)])

    def test_changed_count_of_one_profile_is_a_reshape_not_a_match(self):
        before = snapshot(gpu("Enabled"), *partitions("1g.10gb", "1g.10gb"))
        after = snapshot(gpu("Enabled"), *partitions("1g.10gb"))
        driver = Driver(before, after)
        self.assertIs(configure_mig(driver, LEASE, {"enabled": True, "profiles": ["1g.10gb"]}), after)
        self.assertEqual(driver.calls, DESTROY + [step("mig", "-i", GPU, "-cgi", "1g.10gb", "-C", timeout=60)])

    def test_disable_destroys_partitions_then_switches_mode_and_creates_nothing(self):
        driver = Driver(snapshot(gpu("Enabled"), *partitions("1g.10gb")), snapshot(gpu("Disabled")))
        configure_mig(driver, LEASE, {"enabled": False, "profiles": []})
        self.assertEqual(driver.calls, DESTROY + [step("-i", GPU, "-mig", "0", timeout=60)])

    def test_clearing_or_enabling_without_profiles_issues_only_the_needed_step(self):
        cases = [(snapshot(gpu("Disabled")), snapshot(gpu("Enabled")), [step("-i", GPU, "-mig", "1", timeout=60)]),
                 (snapshot(gpu("Enabled"), *partitions("1g.10gb")), snapshot(gpu("Enabled")), DESTROY)]
        for before, after, expected in cases:
            with self.subTest(expected=expected):
                driver = Driver(before, after)
                self.assertIs(configure_mig(driver, LEASE, {"enabled": True, "profiles": []}), after)
                self.assertEqual(driver.calls, expected)

    def test_other_gpu_partitions_are_neither_counted_nor_targeted(self):
        neighbor = (gpu("Enabled", uuid=OTHER), *partitions("1g.10gb", parent=OTHER))
        plan = {"enabled": True, "profiles": ["1g.10gb"]}
        after = snapshot(gpu("Enabled"), *partitions("1g.10gb"), *neighbor)
        driver = Driver(snapshot(gpu("Enabled"), *neighbor), after)
        self.assertIs(configure_mig(driver, LEASE, plan), after)
        self.assertEqual(driver.calls, [step("mig", "-i", GPU, "-cgi", "1g.10gb", "-C", timeout=60)])
        # The neighbor's matching partition cannot stand in for the missing one either.
        driver = Driver(snapshot(gpu("Enabled"), *neighbor), snapshot(gpu("Enabled"), *neighbor))
        self.assertEqual(self.refused(driver, LEASE, plan).code, "mig_configuration_unverified")
        for args, _ in driver.calls:
            self.assertEqual(args[args.index("-i") + 1], GPU)
            self.assertNotIn(OTHER, args)

    def test_driver_must_confirm_exact_mode_profiles_and_idle_health_after_changes(self):
        plan = {"enabled": True, "profiles": ["1g.10gb", "1g.10gb"]}
        created = partitions("1g.10gb", "1g.10gb")
        cases = {"parent vanished": snapshot(*created),
                 "parent unhealthy": snapshot(gpu("Enabled", healthy=False), *created),
                 "parent busy": snapshot(gpu("Enabled", busy=True), *created),
                 "mode not switched": snapshot(gpu("Disabled"), *created),
                 "nothing created": snapshot(gpu("Enabled")),
                 "one missing": snapshot(gpu("Enabled"), *partitions("1g.10gb")),
                 "one extra": snapshot(gpu("Enabled"), *partitions("1g.10gb", "1g.10gb", "1g.10gb")),
                 "wrong profile": snapshot(gpu("Enabled"), *partitions("1g.10gb", "1g.10gb+me")),
                 "created elsewhere": snapshot(gpu("Enabled"), gpu("Enabled", uuid=OTHER),
                                               *partitions("1g.10gb", "1g.10gb", parent=OTHER))}
        for name, after in cases.items():
            with self.subTest(case=name):
                driver = Driver(snapshot(gpu("Disabled")), after)
                error = self.refused(driver, LEASE, plan)
                self.assertEqual((error.code, error.status), ("mig_configuration_unverified", 503))
                self.assertEqual((driver.observed, len(driver.calls)), (2, 2))

    def test_disable_is_unverified_while_mode_or_partitions_remain(self):
        before = snapshot(gpu("Enabled"), *partitions("1g.10gb"))
        for name, after in {"still enabled": snapshot(gpu("Enabled")),
                            "partition remains": snapshot(gpu("Disabled"), *partitions("1g.10gb"))}.items():
            with self.subTest(case=name):
                driver = Driver(before, after)
                error = self.refused(driver, LEASE, {"enabled": False, "profiles": []})
                self.assertEqual((error.code, error.status), ("mig_configuration_unverified", 503))

    def test_driver_failure_stops_the_sequence_without_a_success_or_recheck(self):
        before = snapshot(gpu("Enabled"), *partitions("1g.10gb"))
        plan = {"enabled": False, "profiles": []}
        for fail, attempted in (("-dci", 1), ("-dgi", 2), ("-mig", 3)):
            with self.subTest(fail=fail):
                driver = Driver(before, snapshot(gpu("Disabled")), fail=fail)
                self.assertEqual(self.refused(driver, LEASE, plan).code, "fixture_unavailable")
                self.assertEqual((driver.observed, len(driver.calls)), (1, attempted))
        driver = Driver(snapshot(gpu("Enabled")), snapshot(gpu("Enabled"), *partitions("1g.10gb")), fail="-cgi")
        self.assertEqual(self.refused(driver, LEASE, {"enabled": True, "profiles": ["1g.10gb"]}).code,
                         "fixture_unavailable")
        self.assertEqual(driver.observed, 1)

    def test_no_sequence_resets_the_gpu_or_omits_the_leased_device_selector(self):
        journeys = [(snapshot(gpu("Disabled")), {"enabled": True, "profiles": ["1g.10gb"]},
                     snapshot(gpu("Enabled"), *partitions("1g.10gb"))),
                    (snapshot(gpu("Enabled"), *partitions("1g.10gb")), {"enabled": False, "profiles": []},
                     snapshot(gpu("Disabled")))]
        for before, plan, after in journeys:
            driver = Driver(before, after)
            configure_mig(driver, LEASE, plan)
            for args, kw in driver.calls:
                with self.subTest(args=args):
                    self.assertEqual(args[0], "nvidia-smi")
                    self.assertEqual(args[args.index("-i") + 1], GPU)
                    self.assertFalse({"-r", "--gpu-reset"} & set(args))
                    self.assertIn(kw["timeout"], (30, 60))


if __name__ == "__main__":
    unittest.main()
