#!/usr/bin/env python3
"""Exact AST import-graph and multi-surface CI impact planner for open-vgpu.

Parses Python AST imports across src/ and tests/, builds the reverse transitive
dependency graph, combines conservative and dynamic non-Python contract test
rules, and emits per-surface execution flags for GitHub Actions CI.
Zero external dependencies and fail-safe to full verification on core config or
unknown git diff state.
"""
from __future__ import annotations

import argparse
import ast
import json
import subprocess
from collections import defaultdict, deque
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

FULL_SUITE_EXACT: frozenset[str] = frozenset({
    "pyproject.toml",
    "build_backend.py",
})

FULL_SUITE_PREFIXES: tuple[str, ...] = (
    ".github/workflows/",
    "tools/",
    "scripts/",
)

PACKAGING_EXACT: frozenset[str] = frozenset({
    "README.md",
    "LICENSE",
    "LICENSING.md",
    "PROVENANCE.json",
})

DOC_EXACT_FILES: frozenset[str] = frozenset({
    "README.md",
    "ROADMAP.md",
    "AGENTS.md",
    "llms.txt",
    "CLA.md",
    "CONTRIBUTING.md",
    "GOVERNANCE.md",
    "LICENSING.md",
    "MAINTAINERS.md",
    "CODE_OF_CONDUCT.md",
    "FRONTIER_ROADMAP.md",
    "SECURITY.md",
    "SECURITY_ARCHITECTURE.md",
    ".github/cla-signatures.json",
})

SHIM_CONTRACT_TESTS: tuple[str, ...] = (
    "tests.test_shim_accounting",
    "tests.test_shim_arrays",
    "tests.test_shim_async_devices",
    "tests.test_slice_ledger",
    "tests.test_security_hardening",
    "tests.test_crypto_and_exploit_hardening",
    "tests.test_comprehensive_gaps",
    "tests.test_license_and_pr_audit",
    "tests.test_distribution",
)

HELM_DEPLOY_CONTRACT_TESTS: tuple[str, ...] = (
    "tests.test_comprehensive_gaps",
    "tests.test_crypto_and_exploit_hardening",
    "tests.test_sglang_recipe",
    "tests.test_kubernetes",
    "tests.test_cdi",
    "tests.test_repo_governance",
)

DOCS_CONTRACT_TESTS: tuple[str, ...] = (
    "tests.test_aeo_guides",
    "tests.test_comprehensive_gaps",
    "tests.test_security_hardening",
    "tests.test_telemetry_and_fleet",
    "tests.test_license_and_pr_audit",
    "tests.test_distribution",
    "tests.test_repo_governance",
)

WEB_CONTRACT_TESTS: tuple[str, ...] = (
    "tests.test_aeo_guides",
    "tests.test_telemetry_and_fleet",
    "tests.test_repo_governance",
)

RUST_CONTRACT_TESTS: tuple[str, ...] = (
    "tests.test_crypto_and_exploit_hardening",
    "tests.test_license_and_pr_audit",
    "tests.test_security_hardening",
    "tests.test_repo_governance",
)

GO_K8S_CONTRACT_TESTS: tuple[str, ...] = (
    "tests.test_kubernetes",
    "tests.test_cdi",
    "tests.test_repo_governance",
)

GENERIC_BASENAMES: frozenset[str] = frozenset({
    "README.md",
    "LICENSE",
    "Cargo.toml",
    "Cargo.lock",
    "go.mod",
    "go.sum",
    "main.rs",
    "main.go",
    "values.yaml",
    "Chart.yaml",
    "index.html",
    "package.json",
})


def _normalize_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned


def _module_name(path: Path, base: Path) -> str:
    rel = path.relative_to(base).with_suffix("")
    parts = list(rel.parts)
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def _matches_tracked_prefix(name: str, prefixes: tuple[str, ...]) -> bool:
    return any(name == p or name.startswith(f"{p}.") for p in prefixes)


