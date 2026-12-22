#!/usr/bin/env python3
"""Mechanical Open-Core (Model A) Boundary Guard for `nodus-compute/open-vgpu`.

Runs in CI on every push and PR to guarantee:
  1. `open-vgpu` remains strictly Apache-2.0 and zero-external-dependency (Python `dependencies = []`, Rust `[dependencies]` empty).
  2. Required governance & agent-discovery documents (`LICENSE`, `LICENSING.md`, `CLA.md`, `GOVERNANCE.md`, `MAINTAINERS.md`, `llms.txt`, `AGENTS.md`) remain intact.
  3. Zero private signing keys or closed-source `Nodus Fabric` runtime files (`vmm_balloon.c`, `vmm_torch_alloc.c`, `nvgpu_scrub.c`, `enclave.py`) ever leak into the public repository.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

REQUIRED_FILES = (
    "LICENSE",
    "LICENSING.md",
    "CLA.md",
    "GOVERNANCE.md",
    "MAINTAINERS.md",
    "CONTRIBUTING.md",
    "llms.txt",
    "AGENTS.md",
    ".github/cla-signatures.json",
)

FORBIDDEN_PROPRIETARY_FILENAMES = frozenset({
    "vmm_balloon.c",
    "vmm_torch_alloc.c",
    "nvgpu_scrub.c",
    "hipvgpu.c",
    "enclave.py",
    "mint_enterprise_license.py",
})

SECRET_PATTERNS = (
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"nodus_lic_priv_[A-Za-z0-9_-]{20,}"),
    re.compile(r"rpa_[A-Za-z0-9]{24,}"),
)


def check_boundary(root: Path = ROOT) -> list[str]:
    errors: list[str] = []

    for rel in REQUIRED_FILES:
        p = root / rel
        if not p.is_file() or p.stat().st_size < 32:
            errors.append(f"missing or empty required governance file: {rel}")

    pyproject = (root / "pyproject.toml").read_text(encoding="utf-8")
    if 'license = {text = "Apache-2.0"}' not in pyproject:
        errors.append("pyproject.toml must declare Apache-2.0 license")
    if "dependencies = []" not in pyproject:
        errors.append("pyproject.toml must maintain zero external Python dependencies (dependencies = [])")

    cargo = (root / "rust" / "Cargo.toml").read_text(encoding="utf-8")
    if "[dependencies]" in cargo:
        after = cargo.split("[dependencies]", 1)[1].split("[", 1)[0].strip()
        non_comment = [ln for ln in after.splitlines() if ln.strip() and not ln.strip().startswith("#")]
        if non_comment:
            errors.append(f"rust/Cargo.toml must maintain zero external crates, found: {non_comment}")

    for path in root.rglob("*"):
        if not path.is_file():
            continue
        rel_parts = path.relative_to(root).parts
        if rel_parts[0] in {".git", "outreach"} or "__pycache__" in rel_parts:
            continue
        if path.name in FORBIDDEN_PROPRIETARY_FILENAMES:
            errors.append(f"closed-source Nodus Fabric file leaked into public repo: {path.relative_to(root)}")
        if path.suffix in {".py", ".c", ".h", ".go", ".rs", ".md", ".yml", ".yaml", ".json", ".toml", ".sh"}:
            if path.name == "check_opencore_boundary.py":
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for pat in SECRET_PATTERNS:
                if pat.search(text):
                    errors.append(f"secret/private-key pattern matched in {path.relative_to(root)}")

    return errors


def main() -> int:
    errs = check_boundary(ROOT)
    if errs:
        for e in errs:
            print(f"BOUNDARY_ERROR: {e}", file=sys.stderr)
        return 1
    print("OPEN_CORE_BOUNDARY_OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
