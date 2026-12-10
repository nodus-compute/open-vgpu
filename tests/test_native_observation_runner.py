"""Retained schema3 observation runner; a bounded model receipt is not implementation or hardware evidence."""
import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / "verification/models/reference-results/native-observation-v1"
SOURCE = REFERENCE / "source"
RETAINED = ("checker.py", "native_handback.py", "native_handback_recovery.py",
            "native_observation.py", "run_native_observation.py")
NEVER_ROUTE = "PersistNeverParticipatedNativeIntent"


def load_runner():
    """Import the retained script beside its own models, leaving no bytecode or importable siblings behind."""
    siblings = [name[:-3] for name in RETAINED[:-1]]
    saved = {name: sys.modules.pop(name, None) for name in siblings}
    spec = importlib.util.spec_from_file_location("retained_native_observation_runner",
                                                  SOURCE / "run_native_observation.py")
    module = importlib.util.module_from_spec(spec)
    with patch.object(sys, "path", [str(SOURCE), *sys.path]), patch.object(sys, "dont_write_bytecode", True):
        try:
            spec.loader.exec_module(module)
        finally:
            for name in siblings:
                sys.modules.pop(name, None)
            sys.modules.update({name: previous for name, previous in saved.items() if previous is not None})
    return module


runner = load_runner()
BASELINES = [(origin, None) for origin in runner.ORIGINS]
MUTANTS = [(origin, mutant) for mutant, (origin, _) in runner.MUTATIONS.items()]


def receipt(outcome, *, completed=False, violated=(), actions=()):
    return {"outcome": outcome, "exhaustive_search_completed": completed, "violated_properties": list(violated),
            "counterexample": [{"action": action, "state": {}} for action in actions],
            "states_explored": 3, "transitions_explored": 5}


class Explorer:
    """Stands in for the checker: each job gets the receipt the runner requires unless overridden by name."""
    def __init__(self, **overrides):
        self.overrides = overrides
        self.calls = []

    def __call__(self, model, mutation=None, max_states=None):
        self.calls.append((model.origin, mutation, max_states))
        name = mutation or "baseline-" + model.origin
        if name in self.overrides:
            return dict(self.overrides[name])
        if mutation is None:
            return receipt("passed", completed=True)
        return receipt("counterexample", violated=[runner.MUTATIONS[mutation][1]], actions=["Init", NEVER_ROUTE])


class NativeObservationRunnerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / "results" / "observation"

    def main(self, *args, explore=None):
        stdout, stderr = io.StringIO(), io.StringIO()
        argv = ["run_native_observation.py", "--output", str(self.output), *args]
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(sys, "argv", argv))
            stack.enter_context(contextlib.redirect_stdout(stdout))
            stack.enter_context(contextlib.redirect_stderr(stderr))
            if explore is not None:
                stack.enter_context(patch.object(runner, "explore", explore))
            code = runner.main()
        self.assertEqual(stdout.getvalue(), (self.output / "summary.json").read_text())
        return code, json.loads(stdout.getvalue())

    def load(self, name):
        return json.loads((self.output / name).read_text())

    def rows(self, summary):
        return {row["receipt"]: row for row in summary["runs"]}

    def test_explores_each_origin_baseline_then_each_mutation_under_the_requested_guard(self):
        explore = Explorer()
        code, summary = self.main("--max-states", "7", explore=explore)
        self.assertEqual(code, 0)
        self.assertEqual(explore.calls, [(origin, mutant, 7) for origin, mutant in BASELINES + MUTANTS])
        self.assertTrue(summary["bounded_checks_passed"])
        self.assertEqual([(row["origin"], row["mutation"]) for row in summary["runs"]], BASELINES + MUTANTS)
        for row in summary["runs"]:
            with self.subTest(receipt=row["receipt"]):
                expected = None if row["mutation"] is None else runner.MUTATIONS[row["mutation"]][1]
                self.assertEqual(row, {"origin": row["origin"], "mutation": row["mutation"],
                    "expected_property": expected, "expected_result_observed": True,
                    "outcome": "passed" if row["mutation"] is None else "counterexample", "states": 3,
                    "transitions": 5, "receipt": (row["mutation"] or "baseline-" + row["origin"]) + ".json"})
        self.assertEqual({path.name for path in self.output.iterdir()},
                         {"summary.json", "source", *self.rows(summary)})

    def test_state_guard_defaults_to_half_a_million(self):
        explore = Explorer()
        self.main(explore=explore)
        self.assertEqual({guard for _, _, guard in explore.calls}, {500000})

    def test_summary_never_claims_conformance_or_hardware_qualification(self):
        for explore in (Explorer(), Explorer(**{"baseline-fresh": receipt("incomplete_state_limit")})):
            self.output = Path(self.tmp.name) / ("claims-%d" % len(explore.overrides))
            _, summary = self.main(explore=explore)
            self.assertIs(summary["implementation_conformance"], False)
            self.assertIs(summary["hardware_qualified"], False)
            self.assertIn("no refinement or liveness proof", summary["claim"])

    def test_summary_and_every_receipt_bind_byte_identical_retained_sources(self):
        _, summary = self.main(explore=Explorer())
        hashes = {name: hashlib.sha256((SOURCE / name).read_bytes()).hexdigest() for name in RETAINED}
        self.assertEqual(summary["source_sha256"], hashes)
        self.assertEqual(sorted(path.name for path in (self.output / "source").iterdir()), sorted(RETAINED))
        for name in RETAINED:
            self.assertEqual((self.output / "source" / name).read_bytes(), (SOURCE / name).read_bytes())
        for name in self.rows(summary):
            self.assertEqual(self.load(name)["source_sha256"], hashes)

    def test_baseline_must_both_pass_and_complete_the_exhaustive_search(self):
        cases = {"incomplete": receipt("incomplete_state_limit"), "unfinished pass": receipt("passed"),
                 "violation": receipt("counterexample", violated=["Schema3FencesNewHistory"], actions=["Init"]),
                 "completed violation": receipt("counterexample", completed=True)}
        for index, (name, result) in enumerate(cases.items()):
            with self.subTest(case=name):
                self.output = Path(self.tmp.name) / ("baseline-%d" % index)
                code, summary = self.main(explore=Explorer(**{"baseline-legacy_no_consent": result}))
                self.assertEqual((code, summary["bounded_checks_passed"]), (1, False))
                rows = self.rows(summary)
                failed = rows.pop("baseline-legacy_no_consent.json")
                self.assertEqual((failed["expected_result_observed"], failed["outcome"]), (False, result["outcome"]))
                # Later jobs still run and keep their own receipts.
                self.assertEqual(len(rows), len(BASELINES + MUTANTS) - 1)
                self.assertTrue(all(row["expected_result_observed"] for row in rows.values()))
                self.assertTrue(all((self.output / name).is_file() for name in rows))

    def test_mutation_must_expose_its_intended_property_not_merely_any_failure(self):
        intended = runner.MUTATIONS["omit_schema3"][1]
        cases = {"undetected": (receipt("passed", completed=True), False),
                 "incomplete": (receipt("incomplete_state_limit"), False),
                 "other property": (receipt("counterexample", violated=["EverEnabledHistoryIsSticky"]), False),
                 "named without witness": (receipt("passed", completed=True, violated=[intended]), False),
                 "among several": (receipt("counterexample", violated=["EverEnabledHistoryIsSticky", intended]), True)}
        for index, (name, (result, valid)) in enumerate(cases.items()):
            with self.subTest(case=name):
                self.output = Path(self.tmp.name) / ("mutation-%d" % index)
                code, summary = self.main(explore=Explorer(omit_schema3=result))
                self.assertEqual((code, summary["bounded_checks_passed"]), (0 if valid else 1, valid))
                row = self.rows(summary)["omit_schema3.json"]
                self.assertEqual((row["expected_result_observed"], row["expected_property"]), (valid, intended))

    def test_inherited_mutations_need_a_witness_through_the_never_enabled_route(self):
        intended = runner.MUTATIONS["omit_full_wait"][1]
        elsewhere = receipt("counterexample", violated=[intended], actions=["Init", "PersistNodeDeleteIntent"])
        code, summary = self.main(explore=Explorer(omit_full_wait=elsewhere, omit_schema3=receipt(
            "counterexample", violated=[runner.MUTATIONS["omit_schema3"][1]], actions=["Init"])))
        self.assertEqual((code, summary["bounded_checks_passed"]), (1, False))
        rows = self.rows(summary)
        self.assertFalse(rows.pop("omit_full_wait.json")["expected_result_observed"])
        # Mutants of the new transitions are not held to the inherited-route witness.
        self.assertTrue(all(row["expected_result_observed"] for row in rows.values()))
        routed = {name[:-5] for name in self.rows(summary) if "required_witness_route" in self.load(name)}
        self.assertEqual(routed, set(runner.INHERITED_NEVER_ROUTE_MUTANTS))
        self.assertTrue(routed < set(runner.MUTATIONS))
        self.assertEqual(self.load("omit_full_wait.json")["required_witness_route"], "never_enabled")

    def test_existing_destination_is_refused_before_exploring_or_overwriting(self):
        self.output.mkdir(parents=True)
        (self.output / "summary.json").write_text("operator result\n")
        explore = Explorer()
        with patch.object(sys, "argv", ["run_native_observation.py", "--output", str(self.output)]), \
                patch.object(runner, "explore", explore), self.assertRaises(FileExistsError):
            runner.main()
        self.assertEqual(explore.calls, [])
        self.assertEqual([path.name for path in self.output.iterdir()], ["summary.json"])
        self.assertEqual((self.output / "summary.json").read_text(), "operator result\n")

    def test_missing_output_or_nonpositive_guard_is_a_usage_error_that_writes_nothing(self):
        explore = Explorer()
        for args in (["--max-states", "0", "--output", str(self.output)],
                     ["--max-states", "-5", "--output", str(self.output)],
                     ["--max-states", "many", "--output", str(self.output)], ["--max-states", "5"], []):
            with self.subTest(args=args), patch.object(sys, "argv", ["run_native_observation.py", *args]), \
                    patch.object(runner, "explore", explore), contextlib.redirect_stderr(io.StringIO()), \
                    self.assertRaises(SystemExit) as result:
                runner.main()
            self.assertEqual(result.exception.code, 2)
        self.assertEqual(explore.calls, [])
        self.assertFalse(self.output.parent.exists())

    def test_state_guard_of_one_is_an_honest_incomplete_run_with_retained_receipts(self):
        code, summary = self.main("--max-states", "1")
        self.assertEqual((code, summary["bounded_checks_passed"]), (1, False))
        self.assertEqual(len(summary["runs"]), len(BASELINES + MUTANTS))
        for row in summary["runs"]:
            with self.subTest(receipt=row["receipt"]):
                self.assertEqual((row["outcome"], row["expected_result_observed"], row["states"]),
                                 ("incomplete_state_limit", False, 1))
                result = self.load(row["receipt"])
                self.assertEqual((result["outcome"], result["exhaustive_search_completed"],
                                  result["max_states_guard"], result["counterexample"]),
                                 ("incomplete_state_limit", False, 1, []))

    def test_committed_reference_run_reproduces_from_its_retained_sources(self):
        committed = json.loads((REFERENCE / "summary.json").read_text())
        guard = json.loads((REFERENCE / committed["runs"][0]["receipt"]).read_text())["max_states_guard"]
        code, summary = self.main("--max-states", str(guard))
        self.assertEqual(code, 0)
        self.assertEqual(summary, committed)
        self.assertEqual({path.name for path in self.output.iterdir()}, {path.name for path in REFERENCE.iterdir()})
        for row in committed["runs"]:
            with self.subTest(receipt=row["receipt"]):
                expected = json.loads((REFERENCE / row["receipt"]).read_text())
                actual = self.load(row["receipt"])
                # Wall-clock duration is the only field a faithful rerun may change.
                self.assertEqual({**actual, "elapsed_seconds": None}, {**expected, "elapsed_seconds": None})


if __name__ == "__main__":
    unittest.main()