def _extract_imports(
    path: Path,
    tracked_prefixes: tuple[str, ...],
    cur_mod: str,
) -> set[str]:
    try:
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    except (SyntaxError, OSError):
        return set()
    imports: set[str] = set()
    cur_pkg = cur_mod.rsplit(".", 1)[0] if "." in cur_mod else ""
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if _matches_tracked_prefix(alias.name, tracked_prefixes):
                    imports.add(alias.name)
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            if node.level > 0:
                base_parts = cur_pkg.split(".") if cur_pkg else []
                up = node.level - 1
                prefix_parts = base_parts[: max(0, len(base_parts) - up)]
                full = ".".join([*prefix_parts, mod]) if mod else ".".join(prefix_parts)
                if _matches_tracked_prefix(full, tracked_prefixes):
                    imports.add(full)
                for alias in node.names:
                    cand = f"{full}.{alias.name}" if full else alias.name
                    if _matches_tracked_prefix(cand, tracked_prefixes):
                        imports.add(cand)
            elif _matches_tracked_prefix(mod, tracked_prefixes):
                imports.add(mod)
                for alias in node.names:
                    imports.add(f"{mod}.{alias.name}")
    return imports


def build_reverse_graph(
    src_dir: Path,
    tests_dir: Path,
    pkg_name: str,
) -> tuple[dict[str, set[str]], dict[str, Path], dict[str, Path]]:
    src_mods: dict[str, Path] = {}
    for p in sorted(src_dir.rglob("*.py")):
        src_mods[_module_name(p, src_dir)] = p

    test_mods: dict[str, Path] = {}
    helper_test_mods: dict[str, Path] = {}
    for p in sorted(tests_dir.glob("*.py")):
        if p.name.startswith("test_"):
            test_mods[f"tests.{p.stem}"] = p
        elif p.name != "__init__.py":
            helper_test_mods[f"tests.{p.stem}"] = p

    known_mods: dict[str, Path] = {**src_mods, **test_mods, **helper_test_mods}
    tracked_prefixes = (pkg_name, "tests")

    rev: dict[str, set[str]] = defaultdict(set)
    for mod, path in known_mods.items():
        for imp in _extract_imports(path, tracked_prefixes, mod):
            cur = imp
            while cur:
                if cur in known_mods:
                    if cur != mod:
                        rev[cur].add(mod)
                    break
                if "." not in cur:
                    break
                cur = cur.rsplit(".", 1)[0]
    return rev, src_mods, test_mods


def _dynamic_non_python_test_matches(
    rel_path: str,
    test_texts: dict[str, str],
) -> set[str]:
    matched: set[str] = set()
    basename = Path(rel_path).name
    check_basename = bool(basename) and basename not in GENERIC_BASENAMES and "." in basename
    for test_mod, content in test_texts.items():
        if rel_path in content:
            matched.add(test_mod)
        elif check_basename and basename in content:
            matched.add(test_mod)
    return matched


def _is_full_suite_trigger(rel_path: str) -> bool:
    if rel_path in FULL_SUITE_EXACT:
        return True
    return rel_path.startswith(FULL_SUITE_PREFIXES)


def changed_files_with_status(base: str, root: Path = ROOT) -> tuple[list[str], bool]:
    candidates = (
        ["git", "diff", "--name-only", f"{base}...HEAD"],
        ["git", "diff", "--name-only", base, "HEAD"],
        ["git", "diff", "--name-only", "HEAD~1", "HEAD"],
    )
    for cmd in candidates:
        proc = subprocess.run(cmd, cwd=str(root), capture_output=True, text=True)
        if proc.returncode == 0:
            files = [_normalize_path(line) for line in proc.stdout.splitlines() if line.strip()]
            return files, True
    return [], False


def changed_files(base: str) -> list[str]:
    files, _ = changed_files_with_status(base, ROOT)
    return files


def _bfs_affected_tests(
    seed: str,
    rev: dict[str, set[str]],
    test_mods: dict[str, Path],
) -> set[str]:
    visited: set[str] = {seed}
    queue: deque[str] = deque([seed])
    while queue:
        cur = queue.popleft()
        for dep in rev.get(cur, ()):
            if dep not in visited:
                visited.add(dep)
                queue.append(dep)
    return {m for m in visited if m in test_mods}


