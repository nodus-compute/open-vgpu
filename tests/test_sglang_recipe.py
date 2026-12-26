"""Checks for deploy/examples/sglang-multi-model that need no GPU, Docker daemon or cluster."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from open_vgpu.cdi import CDI_SPEC_VERSION, DEFAULT_SHIM_CONTAINER_PATH, DEFAULT_SHIM_HOST_PATH
from open_vgpu.serving import PROFILES

RECIPE = Path(__file__).resolve().parents[1] / "deploy" / "examples" / "sglang-multi-model"

FAKE_DOCKER = """#!/bin/sh
case "$1" in
  inspect) echo "${FAKE_RUNNING:-true}" ;;
  *) printf '%s\\n' "$*" >> "$CALLS" ;;
esac
"""
FAKE_CURL = """#!/bin/sh
printf 'curl %s\\n' "$*" >> "$CALLS"
[ "${FAKE_RUNNING:-true}" = true ] || exit 22
echo "${FAKE_REPLY:-}"
"""


class SGLangRecipeTests(unittest.TestCase):
    def run_script(self, action: str, **env: str) -> tuple[subprocess.CompletedProcess[str], list[str]]:
        """Run run.sh with docker and curl replaced by stubs that record their arguments."""
        with tempfile.TemporaryDirectory() as tmp:
            for name, body in (("docker", FAKE_DOCKER), ("curl", FAKE_CURL)):
                stub = Path(tmp) / name
                stub.write_text(body, encoding="utf-8")
                stub.chmod(0o755)
            calls = Path(tmp) / "calls"
            calls.touch()
            proc = subprocess.run(
                ["sh", str(RECIPE / "run.sh"), action], capture_output=True, text=True, timeout=30,
                env={"PATH": f"{tmp}{os.pathsep}{os.environ['PATH']}", "CALLS": str(calls), **env},
            )
            return proc, calls.read_text(encoding="utf-8").splitlines()

    def test_cdi_slices_cap_each_container(self) -> None:
        spec = json.loads((RECIPE / "open-vgpu-slices.cdi.json").read_text(encoding="utf-8"))
        self.assertEqual(spec["cdiVersion"], CDI_SPEC_VERSION)
        self.assertEqual([d["name"] for d in spec["devices"]], ["llm", "embeddings"])
        shared = set()
        for device in spec["devices"]:
            edits = device["containerEdits"]
            env = dict(item.split("=", 1) for item in edits["env"])
            self.assertEqual(env["LD_PRELOAD"], DEFAULT_SHIM_CONTAINER_PATH)
            self.assertGreater(int(env["VGPU_MEM_LIMIT_MB"]), 0)
            shared.add(env["VGPU_SHARED"])  # without it the cap is per process, not per container
            self.assertEqual(edits["mounts"][0]["hostPath"], DEFAULT_SHIM_HOST_PATH)
            self.assertIn("ro", edits["mounts"][0]["options"])
        self.assertEqual(len(shared), 2)

    def test_up_starts_both_servers_on_one_gpu_in_their_own_slices(self) -> None:
        proc, calls = self.run_script("up", GPU="1")
        self.assertEqual(proc.returncode, 0, proc.stderr)
        llm, embed = [c for c in calls if c.startswith("run ")]
        for call in (llm, embed):
            self.assertIn("--device nvidia.com/gpu=1 ", call)
            self.assertIn(PROFILES["sglang"].image, call)
            self.assertIn("--publish 127.0.0.1:", call)
        self.assertIn("open-vgpu.ai/slice=llm ", llm)
        self.assertNotIn("--is-embedding", llm)
        self.assertIn("open-vgpu.ai/slice=embeddings ", embed)
        self.assertIn("--is-embedding", embed)

    def test_up_fails_when_a_server_exits(self) -> None:
        proc, _ = self.run_script("up", FAKE_RUNNING="false")
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("did not become ready", proc.stderr)

    def test_verify_needs_an_answer_from_both_models(self) -> None:
        proc, calls = self.run_script("verify", FAKE_REPLY='{"content": "ok", "embedding": [0.1]}')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(sum(c.startswith("exec ") for c in calls), 2)
        self.assertTrue(any("/v1/chat/completions" in c for c in calls))
        self.assertTrue(any("/v1/embeddings" in c for c in calls))

        proc, _ = self.run_script("verify", FAKE_REPLY='{"content": "ok"}')
        self.assertNotEqual(proc.returncode, 0)

    def test_kubernetes_manifest_matches_the_docker_recipe(self) -> None:
        manifest = (RECIPE / "kubernetes.yaml").read_text(encoding="utf-8")
        script = (RECIPE / "run.sh").read_text(encoding="utf-8")
        self.assertEqual(manifest.count(PROFILES["sglang"].image), 2)
        for line in script.splitlines():
            if line.startswith(("LLM_MODEL=", "LLM_REVISION=", "EMBED_MODEL=", "EMBED_REVISION=")):
                self.assertIn("=" + line.split('"')[1], manifest)
        self.assertEqual(manifest.count("open-vgpu.ai/gpu:"), 2)
        self.assertEqual(manifest.count("runAsNonRoot: true"), 2)
        self.assertEqual(manifest.count('drop: ["ALL"]'), 2)


if __name__ == "__main__":
    unittest.main()
