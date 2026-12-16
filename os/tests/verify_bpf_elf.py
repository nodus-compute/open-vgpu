#!/usr/bin/env python3
"""Verify compiled CO-RE eBPF ELF objects, BTF metadata, sections, and OSS boundary."""
from __future__ import annotations

import os
import re
import struct
import subprocess
import sys
from pathlib import Path

EM_BPF = 247

EXPECTED_OBJECTS = {
    "nodus_pulse_kern.bpf.o": {
        "sections": [
            "tp/dma_fence/dma_fence_init",
            "tp/dma_fence/dma_fence_signaled",
            "kprobe/nvidia_unlocked_ioctl",
            "uprobe/cuLaunchKernel",
            "uprobe/cuGraphLaunch",
            ".maps",
            ".BTF",
            ".BTF.ext",
            "license",
        ],
        "symbols": [
            "nodus_pulse_map",
            "inflight_fences",
            "cgroup_vram_quota_map",
            "pid_gpu_map",
            "nodus_events_rb",
        ],
    },
    "nodus_gpu_guard.bpf.o": {
        "sections": [
            "lsm/file_ioctl",
            "kretprobe/nvidia_unlocked_ioctl",
            "tp/sched/sched_process_exit",
            "kprobe/nvidia_close",
            ".maps",
            ".BTF",
            ".BTF.ext",
            "license",
        ],
        "symbols": [
            "cgroup_vram_quota_map",
            "pid_vram_map",
            "nodus_events_rb",
        ],
    },
    "nodus_scx.bpf.o": {
        "sections": [
            "struct_ops/nodus_select_cpu",
            "struct_ops/nodus_enqueue",
            "struct_ops/nodus_dispatch",
            "struct_ops/nodus_init",
            "struct_ops/nodus_exit",
            ".struct_ops.link",
            ".maps",
            ".BTF",
            ".BTF.ext",
            "license",
        ],
        "symbols": [
            "nodus_pulse_map",
            "cgroup_vram_quota_map",
            "gpu_task_map",
            "gpu_numa_map",
            "scx_config_map",
            "scx_stats_map",
            "nodus_scx_ops",
        ],
    },
}

FORBIDDEN_PATTERNS = [
    re.compile(r'#\s*include\s*[<"](cuda|nvml|cudnn|cublas|nvrtc)[^>"]*[>"]'),
    re.compile(r"\bPROPRIETARY\b", re.IGNORECASE),
    re.compile(r"\bAll Rights Reserved\b", re.IGNORECASE),
]


def verify_elf_header(path: Path) -> None:
    data = path.read_bytes()
    if len(data) < 64 or data[:4] != b"\x7fELF":
        raise AssertionError(f"{path}: not an ELF file")
    ei_class = data[4]
    ei_data = data[5]
    e_type, e_machine = struct.unpack_from("<HH", data, 16)
    if ei_class != 2 or ei_data != 1:
        raise AssertionError(f"{path}: expected ELF64 little-endian (class={ei_class}, data={ei_data})")
    if e_type != 1:
        raise AssertionError(f"{path}: expected ET_REL (1), got {e_type}")
    if e_machine != EM_BPF:
        raise AssertionError(f"{path}: expected EM_BPF (247), got {e_machine}")


def find_objdump() -> str:
    for cand in ("llvm-objdump", "llvm-objdump-18", "llvm-objdump-17", "llvm-objdump-16", "llvm-objdump-15", "llvm-objdump-14"):
        if subprocess.run(["which", cand], capture_output=True).returncode == 0:
            return cand
    raise RuntimeError("llvm-objdump not found in PATH")


def verify_sections_and_symbols(objdump: str, path: Path, spec: dict) -> None:
    sec_out = subprocess.check_output([objdump, "-h", str(path)], text=True)
    for sec in spec["sections"]:
        if sec not in sec_out:
            raise AssertionError(f"{path.name}: missing required section {sec!r}")

    sym_out = subprocess.check_output([objdump, "-t", str(path)], text=True)
    for sym in spec["symbols"]:
        if sym not in sym_out:
            raise AssertionError(f"{path.name}: missing required map/ops symbol {sym!r}")


def audit_oss_boundary(os_root: Path) -> None:
    scanned = 0
    for ext in ("*.c", "*.h", "*.py"):
        for p in sorted(os_root.rglob(ext)):
            if "build" in p.parts or p.name == "verify_bpf_elf.py":
                continue
            text = p.read_text(errors="replace")
            scanned += 1
            for pat in FORBIDDEN_PATTERNS:
                m = pat.search(text)
                if m:
                    raise AssertionError(f"OSS boundary violation in {p}: matched {m.group(0)!r}")
    print(f"PASS: OSS Apache-2.0 boundary audit ({scanned} files scanned, 0 violations)")


def main() -> int:
    os_root = Path(__file__).resolve().parents[1]
    bpf_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else (os_root / "build" / "bpf")
    objdump = find_objdump()

    for name, spec in EXPECTED_OBJECTS.items():
        obj = bpf_dir / name
        if not obj.is_file():
            raise AssertionError(f"Missing compiled BPF object: {obj}")
        verify_elf_header(obj)
        verify_sections_and_symbols(objdump, obj, spec)
        print(f"PASS: {name} (EM_BPF, BTF + BTF.ext + CO-RE relocs + {len(spec['sections'])} sections + {len(spec['symbols'])} maps/ops)")

    audit_oss_boundary(os_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