def plan_ci(
    files: list[str],
    full: bool = False,
    *,
    pkg_name: str = "open_vgpu",
    root: Path = ROOT,
    reason_override: str | None = None,
) -> dict:
    normalized: list[str] = []
    seen: set[str] = set()
    for raw in files:
        norm = _normalize_path(raw)
        if norm and norm not in seen:
            seen.add(norm)
            normalized.append(norm)

    rev, src_mods, test_mods = build_reverse_graph(root / "src", root / "tests", pkg_name)
    all_tests = sorted(test_mods.keys())

    trigger_file = next((f for f in normalized if _is_full_suite_trigger(f)), None)
    is_full = bool(full) or (trigger_file is not None)

    if is_full:
        if reason_override:
            reason = reason_override
        elif full:
            reason = "full verification requested"
        else:
            reason = f"core build or workflow file changed: {trigger_file}"
        return {
            "mode": "full",
            "reason": reason,
            "changed": normalized,
            "tests": all_tests,
            "total_tests": len(all_tests),
            "skipped_count": 0,
            "run_tests": True,
            "expect_test": True,
            "expect_shim": True,
            "expect_packaging": True,
            "expect_go": True,
            "expect_rust": True,
            "expect_helm": True,
            "expect_web": True,
        }

    if not normalized:
        return {
            "mode": "none",
            "reason": "explicit empty file list",
            "changed": [],
            "tests": [],
            "total_tests": len(all_tests),
            "skipped_count": len(all_tests),
            "run_tests": False,
            "expect_test": False,
            "expect_shim": False,
            "expect_packaging": False,
            "expect_go": False,
            "expect_rust": False,
            "expect_helm": False,
            "expect_web": False,
        }

    expect_go = any(f.startswith("integrations/k8s-device-plugin/") for f in normalized)
    expect_rust = any(f.startswith("rust/") for f in normalized)
    expect_helm = any(f.startswith(("charts/", "deploy/")) for f in normalized)
    expect_web = any(f.startswith("web/") for f in normalized)
    expect_shim = any(f.startswith("shim/") for f in normalized)
    expect_packaging = any(
        f.startswith(("shim/", "src/")) or f in PACKAGING_EXACT
        for f in normalized
    )

    selected: set[str] = set()
    if "tests.test_repo_governance" in test_mods:
        selected.add("tests.test_repo_governance")

    test_texts: dict[str, str] | None = None

    def ensure_test_texts() -> dict[str, str]:
        nonlocal test_texts
        if test_texts is None:
            test_texts = {
                mod: path.read_text(encoding="utf-8", errors="ignore")
                for mod, path in test_mods.items()
            }
        return test_texts

    for f in normalized:
        matched_known_bucket = False

        if f.startswith("src/"):
            matched_known_bucket = True
            p = root / f
            if p.suffix == ".py":
                mod = _module_name(p, root / "src")
                impacted = _bfs_affected_tests(mod, rev, test_mods) if mod in src_mods else set()
                if impacted:
                    selected.update(impacted)
                else:
                    selected.update(all_tests)
            else:
                selected.update(all_tests)

        elif f.startswith("tests/"):
            matched_known_bucket = True
            p = root / f
            if p.name.startswith("test_") and p.suffix == ".py" and len(Path(f).parts) == 2:
                mod = f"tests.{p.stem}"
                impacted = _bfs_affected_tests(mod, rev, test_mods)
                if impacted:
                    selected.update(impacted)
                elif mod in test_mods:
                    selected.add(mod)
                else:
                    selected.update(all_tests)
            else:
                selected.update(all_tests)

        if f.startswith("shim/"):
            matched_known_bucket = True
            selected.update(SHIM_CONTRACT_TESTS)

        if f.startswith(("charts/", "deploy/")):
            matched_known_bucket = True
            selected.update(HELM_DEPLOY_CONTRACT_TESTS)

        if f.startswith("docs/") or f in DOC_EXACT_FILES:
            matched_known_bucket = True
            selected.update(DOCS_CONTRACT_TESTS)
            if f == "SECURITY_ARCHITECTURE.md":
                selected.add("tests.test_crypto_and_exploit_hardening")

        if f.startswith("web/"):
            matched_known_bucket = True
            selected.update(WEB_CONTRACT_TESTS)

        if f.startswith("rust/"):
            matched_known_bucket = True
            selected.update(RUST_CONTRACT_TESTS)

        if f.startswith("integrations/k8s-device-plugin/"):
            matched_known_bucket = True
            selected.update(GO_K8S_CONTRACT_TESTS)

        if f.startswith("benchmarks/"):
            matched_known_bucket = True
            selected.add("tests.test_comprehensive_gaps")

        if f.startswith("verification/"):
            matched_known_bucket = True
            selected.add("tests.test_native_observation_runner")

        if f in {"LICENSE", "PROVENANCE.json"}:
            matched_known_bucket = True
            selected.update((
                "tests.test_distribution",
                "tests.test_recovery_install",
                "tests.test_license_and_pr_audit",
            ))

        if not f.endswith(".py") or not f.startswith(("src/", "tests/")):
            selected.update(_dynamic_non_python_test_matches(f, ensure_test_texts()))

        if not matched_known_bucket:
            selected.update(all_tests)

    selected_tests = sorted(m for m in selected if m in test_mods)
    expect_test = bool(expect_shim or expect_packaging or selected_tests)

    return {
        "mode": "affected",
        "reason": "surgical AST and multi-surface impact analysis",
        "changed": normalized,
        "tests": selected_tests,
        "total_tests": len(all_tests),
        "skipped_count": len(all_tests) - len(selected_tests),
        "run_tests": expect_test,
        "expect_test": expect_test,
        "expect_shim": expect_shim,
        "expect_packaging": expect_packaging,
        "expect_go": expect_go,
        "expect_rust": expect_rust,
        "expect_helm": expect_helm,
        "expect_web": expect_web,
    }


