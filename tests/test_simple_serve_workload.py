"""run_local_serve must emit a workload the Docker backend accepts."""
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from open_vgpu.backend import NvidiaDockerBackend
from open_vgpu.simple import run_local_serve


class _Service:
    def __init__(self):
        self.workload = None

    def reserve(self, **kwargs):
        return {"id": "lease-1", "generation": 1, "mode": kwargs["mode"]}

    def start(self, lease_id, *, generation, request_key, workload):
        self.workload = workload
        return {"id": lease_id, "state": "active"}


class RunLocalServeWorkloadTests(unittest.TestCase):
    def test_ports_use_host_container_keys_and_validate(self):
        service = _Service()
        with tempfile.TemporaryDirectory() as td:
            (Path(td) / "config.json").write_text("{}\n")
            with mock.patch("open_vgpu.simple.resolve_gpu_resource", return_value={"id": "GPU-1", "kind": "gpu"}):
                run_local_serve(service, gpu_selector="0", engine="vllm", model_directory=td, host_port=18123)
            self.assertEqual(service.workload["ports"], [{"host": 18123, "container": 8000}])
            NvidiaDockerBackend().validate_workload(service.workload, {"mode": "exclusive_gpu"})


if __name__ == "__main__":
    unittest.main()
