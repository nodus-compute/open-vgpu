#!/usr/bin/env python3
"""Exact Python AST import-graph test impact analyzer for fast, focused CI.

Parses AST imports across src/ and tests/, builds the reverse transitive dependency
graph, and maps git-changed files to the exact subset of unittest modules affected.
Zero external dependencies; fails safe to the full test suite on core/config edits.
"""
from __future__ import annotations

import argparse
import ast
import json
import subprocess
import sys
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FULL_SUITE_TRIGGERS = (
    "pyproject.toml",
    "build_backend.py",
    ".github/",
    "tools/",
    "scripts/",
    "shim/",
    "charts/",
    "deploy/",
    "web/",
    "docs/",
    "integrations/",
    "rust/",
    "README.md",
    "AGENTS.md",
    "llms.txt",
    "CLA.md",
    "CONTRIBUTING.md",
    "GOVERNANCE.md",
    "LICENSING.md",
    "MAINTAINERS.md",
)


def _module_name(path: Path, base: Path) -> str:
    rel = path.relative_to(base).with_suffix("")
    parts = list(rel.parts)
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def _extract_imports(path: Path, pkg_prefix: str, cur_mod: str) -> set[str]:
    try:
        tree = ast.parse(path.read_text(), filename=str(path))
    except SyntaxError:
        return set()
    imports: set[str] = set()
    cur_pkg = cur_mod.rsplit(".", 1)[0] if "." in cur_mod else ""
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.startswith(pkg_prefix):
                    imports.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level > 0:
                base_parts = cur_pkg.split(".") if cur_pkg else []
                up = node.level - 1
                prefix_parts = base_parts[: max(0, len(base_parts) - up)]
                full = ".".join([*prefix_parts, mod]) if mod else ".".join(prefix_parts)
                if full.startswith(pkg_prefix):
                    imports.add(full)
                for alias in node.names:
                    cand = f"{full}.{alias.name}" if full else alias.name
                    if cand.startswith(pkg_prefix):
                        imports.add(cand)
            elif mod.startswith(pkg_prefix):
                imports.add(mod)
                for alias in node.names:
                    imports.add(f"{mod}.{alias.name}")
    return imports


def build_reverse_graph(src_dir: Path, tests_dir: Path, pkg_name: str) -> tuple[dict[str, set[str]], dict[str, Path], dict[str, Path]]:
    src_mods: dict[str, Path] = {}
    for p in sorted(src_dir.rglob("*.py")):
        src_mods[_module_name(p, src_dir)] = p

    test_mods: dict[str, Path] = {}
    for p in sorted(tests_dir.glob("test_*.py")):
        test_mods[f"tests.{p.stem}"] = p

    rev: dict[str, set[str]] = defaultdict(set)
    for mod, path in {**src_mods, **test_mods}.items():
        for imp in _extract_imports(path, pkg_name, mod):
            # Walk up dotted name to match actual module file
            cur = imp
            while cur:
                if cur in src_mods:
                    rev[cur].add(mod)
                    break
                if "." not in cur:
                    break
                cur = cur.rsplit(".", 1)[0]
    return rev, src_mods, test_mods


def changed_files(base: str) -> list[str]:
    p = subprocess.run(["git", "diff", "--name-only", f"{base}...HEAD"], cwd=str(ROOT), capture_output=True, text=True)
    if p.returncode != 0:
        p = subprocess.run(["git", "diff", "--name-only", "HEAD~1", "HEAD"], cwd=str(ROOT), capture_output=True, text=True)
    return [line.strip() for line in p.stdout.splitlines() if line.strip()]


def select_tests(files: list[str], *, pkg_name: str = "open_vgpu") -> dict:
    rev, src_mods, test_mods = build_reverse_graph(ROOT / "src", ROOT / "tests", pkg_name)
    all_tests = sorted(test_mods.keys())
    if not files:
        return {"mode": "none", "changed": [], "tests": [], "total_tests": len(all_tests)}

    for f in files:
        if any(f == t or f.startswith(t) for t in FULL_SUITE_TRIGGERS):
            return {"mode": "full", "reason": f"core/config file changed: {f}", "changed": files, "tests": all_tests, "total_tests": len(all_tests)}

    # Docs-only / markdown-only changes skip Python test execution
    code_files = [f for f in files if f.endswith(".py")]
    if not code_files:
        return {"mode": "skip", "reason": "no Python files changed", "changed": files, "tests": [], "total_tests": len(all_tests)}

    seeds: set[str] = set()
    for f in code_files:
        p = ROOT / f
        if f.startswith("tests/test_") and p.suffix == ".py":
            seeds.add(f"tests.{p.stem}")
        elif f.startswith("tests/"):
            return {"mode": "full", "reason": f"shared test fixture changed: {f}", "changed": files, "tests": all_tests, "total_tests": len(all_tests)}
        elif f.startswith("src/"):
            mod = _module_name(p, ROOT / "src")
            seeds.add(mod)

    # BFS over reverse import graph to find every transitively impacted test module
    visited: set[str] = set(seeds)
    q = deque(seeds)
    while q:
        cur = q.popleft()
        for dep in rev.get(cur, ()):
            if dep not in visited:
                visited.add(dep)
                q.append(dep)

    affected = sorted(m for m in visited if m in test_mods)
    if not affected:
        return {"mode": "full", "reason": "no direct test edge found; failing safe to full suite", "changed": files, "tests": all_tests, "total_tests": len(all_tests)}
    return {
        "mode": "affected",
        "changed": files,
        "tests": affected,
        "total_tests": len(all_tests),
        "skipped_count": len(all_tests) - len(affected),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--base", default="origin/main")
    ap.add_argument("--files", nargs="*", help="explicit changed files (overrides git diff)")
    ap.add_argument("--github-output", default=None)
    args = ap.parse_args()

    files = args.files if args.files is not None else changed_files(args.base)
    result = select_tests(files)
    print(json.dumps(result, indent=2))
    if args.github_output:
        with open(args.github_output, "a") as fh:
            fh.write(f"mode={result['mode']}\n")
            fh.write(f"tests={' '.join(result['tests'])}\n")
            fh.write(f"run_tests={'true' if result['tests'] else 'false'}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
