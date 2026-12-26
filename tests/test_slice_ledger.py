"""Slice admission must hold when several processes share one state directory."""
from __future__ import annotations

import multiprocessing
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from open_vgpu.errors import Error
from open_vgpu import vgpu_oss
from open_vgpu.vgpu_oss import OpenVGPUManager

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