def select_tests(
    files: list[str],
    *,
    pkg_name: str = "open_vgpu",
    full: bool = False,
) -> dict:
    return plan_ci(files, full=full, pkg_name=pkg_name)


def format_github_output(result: dict) -> str:
    mode = result["mode"]
    tests_val = "discover" if mode == "full" else " ".join(result["tests"])
    b = lambda flag: "true" if result[flag] else "false"  # noqa: E731
    lines = [
        f"mode={mode}",
        f"tests={tests_val}",
        f"run_tests={b('expect_test')}",
        f"expect_test={b('expect_test')}",
        f"expect_shim={b('expect_shim')}",
        f"expect_packaging={b('expect_packaging')}",
        f"expect_go={b('expect_go')}",
        f"expect_rust={b('expect_rust')}",
        f"expect_helm={b('expect_helm')}",
        f"expect_web={b('expect_web')}",
    ]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--base", default="origin/main")
    ap.add_argument(
        "--files",
        nargs="*",
        default=None,
        help="explicit changed files overriding git diff",
    )
    ap.add_argument(
        "--full",
        action="store_true",
        help="force full multi-surface CI verification",
    )
    ap.add_argument("--github-output", default=None)
    args = ap.parse_args(argv)

    force_full = bool(args.full)
    reason_override: str | None = None

    if args.files is not None:
        files = args.files
    elif force_full:
        files, _ = changed_files_with_status(args.base, ROOT)
    else:
        files, git_ok = changed_files_with_status(args.base, ROOT)
        if not git_ok or not files:
            force_full = True
            reason_override = "empty or unknown git diff on branch, failing safe to full suite"

    result = plan_ci(files, full=force_full, reason_override=reason_override)
    print(json.dumps(result, indent=2))
    if args.github_output:
        with open(args.github_output, "a", encoding="utf-8") as fh:
            fh.write(format_github_output(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
