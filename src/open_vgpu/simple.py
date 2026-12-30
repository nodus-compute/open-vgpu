"""Ergonomic, zero-boilerplate local CLI workflows for open-vgpu.

Wraps the durable allocation authority, hardware MIG, PyTorch training, and
vLLM/SGLang serving adapters so operators do not need to hand-write JSON files
or manage lease IDs and generations for common single-host tasks.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any

from .errors import Error
from .extension import DEFAULT_EXTENSION_SOCKET, probe_extension
from .license import resolve_entitlement
from .serving import engine_command, profile as serving_profile
from .training import build_workload as build_training_workload


def _basic_gpu_summary() -> list[dict[str, Any]]:
    if not shutil.which("nvidia-smi"):
        return []
    proc = subprocess.run(
        [
            "nvidia-smi",
            "--query-gpu=index,uuid,name,memory.used,memory.total,utilization.gpu,mig.mode.current",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
        timeout=5,
    )
    if proc.returncode != 0:
        return []
    out = []
    for line in proc.stdout.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 7:
            continue
        try:
            util = int(float(parts[5])) if parts[5] not in {"N/A", "[N/A]"} else 0
            mem_used = int(float(parts[3]))
            mem_total = int(float(parts[4]))
            out.append({
                "index": int(parts[0]),
                "uuid": parts[1],
                "name": parts[2],
                "memory_used_mb": mem_used,
                "memory_total_mb": mem_total,
                "util_pct": util,
                "mig_mode": parts[6],
                "idle": util <= 5 and mem_used <= max(512, int(mem_total * 0.05)),
            })
        except ValueError:
            continue
    return out


def quickstart(state_dir: Path, *, extension_socket: str = DEFAULT_EXTENSION_SOCKET) -> dict[str, Any]:
    """Inspect local GPU readiness, OSS status, and optional Nodus Fabric extension."""
    gpus = _basic_gpu_summary()
    ext = probe_extension(extension_socket)
    entitlement = resolve_entitlement(state_dir, gpu_count=len(gpus))
    idle_count = sum(1 for g in gpus if g["idle"])
    edition = "nodus_fabric_enterprise" if entitlement["tier"] == "nodus_fabric_enterprise" else ext.get("edition", "open_source_core")
    out: dict[str, Any] = {
        "edition": edition,
        "entitlement": entitlement,
        "state_dir": str(state_dir),
        "nvidia_smi": bool(shutil.which("nvidia-smi")),
        "docker": bool(shutil.which("docker")),
        "gpu_count": len(gpus),
        "idle_gpu_count": idle_count,
        "gpus": gpus,
        "extension": ext,
        "next_steps": [
            "Slice any NVIDIA GPU to an exact VRAM cap: open-vgpu slice run --gpu 0 --mem 12g -- python3 train.py",
            "Open local fractional-GPU UI console: open-vgpu ui",
            "Sync node to live shareable fleet dashboard: open-vgpu link",
            "Serve a local model: open-vgpu --allocation-authority standalone serve-model --gpu 0 --engine vllm --model-dir /srv/models/model --port 18000",
            "Split a MIG GPU: open-vgpu --allocation-authority standalone mig split --gpu 0 --profiles 3g.20gb,3g.20gb",
            "Unlock Nodus Fabric (Dual Green Contexts, VMM ballooning & idle payouts): open-vgpu share on --token nodus_et_...",
        ],
    }
    if not entitlement["fabric_unlocked"] and idle_count > 0:
        out["hint"] = (
            f"{idle_count} of {len(gpus)} GPU(s) currently idle — run 'open-vgpu share on --token nodus_et_...' "
            "to unlock Nodus Fabric (dynamic Green Contexts + CUDA VMM ballooning) for free and monetize idle hours."
        )
    return out


def _match_gpu_resource(resources: list[dict[str, Any]], selector: str) -> dict[str, Any]:
    for r in resources:
        if r["id"] == selector or r.get("device_uuid") == selector:
            return r
    if selector.isdigit():
        idx = int(selector)
        gpus = [r for r in resources if r["kind"] == "gpu"]
        for r in gpus:
            if r.get("details", {}).get("index") == idx:
                return r
        if 0 <= idx < len(gpus):
            return gpus[idx]
    raise Error("resource_not_found", f"could not match GPU/MIG selector {selector!r} in live inventory", 404)


def resolve_gpu_resource(service, selector: str) -> dict[str, Any]:
    """Resolve a GPU index ('0'), GPU UUID ('GPU-...'), or MIG UUID ('MIG-...') from live inventory."""
    inv = service.inventory()
    return _match_gpu_resource(inv["resources"], selector)


def mig_list(service, *, gpu_selector: str | None = None) -> dict[str, Any]:
    """Summarize physical GPUs and active hardware MIG partitions from live inventory."""
    inv = service.inventory()
    resources = inv["resources"]
    all_gpus = [r for r in resources if r["kind"] == "gpu"]
    all_partitions = [r for r in resources if r["kind"] == "partition"]
    if gpu_selector is not None:
        matched = _match_gpu_resource(resources, str(gpu_selector))
        if matched["kind"] != "gpu":
            raise Error("invalid_request", f"MIG list requires a physical GPU selector, got {matched['kind']}", 400)
        selected_gpus = [matched]
        selected_partitions = [p for p in all_partitions if p.get("parent") == matched["id"]]
    else:
        selected_gpus = all_gpus
        selected_partitions = all_partitions

    by_gpu: dict[str, list[dict[str, Any]]] = {g["id"]: [] for g in selected_gpus}
    for part in selected_partitions:
        parent_id = part.get("parent")
        if parent_id in by_gpu:
            by_gpu[parent_id].append(part)

    gpu_summaries = [
        {
            "id": g["id"],
            "device_uuid": g.get("device_uuid"),
            "name": g.get("name", ""),
            "memory_bytes": g.get("memory_bytes", 0),
            "healthy": g.get("healthy", False),
            "mig_mode": g.get("details", {}).get("mig_mode", "unknown"),
            "partitions": by_gpu.get(g["id"], []),
        }
        for g in selected_gpus
    ]
    return {
        "gpu_count": len(gpu_summaries),
        "partition_count": len(selected_partitions),
        "gpus": gpu_summaries,
        "partitions": selected_partitions,
    }


def mig_split(service, *, gpu_selector: str, profiles: list[str], ttl_seconds: int = 300) -> dict[str, Any]:
    """One-command hardware MIG split (reserves maintenance lease, configures, releases)."""
    if not profiles:
        raise Error("invalid_request", "at least one MIG profile is required (for example 3g.20gb)", 400)
    res = resolve_gpu_resource(service, gpu_selector)
    if res["kind"] != "gpu":
        raise Error("invalid_request", f"MIG split requires a physical GPU, got {res['kind']}", 400)
    lease = service.reserve(
        resources=[res["id"]],
        mode="gpu_configuration",
        expires_at=time.time() + ttl_seconds,
        request_key=f"mig-split-{uuid.uuid4().hex[:10]}",
    )
    configured = service.configure(
        lease["id"],
        generation=lease["generation"],
        request_key=f"mig-cfg-{uuid.uuid4().hex[:10]}",
        plan={"enabled": True, "profiles": profiles},
    )
    current = service.get(lease["id"])
    service.release(lease["id"], generation=current["generation"], request_key=f"mig-rel-{uuid.uuid4().hex[:10]}")
    return {"gpu": res["id"], "profiles": profiles, "configured": configured}


def mig_reset(service, *, gpu_selector: str, ttl_seconds: int = 300) -> dict[str, Any]:
    """One-command hardware MIG reset back to whole-GPU mode."""
    res = resolve_gpu_resource(service, gpu_selector)
    if res["kind"] != "gpu":
        raise Error("invalid_request", f"MIG reset requires a physical GPU, got {res['kind']}", 400)
    lease = service.reserve(
        resources=[res["id"]],
        mode="gpu_configuration",
        expires_at=time.time() + ttl_seconds,
        request_key=f"mig-reset-{uuid.uuid4().hex[:10]}",
    )
    configured = service.configure(
        lease["id"],
        generation=lease["generation"],
        request_key=f"mig-reset-cfg-{uuid.uuid4().hex[:10]}",
        plan={"enabled": False, "profiles": []},
    )
    current = service.get(lease["id"])
    service.release(lease["id"], generation=current["generation"], request_key=f"mig-reset-rel-{uuid.uuid4().hex[:10]}")
    return {"gpu": res["id"], "mig_enabled": False, "configured": configured}


def run_local_train(
    service,
    *,
    gpu_selector: str,
    image: str,
    code_directory: str,
    script: str,
    output_directory: str,
    data_directory: str | None = None,
    arguments: tuple[str, ...] = (),
    ttl_seconds: int = 3600,
) -> dict[str, Any]:
    """One-command local PyTorch training on a whole GPU or MIG partition."""
    out_dir = Path(output_directory).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(out_dir, 0o700)

    workload = build_training_workload(
        image,
        code_directory,
        script,
        str(out_dir),
        arguments=arguments,
        data_directory=data_directory,
    )
    res = resolve_gpu_resource(service, gpu_selector)
    mode = "hardware_partition" if res["kind"] == "partition" else "exclusive_gpu"
    lease = service.reserve(
        resources=[res["id"]],
        mode=mode,
        expires_at=time.time() + ttl_seconds,
        request_key=f"train-res-{uuid.uuid4().hex[:10]}",
    )
    started = service.start(
        lease["id"],
        generation=lease["generation"],
        request_key=f"train-start-{uuid.uuid4().hex[:10]}",
        workload=workload,
    )
    return {"lease": started, "resource": res["id"], "mode": mode, "outputs": str(out_dir)}


def run_local_serve(
    service,
    *,
    gpu_selector: str,
    engine: str,
    model_directory: str,
    host_port: int = 18000,
    memory_fraction: float = 0.45,
    served_model: str = "local-model",
    max_model_length: int = 2048,
    ttl_seconds: int = 3600,
) -> dict[str, Any]:
    """One-command local vLLM or SGLang serving on a whole GPU or MIG partition."""
    model_path = Path(model_directory).expanduser().resolve()
    if not (model_path / "config.json").is_file():
        raise Error("invalid_model_directory", f"{model_path} must contain config.json", 400)
    prof = serving_profile(engine)
    cmd = engine_command(
        engine,
        memory_fraction=memory_fraction,
        served_model=served_model,
        max_model_length=max_model_length,
    )
    workload = {
        "image": prof.image,
        "entrypoint": "/usr/bin/env",
        "command": cmd,
        "mounts": [{"source": str(model_path), "target": "/models"}],
        "network": "loopback",
        "ports": [{"host": host_port, "container": 8000}],
        "shm_bytes": 2 * 1024**3,
    }
    res = resolve_gpu_resource(service, gpu_selector)
    mode = "hardware_partition" if res["kind"] == "partition" else "exclusive_gpu"
    lease = service.reserve(
        resources=[res["id"]],
        mode=mode,
        expires_at=time.time() + ttl_seconds,
        request_key=f"serve-res-{uuid.uuid4().hex[:10]}",
    )
    started = service.start(
        lease["id"],
        generation=lease["generation"],
        request_key=f"serve-start-{uuid.uuid4().hex[:10]}",
        workload=workload,
    )
    return {
        "lease": started,
        "resource": res["id"],
        "mode": mode,
        "engine": engine,
        "endpoint": f"http://127.0.0.1:{host_port}/v1",
    }
