#!/usr/bin/env python3
"""Daily Sandboxed Community PR Security & Technical Gatekeeper Helper.

Designed to be invoked every morning inside an isolated sandbox by Gemini 4 Neon
BEFORE any community/fork PR is approved to run on GitHub Actions or GPU hardware:

    python3 tools/audit_community_prs.py --repo nodus-compute/open-vgpu --sandbox-test

Produces a structured JSON audit dossier per open PR checking:
  1. CLA signature status (`tools/check_cla.py`)
  2. Sensitive path modifications (`.github/`, `install.sh`, `shim/`, `CODEOWNERS`, `CLA.md`)
  3. High-risk diff patterns (outbound HTTP/socket calls in C/Go/Rust/tests, `curl|sh`, `eval`,
     Rust `unsafe`, forbidden host mounts, credential env access)
  4. Optional isolated sandbox verification (`--sandbox-test`): checks out the exact untrusted PR
     commit into an ephemeral temp directory with all cloud/GitHub credentials stripped from `env`
     (and `unshare -rn` loopback-only network namespace isolation on Linux when permitted), verifies
     `tools/check_opencore_boundary.py`, compiles `libopenvgpu.so`, and runs unit tests.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_cla import load_cla_db, verify_cla

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))
from open_vgpu.net_client import build_hardened_opener, validate_endpoint_url  # noqa: E402

TRUSTED_MAINTAINERS = frozenset({"vk1815918", "pvarshh", "reason-machines[bot]"})

SENSITIVE_PREFIXES = (
    ".github/",
    "shim/",
    "install.sh",
    "tools/install.py",
    "tools/audit_community_prs.py",
    "tools/check_opencore_boundary.py",
    "build_backend.py",
    "CLA.md",
    "LICENSING.md",
    "LICENSE",
)

RISK_RULES: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "outbound_network_in_code",
        re.compile(
            r"\b(?:urllib\.request|http\.client|socket\.connect|net\.Dial|TcpStream::connect)\b"
            r"|\b(?:curl|wget)\s+\S"
        ),
    ),
    (
        "dynamic_code_exec",
        re.compile(
            r"\b(?:eval|exec)\s*\("
            r"|\bos\.(?:system|popen)\s*\("
            r"|\bsubprocess\.(?:Popen|run|call|check_call|check_output)\s*\([^)]*shell\s*=\s*True"
        ),
    ),
    ("rust_unsafe_block", re.compile(r"\bunsafe\s*\{")),
    ("forbidden_host_device", re.compile(r"(/dev/infiniband|/dev/rdma|/dev/vhost|/var/run/docker\.sock|/etc/nodus|/proc/kcore)")),
    ("credential_env_access", re.compile(r"\b(AWS_SECRET|GITHUB_TOKEN|GH_TOKEN|RUNPOD_API_KEY|LAMBDA_API_KEY|NODUS_.*KEY)\b")),
)


def scan_diff_text(diff_text: str, changed_files: list[str]) -> dict[str, Any]:
    """Statically scan added lines (`+...`) of a unified git diff for supply-chain & security risks."""
    added_lines: list[str] = []
    for line in diff_text.splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            added_lines.append(line[1:])
    added_blob = "\n".join(added_lines)

    findings: list[str] = []
    sensitive_touched = [f for f in changed_files if f.startswith(SENSITIVE_PREFIXES)]
    if sensitive_touched:
        findings.append(f"touches_sensitive_paths:{','.join(sensitive_touched)}")

    for rule_name, pattern in RISK_RULES:
        matches = sorted({m.group(0) for m in pattern.finditer(added_blob)})
        if matches:
            findings.append(f"{rule_name}:{','.join(matches[:5])}")

    risk_level = "low"
    if any(
        f.startswith(("outbound_network_in_code", "dynamic_code_exec", "credential_env_access", "forbidden_host_device"))
        for f in findings
    ):
        risk_level = "high"
    elif findings:
        risk_level = "medium"

    needs_gpu_smoke = any(f.startswith(("shim/", "benchmarks/")) for f in changed_files)
    return {
        "risk_level": risk_level,
        "sensitive_files": sensitive_touched,
        "findings": findings,
        "added_line_count": len(added_lines),
        "needs_gpu_smoke": needs_gpu_smoke,
        "safe_for_automated_ci": risk_level == "low",
    }


def _sanitized_sandbox_env(tmp_home: Path, src_dir: Path) -> dict[str, str]:
    """Build a minimal, secret-free environment for executing untrusted PR tests."""
    return {
        "PATH": "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        "HOME": str(tmp_home),
        "TMPDIR": str(tmp_home),
        "PYTHONPATH": str(src_dir),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "PYTHONDONTWRITEBYTECODE": "1",
    }


def _maybe_netns_prefix() -> list[str]:
    """Use Linux unprivileged network-namespace isolation (`unshare -rn`) when available."""
    if sys.platform.startswith("linux") and shutil.which("unshare"):
        probe = subprocess.run(["unshare", "-rn", "true"], capture_output=True, timeout=5)
        if probe.returncode == 0:
            return ["unshare", "-rn"]
    return []


def run_isolated_sandbox_verification(repo_root: Path, pr_number: int | None = None, head_sha: str | None = None) -> dict[str, Any]:
    """Checkout target commit in a clean temp directory with zero secrets and run boundary + unit checks."""
    with tempfile.TemporaryDirectory(prefix="openvgpu-pr-sandbox-") as tmp:
        tmp_path = Path(tmp)
        work_dir = tmp_path / "repo"
        home_dir = tmp_path / "home"
        home_dir.mkdir(mode=0o700)

        clone_cmd = ["git", "clone", "--quiet", "--no-hardlinks", str(repo_root), str(work_dir)]
        subprocess.run(clone_cmd, check=True, timeout=60)

        if pr_number is not None:
            fetch = subprocess.run(
                ["git", "fetch", "--quiet", "https://github.com/nodus-compute/open-vgpu.git", f"pull/{pr_number}/head:pr_head"],
                cwd=str(work_dir),
                capture_output=True,
                text=True,
                timeout=60,
            )
            if fetch.returncode != 0:
                return {"ok": False, "stage": "git_fetch", "error": fetch.stderr.strip()[:500]}
            subprocess.run(["git", "checkout", "--quiet", "pr_head"], cwd=str(work_dir), check=True, timeout=30)
            checked_sha = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=str(work_dir), text=True).strip()
            if head_sha and checked_sha != head_sha:
                return {"ok": False, "stage": "sha_mismatch", "expected": head_sha, "actual": checked_sha}

        clean_env = _sanitized_sandbox_env(home_dir, work_dir / "src")
        net_prefix = _maybe_netns_prefix()

        # Always invoke trusted check_opencore_boundary.py from ROOT against the untrusted work_dir
        boundary_code = (
            "import sys; from pathlib import Path; "
            f"sys.path.insert(0, {str(ROOT / 'tools')!r}); "
            "import check_opencore_boundary as b; "
            f"errs = b.check_boundary(Path({str(work_dir)!r})); "
            "sys.exit(1 if errs else 0)"
        )
        b_proc = subprocess.run(
            [*net_prefix, sys.executable, "-c", boundary_code],
            cwd=str(work_dir),
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=30,
        )
        if b_proc.returncode != 0:
            return {"ok": False, "stage": "opencore_boundary", "output": (b_proc.stdout + b_proc.stderr)[-1000:]}

        if sys.platform.startswith("linux") and shutil.which("cc"):
            s_proc = subprocess.run(
                [*net_prefix, "sh", "shim/build.sh", "shim/build"],
                cwd=str(work_dir),
                env=clean_env,
                capture_output=True,
                text=True,
                timeout=60,
            )
            if s_proc.returncode != 0:
                return {"ok": False, "stage": "shim_build", "output": (s_proc.stdout + s_proc.stderr)[-1000:]}

        t_proc = subprocess.run(
            [*net_prefix, sys.executable, "-m", "unittest", "discover", "-s", "tests"],
            cwd=str(work_dir),
            env=clean_env,
            capture_output=True,
            text=True,
            timeout=120,
        )
        return {
            "ok": t_proc.returncode == 0,
            "stage": "unittest",
            "network_isolated": bool(net_prefix),
            "secrets_stripped": True,
            "summary": (t_proc.stderr or t_proc.stdout).strip().splitlines()[-3:],
        }


def _gh_get(url: str, token: str, accept: str = "application/vnd.github+json", *, opener: Any = None) -> Any:
    safe_url = validate_endpoint_url(url, allow_loopback_http=False)
    req = urllib.request.Request(
        safe_url,
        headers={
            "Accept": accept,
            "User-Agent": "open-vgpu-pr-auditor/0.4.0",
            **({"Authorization": f"Bearer {token}"} if token else {}),
        },
    )
    http_opener = opener if opener is not None else build_hardened_opener()
    with http_opener.open(req, timeout=20) as r:
        raw = r.read(4 * 1024 * 1024).decode("utf-8", errors="replace")
        return json.loads(raw) if "json" in accept else raw


def audit_open_prs(
    repo: str,
    token: str,
    *,
    pr_filter: int | None = None,
    run_sandbox_tests: bool = False,
) -> list[dict[str, Any]]:
    cla_db = load_cla_db(ROOT / ".github" / "cla-signatures.json")
    if pr_filter is not None:
        prs = [_gh_get(f"https://api.github.com/repos/{repo}/pulls/{pr_filter}", token)]
    else:
        prs = _gh_get(f"https://api.github.com/repos/{repo}/pulls?state=open&per_page=30", token)
    report: list[dict[str, Any]] = []
    for pr in prs:
        num = int(pr["number"])
        author = (pr.get("user") or {}).get("login", "")
        head_sha = (pr.get("head") or {}).get("sha", "")
        is_external = author not in TRUSTED_MAINTAINERS
        files_data = _gh_get(f"https://api.github.com/repos/{repo}/pulls/{num}/files?per_page=100", token)
        changed_files = [f["filename"] for f in files_data]
        comments_raw = _gh_get(f"https://api.github.com/repos/{repo}/issues/{num}/comments?per_page=100", token)
        comments = [{"author": (c.get("user") or {}).get("login", ""), "body": c.get("body") or ""} for c in comments_raw]
        cla_ok, cla_msg = verify_cla(author, cla_db, pr_body=pr.get("body") or "", comments=comments)
        diff_text = _gh_get(f"https://api.github.com/repos/{repo}/pulls/{num}", token, accept="application/vnd.github.v3.diff")
        scan = scan_diff_text(diff_text, changed_files)
        entry: dict[str, Any] = {
            "pr": num,
            "title": pr.get("title", ""),
            "author": author,
            "is_external": is_external,
            "head_sha": head_sha,
            "cla_signed": cla_ok,
            "cla_detail": cla_msg,
            "changed_files": changed_files,
            **scan,
        }
        if run_sandbox_tests:
            entry["sandbox_verification"] = run_isolated_sandbox_verification(ROOT, pr_number=num, head_sha=head_sha)
        report.append(entry)
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="Audit open community PRs in an isolated sandbox before GPU/Actions CI approval")
    ap.add_argument("--repo", default="nodus-compute/open-vgpu")
    ap.add_argument("--pr", type=int, default=None, help="audit a single PR number")
    ap.add_argument("--sandbox-test", action="store_true", help="checkout and test PR inside a secret-free isolated sandbox")
    args = ap.parse_args()
    token = os.environ.get("GITHUB_TOKEN", "")
    dossier = audit_open_prs(args.repo, token, pr_filter=args.pr, run_sandbox_tests=args.sandbox_test)
    print(json.dumps({"repo": args.repo, "open_prs": len(dossier), "audit": dossier}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
