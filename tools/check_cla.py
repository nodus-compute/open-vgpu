#!/usr/bin/env python3
"""Zero-SaaS deterministic CLA verification for open-vgpu Pull Requests.

Passes if ANY of the following hold:
  1. PR author is in `exempt_logins` (core maintainers / automated dependency bots).
  2. PR author is recorded in `.github/cla-signatures.json` (`signed_contributors`).
  3. PR author has posted the exact signing phrase from `CLA.md` in the PR body or comments:
         I have read the CLA Document and I hereby sign the CLA
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / ".github" / "cla-signatures.json"


def load_cla_db(path: Path = DEFAULT_DB) -> dict[str, Any]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or "required_phrase" not in data:
        raise ValueError(f"Invalid CLA database: {path}")
    return data


def verify_cla(
    author: str,
    db: dict[str, Any],
    *,
    pr_body: str = "",
    comments: list[dict[str, str]] | None = None,
) -> tuple[bool, str]:
    login = author.strip()
    if not login:
        return False, "missing PR author login"

    exempt = {u.lower() for u in db.get("exempt_logins", [])}
    if login.lower() in exempt or login.lower().endswith("[bot]"):
        return True, f"{login} is exempt (maintainer/bot)"

    signed = {
        (entry["login"] if isinstance(entry, dict) else str(entry)).lower()
        for entry in db.get("signed_contributors", [])
    }
    if login.lower() in signed:
        return True, f"{login} is recorded in .github/cla-signatures.json"

    phrase = db["required_phrase"].strip()
    if phrase in (pr_body or ""):
        return True, f"{login} signed CLA in PR description"

    for c in comments or []:
        if c.get("author", "").strip().lower() == login.lower() and phrase in c.get("body", ""):
            return True, f"{login} signed CLA in PR comment"

    msg = (
        f"@{login} has not signed CLA v{db.get('cla_version', '1.0')} yet. "
        f"Please read CLA.md and comment on this PR with:\n\n    {phrase}"
    )
    return False, msg


def _fetch_github_comments(repo: str, pr_number: int, token: str) -> list[dict[str, str]]:
    url = f"https://api.github.com/repos/{repo}/issues/{pr_number}/comments?per_page=100"
    base_headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "open-vgpu-cla-checker/1.0",
    }
    attempts = [
        {**base_headers, "Authorization": f"Bearer {token}"} if token else base_headers,
    ]
    if token:
        attempts.append(base_headers)

    last_err: Exception | None = None
    for hdrs in attempts:
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=15) as resp:
                items = json.loads(resp.read().decode("utf-8"))
            return [
                {"author": (it.get("user") or {}).get("login", ""), "body": it.get("body") or ""}
                for it in items
            ]
        except urllib.error.HTTPError as exc:
            last_err = exc
            if exc.code in (401, 403) and len(attempts) > 1 and "Authorization" in hdrs:
                continue
            raise
    if last_err is not None:
        raise last_err
    return []


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Verify Contributor License Agreement status for a PR")
    ap.add_argument("--author", required=True, help="GitHub login of PR author")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", "nodus-compute/open-vgpu"))
    ap.add_argument("--pr", type=int, default=0, help="Pull request number")
    ap.add_argument("--pr-body", default="", help="Pull request body text")
    ap.add_argument("--db", default=str(DEFAULT_DB), help="Path to cla-signatures.json")
    args = ap.parse_args(argv)

    db = load_cla_db(Path(args.db))
    comments: list[dict[str, str]] = []
    if args.pr > 0:
        comments = _fetch_github_comments(args.repo, args.pr, os.environ.get("GITHUB_TOKEN", ""))

    ok, detail = verify_cla(args.author, db, pr_body=args.pr_body, comments=comments)
    print(detail)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
