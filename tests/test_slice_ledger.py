"""Slice admission must hold when several processes share one state directory."""
from __future__ import annotations

import errno
import fcntl
import io
import json
import multiprocessing
import os
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

from open_vgpu.errors import Error
from open_vgpu import vgpu_oss
from open_vgpu.vgpu_oss import OpenVGPUManager

JOB = """
import os
import sys
import time
from pathlib import Path

pidfile, exit_file = map(Path, sys.argv[1:3])
ready = pidfile.with_suffix(".tmp")
ready.write_text(str(os.getpid()))
ready.replace(pidfile)
deadline = time.monotonic() + 30
while not exit_file.exists() and time.monotonic() < deadline:
    time.sleep(0.02)
"""

RUNNER = """
import os
import signal
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import patch
from open_vgpu import vgpu_oss

state, pidfile, exit_file, job_source, mode = sys.argv[1:]
job = [sys.executable, "-c", job_source, pidfile, exit_file]
popen = subprocess.Popen
if mode == "nohup":
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
elif mode == "terminal":
    # Background test runners can inherit SIG_IGN from the calling shell.
    signal.signal(signal.SIGINT, signal.default_int_handler)

def launch(*args, **kwargs):
    proc = popen(*args, **kwargs)
    if mode == "signal-during-spawn":
        deadline = time.monotonic() + 5
        while not Path(pidfile).exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        os.kill(os.getpid(), signal.SIGTERM)
    return proc

with patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(state) / "absent.so"), patch.object(subprocess, "Popen", launch):
    sys.exit(vgpu_oss.OpenVGPUManager(Path(state)).run_in_slice(gpu_index=0, mem_limit_mb=12288, gpu_total_mb=24576, command=job))
"""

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

    @contextmanager
    def running_job(self, state_dir, mode="normal"):
        pidfile, exit_file = state_dir / "job.pid", state_dir / "job.exit"
        env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
        runner = subprocess.Popen(
            [sys.executable, "-c", RUNNER, str(state_dir), str(pidfile), str(exit_file), JOB, mode],
            env=env,
            stderr=subprocess.DEVNULL,
        )
        try:
            deadline = time.monotonic() + 10
            while not (pidfile.exists() and pidfile.read_text()) and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertTrue(pidfile.exists() and pidfile.read_text(), "workload did not start")
            yield runner, int(pidfile.read_text()), exit_file
        finally:
            exit_file.touch()
            try:
                runner.wait(timeout=5)
            except subprocess.TimeoutExpired:
                runner.kill()
                runner.wait(timeout=5)

    def test_public_stop_preserves_live_reservation_after_supervisor_exit(self) -> None:
        with tempfile.TemporaryDirectory() as td, self.running_job(Path(td)) as job:
            runner, job_pid, exit_file = job
            manager = OpenVGPUManager(Path(td))
            [record] = manager.list_slices(active_only=True)
            sid = record["slice_id"]
            before = manager.ledger_path.read_bytes()
            for owner_crashed in (False, True):
                with self.subTest(owner_crashed=owner_crashed):
                    if owner_crashed:
                        runner.kill()
                        self.assertEqual(runner.wait(timeout=5), -signal.SIGKILL)
                    with self.assertRaises(Error) as stopped:
                        manager.stop(sid)
                    self.assertEqual(stopped.exception.code, "slice_in_use")
                    self.assertEqual(manager.ledger_path.read_bytes(), before)
                    os.kill(job_pid, 0)
                    with self.assertRaises(Error) as admitted:
                        manager.create(**SLICE)
                    self.assertEqual(admitted.exception.code, "insufficient_gpu_memory")

            exit_file.touch()
            deadline = time.monotonic() + 5
            while True:
                try:
                    self.assertEqual(manager.stop(sid)["state"], "stopped")
                    break
                except Error as exc:
                    if exc.code != "slice_in_use" or time.monotonic() >= deadline:
                        raise
                    time.sleep(0.02)
            self.assertEqual(manager.committed_mb(0), 0)
            manager.create(**SLICE)

    def test_run_preserves_name_and_sm_limit(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            real_popen = subprocess.Popen

            def check_launch(*args, **kwargs):
                [record] = manager.list_slices(active_only=True)
                self.assertEqual(record["name"], "training")
                self.assertEqual(record["sm_limit_pct"], 40)
                self.assertEqual(kwargs["env"]["VGPU_SM_LIMIT"], "40")
                self.assertEqual(kwargs["env"]["CUDA_DEVICE_SM_LIMIT"], "40")
                return real_popen(*args, **kwargs)

            with (patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                  patch.object(subprocess, "Popen", side_effect=check_launch)):
                self.assertEqual(manager.run_in_slice(**SLICE, name="training", sm_limit_pct=40,
                                                     command=[sys.executable, "-c", "pass"]), 0)

    def test_run_works_when_exclusive_flock_requires_a_writable_fd(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            flock = fcntl.flock

            def require_writable(fd, operation):
                access = fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE
                if operation & fcntl.LOCK_EX and access == os.O_RDONLY:
                    raise OSError(errno.EBADF, "exclusive flock requires a writable descriptor")
                return flock(fd, operation)

            def check_launch(*args, **kwargs):
                [fd] = kwargs["pass_fds"]
                info = os.fstat(fd)
                self.assertTrue(stat.S_ISREG(info.st_mode))
                self.assertEqual(stat.S_IMODE(info.st_mode), 0o600)
                [record] = manager.list_slices(active_only=True)
                self.assertEqual(record["run_lock"], [info.st_dev, info.st_ino])
                return popen(*args, **kwargs)

            popen = subprocess.Popen
            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(fcntl, "flock", side_effect=require_writable),
                patch.object(subprocess, "Popen", side_effect=check_launch),
            ):
                manual = manager.create(**SLICE)
                self.assertEqual(manual["state"], "reserved")
                manager.stop(manual["slice_id"])
                self.assertEqual(manager.run_in_slice(**SLICE, command=[sys.executable, "-c", "pass"]), 0)
            self.assertEqual(manager.committed_mb(0), 0)
            self.assertEqual(list(manager.vgpu_dir.rglob("*.lock")), [manager.lock_path])

    def test_failed_run_lock_setup_or_publication_removes_only_its_lock(self) -> None:
        for failure in ("flock", "save", "save-with-replacement"):
            with self.subTest(failure=failure):
                self._check_failed_publication(failure)

    def _check_failed_publication(self, failure: str) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            flock = fcntl.flock
            observed = []

            def fail_lock(fd, operation):
                if operation == fcntl.LOCK_EX | fcntl.LOCK_NB:
                    [lock] = manager.vgpu_dir.glob("*/run.lock")
                    self.assertEqual(lock.stat().st_ino, os.fstat(fd).st_ino)
                    observed.append(lock)
                    if failure == "flock":
                        raise OSError(errno.EIO, "cannot acquire run lock")
                return flock(fd, operation)

            def fail_save(data):
                [record] = data.values()
                [lock] = observed
                self.assertEqual(record["run_lock"], [lock.stat().st_dev, lock.stat().st_ino])
                if failure == "save-with-replacement":
                    lock.unlink()
                    lock.write_text("replacement")
                raise OSError(errno.EIO, "cannot publish reservation")

            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(fcntl, "flock", side_effect=fail_lock),
                patch.object(manager, "_save", side_effect=fail_save),
                patch.object(subprocess, "Popen") as spawn,
            ):
                if failure == "flock":
                    with self.assertRaises(Error) as caught:
                        manager.run_in_slice(**SLICE, command=["unused"])
                    self.assertEqual(caught.exception.code, "slice_run_lock_unavailable")
                else:
                    with self.assertRaisesRegex(OSError, "cannot publish reservation"):
                        manager.run_in_slice(**SLICE, command=["unused"])
                spawn.assert_not_called()
            [lock] = observed
            if failure == "save-with-replacement":
                self.assertEqual(lock.read_text(), "replacement")
            else:
                self.assertFalse(lock.exists())
            self.assertEqual(manager.list_slices(), [])

    def test_interrupted_publication_leaves_a_reclaimable_reservation(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            replace = os.replace

            def interrupt(source, target):
                replace(source, target)
                raise KeyboardInterrupt

            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(os, "replace", side_effect=interrupt),
                patch.object(subprocess, "Popen") as spawn,
                self.assertRaises(KeyboardInterrupt),
            ):
                manager.run_in_slice(**SLICE, command=["unused"])
            spawn.assert_not_called()
            [rec] = manager.list_slices(active_only=True)
            self.assertEqual(manager.stop(rec["slice_id"])["state"], "stopped")
            self.assertEqual(manager.committed_mb(0), 0)

    def test_release_write_failure_reports_warning_and_preserves_job_status(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            save = manager._save

            def full_disk_on_release(records):
                if any(record["state"] == "stopped" for record in records.values()):
                    raise OSError(errno.ENOSPC, "no space left")
                save(records)

            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(manager, "_save", side_effect=full_disk_on_release),
                patch("sys.stderr", new_callable=io.StringIO) as warnings,
            ):
                self.assertEqual(manager.run_in_slice(**SLICE, command=[sys.executable, "-c", "raise SystemExit(42)"]), 42)
            self.assertIn("no space left", warnings.getvalue())
            [rec] = manager.list_slices(active_only=True)
            manager.stop(rec["slice_id"])
            self.assertEqual(manager.committed_mb(0), 0)

    def test_stop_keeps_lock_until_ledger_save_succeeds_and_preserves_replacement(self) -> None:
        with tempfile.TemporaryDirectory() as td, self.running_job(Path(td)) as job:
            runner, _, exit_file = job
            runner.kill()
            self.assertEqual(runner.wait(timeout=5), -signal.SIGKILL)
            exit_file.touch()
            manager = OpenVGPUManager(Path(td))
            [record] = manager.list_slices(active_only=True)
            sid = record["slice_id"]
            lock = manager.vgpu_dir / sid / "run.lock"
            before = manager.ledger_path.read_bytes()
            save = manager._save

            def fail_save(data):
                self.assertEqual(data[sid]["state"], "stopped")
                self.assertEqual([lock.stat().st_dev, lock.stat().st_ino], record["run_lock"])
                raise OSError(errno.EIO, "cannot save stopped reservation")

            with patch.object(manager, "_save", side_effect=fail_save):
                deadline = time.monotonic() + 5
                while True:
                    try:
                        with self.assertRaisesRegex(OSError, "cannot save stopped reservation"):
                            manager.stop(sid)
                        break
                    except Error as exc:
                        if exc.code != "slice_in_use" or time.monotonic() >= deadline:
                            raise
                        time.sleep(0.02)
            self.assertEqual(manager.ledger_path.read_bytes(), before)
            self.assertTrue(lock.is_file())

            def replace_after_save(data):
                save(data)
                lock.unlink()
                lock.write_text("replacement")

            with patch.object(manager, "_save", side_effect=replace_after_save):
                self.assertEqual(manager.stop(sid)["state"], "stopped")
            self.assertEqual(lock.read_text(), "replacement")
            self.assertEqual(manager.committed_mb(0), 0)

    def test_cleanup_rechecks_a_transient_lock_without_releasing_a_live_holder(self) -> None:
        self._check_cleanup_lock(transient=True)
        self._check_cleanup_lock(transient=False)

    def _check_cleanup_lock(self, *, transient):
        with self.subTest(transient=transient), tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            held = []
            stop = manager.stop

            def launch(*args, pass_fds, **kwargs):
                # A concurrent fork keeps the file description until it
                # execs, even when this command cannot be started.
                held.append(os.dup(pass_fds[0]))
                raise FileNotFoundError("missing command")

            def release(slice_id):
                try:
                    return stop(slice_id)
                except Error as exc:
                    self.assertEqual(exc.code, "slice_in_use")
                    self.assertEqual(manager.committed_mb(0), SLICE["mem_limit_mb"])
                    if transient:
                        os.close(held.pop())
                    raise

            try:
                with (
                    patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                    patch.object(subprocess, "Popen", side_effect=launch),
                    patch.object(manager, "stop", side_effect=release),
                    patch("sys.stderr", new_callable=io.StringIO) as warnings,
                    self.assertRaisesRegex(FileNotFoundError, "missing command"),
                ):
                    manager.run_in_slice(**SLICE, command=["missing"])
                if transient:
                    self.assertEqual(manager.committed_mb(0), 0)
                    self.assertEqual(warnings.getvalue(), "")
                else:
                    self.assertIn("could not release slice", warnings.getvalue())
                    self.assertEqual(manager.committed_mb(0), SLICE["mem_limit_mb"])
            finally:
                for fd in held:
                    os.close(fd)

    def test_run_does_not_accumulate_lock_files(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            with patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"):
                for _ in range(3):
                    with self.assertRaises(FileNotFoundError):
                        manager.run_in_slice(**SLICE, command=[str(Path(td) / "absent")])
            self.assertEqual(manager.committed_mb(0), 0)
            self.assertEqual(list(manager.vgpu_dir.rglob("*.lock")), [manager.lock_path])

    def test_create_uses_one_snapshot_and_never_replaces_an_existing_id(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            with patch.object(manager, "_load", wraps=manager._load) as read:
                first = manager.create(**SLICE)
            with self.subTest("snapshot"):
                self.assertEqual(read.call_count, 1)
            before = manager.ledger_path.read_bytes()
            with patch.object(vgpu_oss.uuid, "uuid4") as uuid4:
                uuid4.return_value.hex = first["slice_id"].removeprefix("vgpu-")
                with self.assertRaises(Error):
                    manager.create(**{**SLICE, "gpu_index": 1})
            self.assertEqual(manager.ledger_path.read_bytes(), before)
            self.assertEqual(manager.committed_mb(0), SLICE["mem_limit_mb"])

    def test_run_is_protected_before_spawn_and_released_on_spawn_failure(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            other_manager = OpenVGPUManager(Path(td))

            def fail_spawn(*args, **kwargs):
                [record] = other_manager.list_slices(active_only=True)
                self.assertEqual(record["state"], "running")
                with self.assertRaises(Error) as stopped:
                    other_manager.stop(record["slice_id"])
                self.assertEqual(stopped.exception.code, "slice_in_use")
                other = other_manager.create(**{**SLICE, "gpu_index": 1})
                self.assertEqual(other_manager.stop(other["slice_id"])["state"], "stopped")
                raise FileNotFoundError("workload executable missing")

            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(subprocess, "Popen", side_effect=fail_spawn),
                self.assertRaisesRegex(FileNotFoundError, "workload executable missing"),
            ):
                manager.run_in_slice(**SLICE, command=["missing"])
            self.assertEqual(manager.committed_mb(0), 0)
            self.assertEqual(manager.list_slices(active_only=True), [])

    def test_stop_checks_run_ownership_even_if_record_is_marked_reserved(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))

            def fail_spawn(*args, **kwargs):
                [record] = manager.list_slices(active_only=True)
                sid = record["slice_id"]
                record["state"] = "reserved"
                manager.ledger_path.write_text(json.dumps({sid: record}))
                with self.assertRaises(Error) as stopped:
                    manager.stop(sid)
                self.assertEqual(stopped.exception.code, "slice_in_use")
                raise FileNotFoundError("workload executable missing")

            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(subprocess, "Popen", side_effect=fail_spawn),
                self.assertRaisesRegex(FileNotFoundError, "workload executable missing"),
            ):
                manager.run_in_slice(**SLICE, command=["missing"])
            self.assertEqual(manager.committed_mb(0), 0)

    def test_stop_refuses_missing_symlinked_or_replaced_run_lock(self) -> None:
        for artifact in ("directory", "file"):
            with self.subTest(artifact=artifact):
                self._check_lock_evidence(artifact)

    def _check_lock_evidence(self, artifact: str) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))

            def fail_spawn(*args, **kwargs):
                [record] = manager.list_slices(active_only=True)
                sid = record["slice_id"]
                lock = manager.vgpu_dir / sid
                if artifact == "file":
                    lock /= "run.lock"
                original = lock.with_suffix(".original")
                mode = 0o600 if artifact == "file" else 0o700
                self.assertEqual(stat.S_IMODE(lock.stat().st_mode), mode)
                before = manager.ledger_path.read_bytes()
                lock.rename(original)
                try:
                    for substitute in ("missing", "symlink", "replacement"):
                        with self.subTest(substitute=substitute):
                            if substitute == "symlink":
                                lock.symlink_to(original)
                            if substitute == "replacement":
                                if artifact == "directory":
                                    lock.mkdir(mode=mode)
                                else:
                                    lock.touch(mode=mode)
                            try:
                                with self.assertRaises(Error) as stopped:
                                    manager.stop(sid)
                                self.assertEqual(stopped.exception.code, "slice_run_lock_unavailable")
                                self.assertEqual(manager.ledger_path.read_bytes(), before)
                            finally:
                                if substitute == "replacement" and artifact == "directory":
                                    lock.rmdir()
                                else:
                                    lock.unlink(missing_ok=True)
                finally:
                    original.rename(lock)
                raise FileNotFoundError("workload executable missing")

            with (
                patch.object(vgpu_oss, "ensure_open_shim", return_value=Path(td) / "absent.so"),
                patch.object(subprocess, "Popen", side_effect=fail_spawn),
                self.assertRaisesRegex(FileNotFoundError, "workload executable missing"),
            ):
                manager.run_in_slice(**SLICE, command=["missing"])
            self.assertEqual(manager.committed_mb(0), 0)

    def test_explicit_stop_fails_closed_without_valid_run_lock(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            record = manager.create(**SLICE)
            record["state"] = "running"
            manager.ledger_path.write_text(json.dumps({record["slice_id"]: record}))
            before = manager.ledger_path.read_bytes()
            with self.assertRaises(Error) as stopped:
                manager.stop(record["slice_id"])
            self.assertEqual(stopped.exception.code, "slice_run_lock_unavailable")
            self.assertEqual(manager.ledger_path.read_bytes(), before)
            self.assertEqual(manager.committed_mb(0), 12288)

    def test_cancel_while_waiting_for_admission_does_not_publish_a_slice(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            manager = OpenVGPUManager(Path(td))
            ready = Path(td) / "waiting"
            # Signal only this runner, after it attempts to acquire the ledger lock.
            runner_code = """
import fcntl, signal, sys
from pathlib import Path
from unittest.mock import patch
from open_vgpu import vgpu_oss
state, ready = map(Path, sys.argv[1:])
signal.signal(signal.SIGTERM, signal.SIG_DFL)
lock = fcntl.flock
def notify(fd, op):
    ready.touch()
    lock(fd, op)
with patch.object(vgpu_oss, "ensure_open_shim", return_value=state/"absent.so"), patch.object(fcntl, "flock", notify):
    vgpu_oss.OpenVGPUManager(state).run_in_slice(
        gpu_index=0, mem_limit_mb=1024, gpu_total_mb=2048, command=[sys.executable, "-c", "pass"])
"""
            with manager._locked():
                runner = subprocess.Popen([sys.executable, "-c", runner_code, td, str(ready)],
                                          env=dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path)))
                try:
                    deadline = time.monotonic() + 10
                    while not ready.exists() and time.monotonic() < deadline:
                        time.sleep(0.02)
                    self.assertTrue(ready.exists(), "did not reach admission")
                    runner.terminate()
                    self.assertEqual(runner.wait(timeout=3), -signal.SIGTERM)
                finally:
                    if runner.poll() is None:
                        runner.kill()
                        runner.wait(timeout=5)
            self.assertFalse(manager.ledger_path.exists())

    def test_terminal_interrupt_allows_foreground_cleanup_before_release(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            state = Path(td)
            pidfile, done = state / "job.pid", state / "job.done"
            cleanup = """
import signal, sys, time
from pathlib import Path
def finish(*_):
    time.sleep(0.6)
    Path(sys.argv[2]).touch()
    sys.exit(0)
signal.signal(signal.SIGINT, finish)
Path(sys.argv[1]).touch()
time.sleep(15)
"""
            runner = subprocess.Popen(
                [sys.executable, "-c", RUNNER, td, str(pidfile), str(done), cleanup, "terminal"],
                env=dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path)),
                stderr=subprocess.DEVNULL, start_new_session=True,
            )
            try:
                deadline = time.monotonic() + 10
                while not pidfile.exists() and time.monotonic() < deadline:
                    time.sleep(0.02)
                self.assertTrue(pidfile.exists(), "workload did not start")
                os.killpg(runner.pid, signal.SIGINT)
                self.assertIn(runner.wait(timeout=8), (-signal.SIGINT, 128 + signal.SIGINT))
                self.assertTrue(done.exists(), "interrupted foreground cleanup was killed")
                self.assertEqual(OpenVGPUManager(state).committed_mb(0), 0)
            finally:
                if runner.poll() is None:
                    os.killpg(runner.pid, signal.SIGKILL)
                    runner.wait(timeout=5)

    def test_run_preserves_ignored_hangups(self) -> None:
        with tempfile.TemporaryDirectory() as td, self.running_job(Path(td), "nohup") as job:
            runner, job_pid, exit_file = job
            runner.send_signal(signal.SIGHUP)
            with self.assertRaises(subprocess.TimeoutExpired):
                runner.wait(timeout=0.3)
            os.kill(job_pid, 0)
            manager = OpenVGPUManager(Path(td))
            self.assertEqual(manager.committed_mb(0), SLICE["mem_limit_mb"])
            exit_file.touch()
            self.assertEqual(runner.wait(timeout=5), 0)
            self.assertEqual(manager.committed_mb(0), 0)

    def test_terminated_run_stops_the_job_and_releases_the_slice(self) -> None:
        for mode in ("normal", "signal-during-spawn"):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as td, self.running_job(Path(td), mode) as job:
                runner, job_pid, _ = job
                if mode == "normal":
                    runner.send_signal(signal.SIGTERM)
                self.assertEqual(runner.wait(timeout=5), 128 + signal.SIGTERM)
                with self.assertRaises(ProcessLookupError):
                    os.kill(job_pid, 0)
                self.assertEqual(OpenVGPUManager(Path(td)).committed_mb(0), 0)


class TestShimBuild(unittest.TestCase):
    def test_shim_is_rebuilt_when_its_source_is_newer(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            src, out = Path(td) / "shim", Path(td) / "out"
            src.mkdir()
            (src / "openvgpu.c").write_text("v1")
            (src / "build.sh").write_text('cp "$(dirname "$0")/openvgpu.c" "$1/libopenvgpu.so"\n')
            with patch.object(vgpu_oss, "_shim_src_dir", return_value=src):
                lib = vgpu_oss.ensure_open_shim(out)
                self.assertEqual(lib.read_text(), "v1")
                (src / "openvgpu.c").write_text("v2")
                built = lib.stat().st_mtime
                os.utime(src / "openvgpu.c", (built - 60, built - 60))
                self.assertEqual(vgpu_oss.ensure_open_shim(out).read_text(), "v1")
                os.utime(src / "openvgpu.c", (built + 60, built + 60))
                self.assertEqual(vgpu_oss.ensure_open_shim(out).read_text(), "v2")


if __name__ == "__main__":
    unittest.main()
