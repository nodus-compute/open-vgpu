"""Container Device Interface (CDI v0.6.0) & Docker wrapper for open-vgpu.

Generates standard CDI JSON (/etc/cdi/open-vgpu.json) so Docker, Podman, containerd,
and Kubernetes can attach crash-free, virtualized fractional GPUs in one flag:

    docker run --device=open-vgpu.ai/gpu=gpu0-12g pytorch/pytorch ...

Covers all primary OSS adoption wedges:
  1. Multi-user dev / Jupyter notebooks sharing 1-8 GPUs without OOM cascades
  2. Multi-model AI app packing (LLM + Embeddings + Reranker + Whisper on 1 GPU)
  3. Fast parallel GPU CI/CD test runners
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .crypto import atomic_write_mode

CDI_SPEC_VERSION = "0.6.0"
CDI_KIND = "open-vgpu.ai/gpu"
DEFAULT_SHIM_HOST_PATH = "/opt/open-vgpu/lib/libopenvgpu.so"
DEFAULT_SHIM_CONTAINER_PATH = "/opt/open-vgpu/lib/libopenvgpu.so"

_SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


@dataclass(frozen=True)
class CDISliceSpec:
    name: str
    gpu_index: int
    mem_limit_mb: int
    lib_host_path: str = DEFAULT_SHIM_HOST_PATH
    compute_pct: int | None = None

    def validate(self) -> None:
        if not _SAFE_NAME.match(self.name):
            raise ValueError(f"invalid CDI slice name: {self.name!r}")
        if self.gpu_index < 0 or self.gpu_index > 15:
            raise ValueError(f"invalid GPU index: {self.gpu_index}")
        if self.mem_limit_mb < 128:
            raise ValueError(f"mem_limit_mb must be >= 128 MiB, got {self.mem_limit_mb}")
        if self.compute_pct is not None and not (1 <= self.compute_pct <= 100):
            raise ValueError(f"compute_pct must be in [1, 100], got {self.compute_pct}")


def build_cdi_spec(slices: list[CDISliceSpec]) -> dict[str, Any]:
    """Build a valid CDI v0.6.0 specification exposing virtualized GPU slices."""
    if not slices:
        raise ValueError("at least one CDISliceSpec is required")
    devices: list[dict[str, Any]] = []
    seen: set[str] = set()
    for s in slices:
        s.validate()
        if s.name in seen:
            raise ValueError(f"duplicate CDI slice name: {s.name!r}")
        seen.add(s.name)
        env = [
            f"LD_PRELOAD={DEFAULT_SHIM_CONTAINER_PATH}",
            f"VGPU_MEM_LIMIT_MB={s.mem_limit_mb}",
            f"VGPU_NAME={s.name}",
            f"CUDA_VISIBLE_DEVICES={s.gpu_index}",
            f"NVIDIA_VISIBLE_DEVICES={s.gpu_index}",
        ]
        if s.compute_pct is not None and s.compute_pct < 100:
            env.append(f"VGPU_COMPUTE_PCT={s.compute_pct}")
            env.append("VGPU_COMPUTE_ENFORCE=1")
        devices.append(
            {
                "name": s.name,
                "containerEdits": {
                    "env": env,
                    "deviceNodes": [
                        {"path": f"/dev/nvidia{s.gpu_index}", "type": "c", "permissions": "rw"},
                        {"path": "/dev/nvidiactl", "type": "c", "permissions": "rw"},
                        {"path": "/dev/nvidia-uvm", "type": "c", "permissions": "rw"},
                        {"path": "/dev/nvidia-uvm-tools", "type": "c", "permissions": "rw"},
                    ],
                    "mounts": [
                        {
                            "hostPath": s.lib_host_path,
                            "containerPath": DEFAULT_SHIM_CONTAINER_PATH,
                            "options": ["ro", "nosuid", "nodev", "bind"],
                        }
                    ],
                },
            }
        )
    return {
        "cdiVersion": CDI_SPEC_VERSION,
        "kind": CDI_KIND,
        "devices": devices,
    }


def generate_equal_slices(
    *,
    gpu_index: int,
    total_vram_mb: int,
    count: int,
    reserve_mb: int = 512,
    lib_host_path: str = DEFAULT_SHIM_HOST_PATH,
) -> list[CDISliceSpec]:
    """Partition one physical GPU into `count` equal non-overlapping CDI slices."""
    if count < 1 or count > 16:
        raise ValueError("count must be in [1, 16]")
    usable = total_vram_mb - reserve_mb
    per_slice = usable // count
    if per_slice < 256:
        raise ValueError(f"slice size too small ({per_slice} MiB) for {count} slices on {total_vram_mb} MiB GPU")
    return [
        CDISliceSpec(
            name=f"gpu{gpu_index}-slice{i}-{per_slice}m",
            gpu_index=gpu_index,
            mem_limit_mb=per_slice,
            lib_host_path=lib_host_path,
        )
        for i in range(count)
    ]


def write_cdi_spec(slices: list[CDISliceSpec], dest: Path | str = "/etc/cdi/open-vgpu.json") -> Path:
    spec = build_cdi_spec(slices)
    p = Path(dest)
    atomic_write_mode(
        p,
        (json.dumps(spec, indent=2) + "\n").encode("utf-8"),
        mode=0o644,
        secure_parent=False,
        parent_mode=0o755,
        error_code="insecure_cdi_path",
    )
    return p


def build_docker_run_command(
    *,
    image: str,
    command: list[str],
    gpu_index: int = 0,
    mem_limit_mb: int = 8192,
    slice_name: str = "dev-slice",
    lib_host_path: str = DEFAULT_SHIM_HOST_PATH,
    extra_docker_args: list[str] | None = None,
    use_cdi: bool = False,
) -> list[str]:
    """Construct a hardened `docker run` command with virtualized GPU slicing and zero RDMA/priv-esc."""
    CDISliceSpec(name=slice_name, gpu_index=gpu_index, mem_limit_mb=mem_limit_mb, lib_host_path=lib_host_path).validate()
    cmd = [
        "docker",
        "run",
        "--rm",
        "--security-opt=no-new-privileges:true",
        "--cap-drop=ALL",
        "--pids-limit=512",
    ]
    if use_cdi:
        cmd.extend(["--device", f"{CDI_KIND}={slice_name}"])
    else:
        cmd.extend(
            [
                "--gpus",
                f"device={gpu_index}",
                "-v",
                f"{lib_host_path}:{DEFAULT_SHIM_CONTAINER_PATH}:ro",
                "-e",
                f"LD_PRELOAD={DEFAULT_SHIM_CONTAINER_PATH}",
                "-e",
                f"VGPU_MEM_LIMIT_MB={mem_limit_mb}",
                "-e",
                f"VGPU_NAME={slice_name}",
            ]
        )
    if extra_docker_args:
        cmd.extend(extra_docker_args)
    cmd.append(image)
    cmd.extend(command)
    return cmd
