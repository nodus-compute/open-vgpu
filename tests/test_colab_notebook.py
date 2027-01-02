"""Exercise the notebook's checkout and shim handoff without Colab or a GPU."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import ExitStack
from importlib.machinery import SourceFileLoader
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest import mock

EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


def code_cells(path):
    notebook = json.loads(path.read_text(encoding="utf-8"))
    return ["".join(cell["source"]) for cell in notebook["cells"] if cell["cell_type"] == "code"]


class WorkloadStarted(Exception):
    """Stop at the point the notebook would launch a preloaded workload."""


class ColabNotebookTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.content = self.root / "content"
        self.temp = self.root / "tmp"
        self.temp.mkdir()
        self.legacy = [self.content / "open-vgpu", self.temp / "open-vgpu"]
        self.cells = code_cells(EXAMPLES / "colab/open_vgpu_quickstart_and_stress.ipynb")
        self.kernel = ModuleType("colab_session")
        self.built = []
        self.preloaded = []
        self.clone_fails = False
        self.build_fails = False
        self.build_produces_shim = True
        self.start_local_command = subprocess.Popen
        self.display = mock.Mock()
        stack.enter_context(mock.patch.dict(sys.modules, {
            "IPython.display": SimpleNamespace(HTML=str, display=self.display),
        }))
        stack.enter_context(mock.patch.object(tempfile, "tempdir", str(self.temp)))
        stack.enter_context(mock.patch.object(subprocess, "run", self.run_command))
        stack.enter_context(mock.patch.object(subprocess, "Popen", self.start_workload))
        remove_tree = shutil.rmtree

        def remove_inside_sandbox(path, *args, **kwargs):
            self.assertIn(self.root, Path(path).resolve().parents)
            return remove_tree(path, *args, **kwargs)

        stack.enter_context(mock.patch.object(shutil, "rmtree", remove_inside_sandbox))

    def run_step(self, step):
        source = self.cells[step - 1]
        # Redirect the original fixed paths even when running against old revisions.
        for old, new in zip(("/content", "/content/open-vgpu", "/tmp/open-vgpu", "/tmp"),
                            (self.content, *self.legacy, self.temp)):
            source = source.replace(f'"{old}"', repr(str(new)))
        # Loading into the same module preserves kernel state even when a cell raises.
        cell = self.temp / f"step_{step}.py"
        cell.write_text(source, encoding="utf-8")
        SourceFileLoader(self.kernel.__name__, str(cell)).exec_module(self.kernel)

    def run_command(self, args, **kwargs):
        if args[0] == "nvidia-smi":
            return subprocess.CompletedProcess(args, 0, "0, Tesla T4, 535, 15360\n")
        if args[:2] == ["git", "clone"]:
            repo = Path(args[-1])
            self.assertIn(self.root, repo.resolve().parents)
            repo.mkdir()
            if self.clone_fails:
                self.fail_after_writing(repo / "partial-checkout")
            return subprocess.CompletedProcess(args, 0)
        if args[0] == "sh":
            build = Path(args[-1])
            self.assertIn(self.root, build.resolve().parents)
            if self.build_fails:
                build.mkdir(parents=True)
                self.fail_after_writing(build / "partial-build")
            if not self.build_produces_shim:
                return subprocess.CompletedProcess(args, 0)
            shim = build / "libopenvgpu.so"
            shim.parent.mkdir(parents=True)
            shim.write_text("built shim")
            self.built.append(shim)
            return subprocess.CompletedProcess(args, 0)
        if kwargs.get("env", {}).get("DEMO_MODE") == "native":
            return subprocess.CompletedProcess(args, 0, 'OUT_JSON:{"cuda_total_mib": 15360}')
        self.start_workload(args, **kwargs)

    def fail_after_writing(self, path):
        script = "import pathlib, sys; pathlib.Path(sys.argv[1]).write_text('partial'); sys.exit(1)"
        with self.start_local_command([sys.executable, "-c", script, str(path)]) as process:
            subprocess.CompletedProcess(process.args, process.wait()).check_returncode()

    def start_workload(self, args, *, env, **kwargs):
        self.preloaded.append(env["LD_PRELOAD"])
        raise WorkloadStarted

    def seed_legacy_shim(self, repo):
        shim = repo / "shim" / "build" / "libopenvgpu.so"
        shim.parent.mkdir(parents=True)
        shim.write_text("pre-existing shim")
        return shim

    def test_quickstart_links_run_the_same_code(self):
        self.assertEqual(self.cells, code_cells(EXAMPLES / "colab_quickstart.ipynb"))

    def test_setup_and_rerun_preserve_existing_work(self):
        original = [self.seed_legacy_shim(repo) for repo in self.legacy]
        uncommitted = self.legacy[0] / "training.py"
        uncommitted.write_text("local edits")
        self.run_step(1)
        self.assertTrue(uncommitted.exists(), "setup deleted an unrelated file in the user's checkout")
        self.assertEqual(uncommitted.read_text(), "local edits")
        for shim in original:
            self.assertEqual(shim.read_text(), "pre-existing shim")

        first = self.built[-1]
        saved_work = first.parent / "saved-work.txt"
        saved_work.write_text("my notebook output")
        self.run_step(1)
        self.assertNotEqual(self.built[-1], first)
        self.assertEqual(saved_work.read_text(), "my notebook output")
        self.assertTrue(first.is_file())

        for step in (2, 3, 4):
            with self.subTest(step=step), self.assertRaises(WorkloadStarted):
                self.run_step(step)
        self.assertEqual(self.preloaded, [str(self.built[-1])] * 3)

    def test_setup_keeps_preload_outside_a_spaced_temp_directory(self):
        custom = self.temp / "GPU Jobs"
        custom.mkdir()
        with mock.patch.object(tempfile, "tempdir", str(custom)):
            self.run_step(1)
        self.assertNotIn(custom, self.built[-1].parents)

    def test_workloads_require_step_1_even_with_a_legacy_build(self):
        self.seed_legacy_shim(self.legacy[0])
        for step in (2, 3, 4):
            with self.subTest(step=step):
                self.run_step(step)
                self.assertIn("Please run <b>Step 1</b>", self.display.call_args.args[0])
        self.assertEqual(self.preloaded, [])

    def test_missing_gpu_tool_invalidates_the_previous_build(self):
        self.run_step(1)
        with (
            mock.patch.object(subprocess, "run", side_effect=FileNotFoundError("nvidia-smi")),
            self.assertRaisesRegex(RuntimeError, "Enable a GPU runtime"),
        ):
            self.run_step(1)
        self.assertTrue(self.built[-1].is_file())
        self.run_step(2)
        self.assertIn("Please run <b>Step 1</b>", self.display.call_args.args[0])
        self.assertEqual(self.preloaded, [])

    def test_failed_rerun_clears_the_previous_build(self):
        self.run_step(1)
        self.build_fails = True
        with self.assertRaisesRegex(RuntimeError, "Rerun Step 1"):
            self.run_step(1)
        self.assertTrue(self.built[-1].is_file())
        self.run_step(2)
        self.assertIn("Please run <b>Step 1</b>", self.display.call_args.args[0])
        self.assertEqual(self.preloaded, [])

    def test_repeated_failed_attempts_remove_only_their_own_checkout(self):
        legacy = [self.seed_legacy_shim(repo) for repo in self.legacy]
        self.run_step(1)
        first = self.built[-1]
        saved_work = first.parent / "saved-work.txt"
        saved_work.write_text("my notebook output")
        other_checkout = self.seed_legacy_shim(self.temp / "open-vgpu-other")
        existing = set(self.temp.glob("open-vgpu-*"))

        for failure in ("clone", "build", "missing shim", "build"):
            with self.subTest(failure=failure):
                self.clone_fails = failure == "clone"
                self.build_fails = failure == "build"
                self.build_produces_shim = failure != "missing shim"
                with self.assertRaisesRegex(RuntimeError, "Rerun Step 1") as error:
                    self.run_step(1)
                if failure != "missing shim":
                    self.assertIsInstance(error.exception.__cause__, subprocess.CalledProcessError)
                self.assertEqual(set(self.temp.glob("open-vgpu-*")), existing)
                self.assertIsNone(self.kernel.OPEN_VGPU_SHIM)
                self.assertEqual(first.read_text(), "built shim")
                self.assertEqual(saved_work.read_text(), "my notebook output")
                for shim in [*legacy, other_checkout]:
                    self.assertEqual(shim.read_text(), "pre-existing shim")

        self.build_fails = False
        self.run_step(1)
        self.assertEqual(len(set(self.temp.glob("open-vgpu-*")) - existing), 1)
        self.assertNotEqual(self.built[-1], first)
        with self.assertRaises(WorkloadStarted):
            self.run_step(2)
        self.assertEqual(self.preloaded, [str(self.built[-1])])

    def test_temp_creation_failure_after_success_preserves_previous_checkout(self):
        self.run_step(1)
        first = self.built[-1]
        existing = set(self.temp.glob("open-vgpu-*"))
        make_temp = tempfile.mkdtemp

        def make_temp_in_missing_parent(*, prefix, dir):
            return make_temp(prefix=prefix, dir=Path(dir) / "missing")

        with (
            mock.patch.object(tempfile, "mkdtemp", make_temp_in_missing_parent),
            self.assertRaisesRegex(RuntimeError, "Rerun Step 1") as error,
        ):
            self.run_step(1)
        self.assertIsInstance(error.exception.__cause__, FileNotFoundError)
        self.assertEqual(set(self.temp.glob("open-vgpu-*")), existing)
        self.assertEqual(first.read_text(), "built shim")
        self.assertIsNone(self.kernel.OPEN_VGPU_SHIM)
