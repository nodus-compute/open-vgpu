from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from open_vgpu.cdi import (
    CDI_KIND,
    CDI_SPEC_VERSION,
    CDISliceSpec,
    build_cdi_spec,
    build_docker_run_command,
    generate_equal_slices,
    write_cdi_spec,
)


class TestCDIAndDockerWrapper(unittest.TestCase):
    def test_generate_equal_slices_and_write_cdi_v060(self) -> None:
        slices = generate_equal_slices(gpu_index=0, total_vram_mb=81920, count=4, reserve_mb=1024)
        self.assertEqual(len(slices), 4)
        self.assertEqual(slices[0].mem_limit_mb, 20224)

        with tempfile.TemporaryDirectory() as td:
            out = write_cdi_spec(slices, Path(td) / "open-vgpu.json")
            data = json.loads(out.read_text(encoding="utf-8"))
            self.assertEqual(data["cdiVersion"], CDI_SPEC_VERSION)
            self.assertEqual(data["kind"], CDI_KIND)
            self.assertEqual(len(data["devices"]), 4)
            edits = data["devices"][0]["containerEdits"]
            self.assertIn("LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so", edits["env"])
            self.assertIn("VGPU_MEM_LIMIT_MB=20224", edits["env"])
            # Ensure NO RDMA/InfiniBand devices are exposed in CDI
            dev_paths = [d["path"] for d in edits["deviceNodes"]]
            self.assertTrue(all("infiniband" not in p and "rdma" not in p for p in dev_paths))

    def test_build_docker_run_command_hardened_modes(self) -> None:
        cmd = build_docker_run_command(
            image="vllm/vllm-openai:latest",
            command=["--model", "Qwen/Qwen2.5-1.5B-Instruct"],
            gpu_index=0,
            mem_limit_mb=16384,
            slice_name="vllm-chat",
        )
        self.assertIn("--security-opt=no-new-privileges:true", cmd)
        self.assertIn("--cap-drop=ALL", cmd)
        self.assertIn("VGPU_MEM_LIMIT_MB=16384", cmd)

        cmd_cdi = build_docker_run_command(
            image="jupyter/pytorch-notebook:latest",
            command=["start-notebook.sh"],
            slice_name="gpu0-slice0-20224m",
            use_cdi=True,
        )
        self.assertIn(f"{CDI_KIND}=gpu0-slice0-20224m", cmd_cdi)

    def test_duplicate_or_invalid_slice_rejected(self) -> None:
        with self.assertRaises(ValueError):
            build_cdi_spec([CDISliceSpec(name="../bad", gpu_index=0, mem_limit_mb=4096)])
        with self.assertRaises(ValueError):
            build_cdi_spec(
                [
                    CDISliceSpec(name="dup", gpu_index=0, mem_limit_mb=4096),
                    CDISliceSpec(name="dup", gpu_index=0, mem_limit_mb=4096),
                ]
            )


if __name__ == "__main__":
    unittest.main()
