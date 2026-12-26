"""Slice admission must hold when several processes share one state directory."""
from __future__ import annotations

import multiprocessing
import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from open_vgpu.errors import Error
from open_vgpu.vgpu_oss import OpenVGPUManager

RUNNER = """
import sys
from pathlib import Path
from unittest.mock import patch
from open_vgpu import vgpu_oss
state, pidfile = sys.argv[1:3]
job = ["%s", "-c", "import os, sys, time; open(sys.argv[1], 'w').write(str(os.getpid())); time.sleep(60)", pidfile]
with patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(state) / "absent.so"):
    sys.exit(vgpu_oss.OpenVGPUManager(Path(state)).run_in_slice(gpu_index=0, mem_limit_mb=12288, gpu_total_mb=24576, command=job))
""" % sys.executable

# 24 GiB GPU with 512 MiB headroom: exactly one 12 GiB slice fits.
SLICE = {"gpu_index": 0, "mem_limit_mb": 12288, "gpu_total_mb": 24576}


def _create(state_dir, barrier, results):
    manager = OpenVGPUManager(Path(state_dir))
    barrier.wait(timeout=30)
    try:
        manager.create(**SLICE)
        results.put("admitted")
    except Error as exc:
        results.put(exc.code)
    except Exception as exc:
        results.put(repr(exc))


def _stop(state_dir, slice_id, barrier):
    manager = OpenVGPUManager(Path(state_dir))
    barrier.wait(timeout=30)
    manager.stop(slice_id)


class TestSliceLedger(unittest.TestCase):
    def test_concurrent_creates_never_oversubscribe(self) -> None:
        context = multiprocessing.get_context("spawn")
        workers = 8
        for _ in range(5):
            with tempfile.TemporaryDirectory() as td:
                barrier, results = context.Barrier(workers), context.Queue()
                processes = [context.Process(target=_create, args=(td, barrier, results)) for _ in range(workers)]
                for process in processes:
                    process.start()
                outcomes = sorted(results.get(timeout=60) for _ in processes)
                for process in processes:
                    process.join(timeout=30)
                self.assertEqual(outcomes, ["admitted"] + ["insufficient_gpu_memory"] * (workers - 1))
                self.assertEqual(OpenVGPUManager(Path(td)).committed_mb(0), 12288)

    def test_unreadable_ledger_refuses_admission_and_is_preserved(self) -> None:
        for damaged in ('{"vgpu-1": {"gpu_index": 0', "[]", '{"vgpu-1": null}', ""):
            with self.subTest(damaged=damaged), tempfile.TemporaryDirectory() as td:
                manager = OpenVGPUManager(Path(td))
                manager.create(**SLICE)
                manager.ledger_path.write_text(damaged)
                for operation in (lambda: manager.create(**SLICE), manager.list_slices, lambda: manager.stop("vgpu-1")):
                    with self.assertRaises(Error) as caught:
                        operation()
                    self.assertEqual(caught.exception.code, "slice_ledger_unreadable")
                self.assertEqual(manager.ledger_path.read_text(), damaged)

    def test_concurrent_stops_are_all_kept(self) -> None:
        context = multiprocessing.get_context("spawn")
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            ids = [manager.create(gpu_index=0, mem_limit_mb=1024, gpu_total_mb=24576)["slice_id"] for _ in range(8)]
            barrier = context.Barrier(len(ids))
            processes = [context.Process(target=_stop, args=(td, sid, barrier)) for sid in ids]
            for process in processes:
                process.start()
            for process in processes:
                process.join(timeout=60)
            self.assertEqual(manager.committed_mb(0), 0)

    def test_stopped_slice_returns_its_capacity(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            first = manager.create(**SLICE)
            with self.assertRaises(Error):
                manager.create(**SLICE)
            manager.stop(first["slice_id"])
            manager.create(**SLICE)
            self.assertEqual(manager.committed_mb(0), 12288)

    def test_terminated_run_stops_the_job_and_releases_the_slice(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            pidfile = Path(td) / "job.pid"
            env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
            runner = subprocess.Popen([sys.executable, "-c", RUNNER, td, str(pidfile)], env=env, stderr=subprocess.DEVNULL)
            deadline = time.monotonic() + 30
            while not (pidfile.exists() and pidfile.read_text()) and time.monotonic() < deadline:
                time.sleep(0.05)
            job_pid = int(pidfile.read_text())
            runner.send_signal(signal.SIGTERM)
            self.assertEqual(runner.wait(timeout=30), 128 + signal.SIGTERM)
            with self.assertRaises(ProcessLookupError):
                os.kill(job_pid, 0)
            self.assertEqual(OpenVGPUManager(Path(td)).committed_mb(0), 0)


if __name__ == "__main__":
    unittest.main()
