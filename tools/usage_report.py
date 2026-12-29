#!/usr/bin/env python3
"""Operator & maintainer adoption dashboard for `open-vgpu`.

Aggregates real-time telemetry from:
  1. `https://vgpu.nodus-compute.ai/api/v1/telemetry/admin` (if admin bearer key is available in
     `OPEN_VGPU_ADMIN_TOKEN` or `~/.nodus_vgpu_telemetry_admin_key`) or `/api/v1/telemetry/public`
  2. PyPI download metrics (`https://pypistats.org/api/packages/open-vgpu/recent`)
  3. GitHub Repository & Traffic metrics via `gh` CLI (if authenticated) or public GitHub API

Zero external dependencies; safe for human terminal display or `--json` automation.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))

from open_vgpu.errors import Error  # noqa: E402
from open_vgpu.net_client import build_hardened_opener, validate_endpoint_url  # noqa: E402


DEFAULT_HUB_URL = "https://vgpu.nodus-compute.ai"
DEFAULT_REPO = "nodus-compute/open-vgpu"


def _http_json(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 8.0,
    allow_loopback_http: bool = True,
    opener: Any = None,
) -> dict[str, Any] | None:
    safe_url = validate_endpoint_url(url, allow_loopback_http=allow_loopback_http)
    req = urllib.request.Request(
        safe_url,
        headers={
            "User-Agent": "open-vgpu-usage-report/0.4.0",
            "Accept": "application/json",
            **(headers or {}),
        },
    )
    http_opener = opener if opener is not None else build_hardened_opener()
    try:
        with http_opener.open(req, timeout=timeout) as resp:
            return json.loads(resp.read(1024 * 1024).decode("utf-8"))
    except Error:
        raise
    except (OSError, ValueError, urllib.error.URLError):
        return None


def _resolve_admin_token(explicit: str | None = None) -> str | None:
    if explicit and explicit.strip():
        return explicit.strip()
    env_tok = os.environ.get("OPEN_VGPU_ADMIN_TOKEN", "").strip()
    if env_tok:
        return env_tok
    key_file = Path.home() / ".nodus_vgpu_telemetry_admin_key"
    try:
        if key_file.is_file():
            val = key_file.read_text(encoding="utf-8").strip()
            if val:
                return val
    except OSError:
        pass
    return None


def _find_gh() -> str | None:
    found = shutil.which("gh")
    if found:
        return found
    fallback = Path.home() / ".local/share/nodus-byoc-tools/bin/gh"
    return str(fallback) if fallback.is_file() else None


def _gh_api_json(gh_bin: str, endpoint: str) -> Any | None:
    try:
        proc = subprocess.run(
            [gh_bin, "api", endpoint],
            capture_output=True,
            text=True,
            timeout=8,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return json.loads(proc.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    return None


def collect_usage_report(
    *,
    hub_url: str = DEFAULT_HUB_URL,
    admin_token: str | None = None,
    include_external: bool = True,
) -> dict[str, Any]:
    hub = hub_url.rstrip("/")
    tok = _resolve_admin_token(admin_token)
    telemetry_mode = "unavailable"
    telemetry_data: dict[str, Any] = {}

    if tok:
        adm = _http_json(f"{hub}/api/v1/telemetry/admin", headers={"Authorization": f"Bearer {tok}"})
        if adm and adm.get("ok"):
            telemetry_mode = "admin"
            telemetry_data = adm

    if telemetry_mode == "unavailable":
        pub = _http_json(f"{hub}/api/v1/telemetry/public")
        if pub and pub.get("ok"):
            telemetry_mode = "public"
            telemetry_data = pub

    pypi_recent: dict[str, Any] | None = None
    github_stats: dict[str, Any] = {}

    if include_external:
        pypi_resp = _http_json("https://pypistats.org/api/packages/open-vgpu/recent")
        if pypi_resp and isinstance(pypi_resp.get("data"), dict):
            pypi_recent = pypi_resp["data"]

        gh_bin = _find_gh()
        if gh_bin:
            repo_meta = _gh_api_json(gh_bin, f"repos/{DEFAULT_REPO}")
            views = _gh_api_json(gh_bin, f"repos/{DEFAULT_REPO}/traffic/views")
            clones = _gh_api_json(gh_bin, f"repos/{DEFAULT_REPO}/traffic/clones")
            if isinstance(repo_meta, dict):
                github_stats["stars"] = repo_meta.get("stargazers_count", 0)
                github_stats["forks"] = repo_meta.get("forks_count", 0)
                github_stats["open_issues"] = repo_meta.get("open_issues_count", 0)
                github_stats["homepage"] = repo_meta.get("homepage", "")
            if isinstance(views, dict):
                github_stats["views_14d"] = views.get("count", 0)
                github_stats["unique_visitors_14d"] = views.get("uniques", 0)
            if isinstance(clones, dict):
                github_stats["clones_14d"] = clones.get("count", 0)
                github_stats["unique_cloners_14d"] = clones.get("uniques", 0)
        else:
            repo_meta = _http_json(f"https://api.github.com/repos/{DEFAULT_REPO}")
            if isinstance(repo_meta, dict):
                github_stats["stars"] = repo_meta.get("stargazers_count", 0)
                github_stats["forks"] = repo_meta.get("forks_count", 0)
                github_stats["homepage"] = repo_meta.get("homepage", "")

    return {
        "hub_url": hub,
        "telemetry_mode": telemetry_mode,
        "telemetry": telemetry_data,
        "pypi_downloads": pypi_recent,
        "github": github_stats,
    }


def format_report_text(report: dict[str, Any]) -> str:
    t = report.get("telemetry") or {}
    mode = report.get("telemetry_mode", "unavailable")
    lines = [
        "======================================================================",
        f"  open-vgpu Adoption & Telemetry Report ({report.get('hub_url')})",
        f"  Telemetry Access Level: {mode.upper()}",
        "======================================================================",
    ]
    if mode == "admin":
        lines.extend([
            f"  Human Active Installs : DAU={t.get('dau', 0)} | WAU={t.get('wau', 0)} | MAU={t.get('mau', 0)} | Total={t.get('human_installs_total', 0)}",
            f"  Physical GPUs (7d)    : {t.get('physical_gpus_7d', 0)} GPUs ({t.get('total_vram_gib_7d', 0)} GiB HBM) | All-time={t.get('physical_gpus_total', 0)}",
            f"  Active Slices (7d)    : {t.get('active_slices_7d', 0)} fractional slices",
            f"  install.sh Pulls      : {t.get('install_sh_downloads_total', 0)} non-CI downloads",
            f"  Linked Fleets         : {t.get('fleets_registered', 0)} fleets synced to /fleet",
            f"  CI Isolation Filter   : {t.get('ci_installs_total', 0)} CI installs ({t.get('ci_pings_total', 0)} pings excluded from human totals)",
            f"  Surfaces              : {json.dumps(t.get('surfaces', {}), sort_keys=True)}",
            f"  Top GPU Models        : {json.dumps(t.get('top_gpu_models', []))}",
            f"  Top Cloud / ASN Orgs  : {json.dumps(t.get('top_asn_orgs', []))}",
        ])
    elif mode == "public":
        lines.extend([
            f"  Human Installs        : Total={t.get('human_installs_total', 0)} | 7d={t.get('active_installs_7d', 0)} | 30d={t.get('active_installs_30d', 0)}",
            f"  Physical GPUs (7d)    : {t.get('physical_gpus_7d', 0)} GPUs | Active Slices (7d)={t.get('active_slices_7d', 0)}",
            f"  install.sh Pulls      : {t.get('install_sh_downloads', 0)} | Linked Fleets={t.get('fleets_registered', 0)}",
            f"  Surfaces              : {json.dumps(t.get('surfaces', {}), sort_keys=True)}",
            f"  Top GPU Models        : {json.dumps(t.get('top_gpu_models', []))}",
        ])
    else:
        lines.append("  Edge Telemetry        : unreachable")

    pypi = report.get("pypi_downloads")
    if isinstance(pypi, dict):
        lines.append(
            f"  PyPI Downloads        : 24h={pypi.get('last_day', 0)} | 7d={pypi.get('last_week', 0)} | 30d={pypi.get('last_month', 0)}"
        )

    gh = report.get("github") or {}
    if gh:
        line = f"  GitHub Repo           : Stars={gh.get('stars', 0)} | Forks={gh.get('forks', 0)}"
        if "clones_14d" in gh:
            line += f" | Clones(14d)={gh.get('clones_14d')} ({gh.get('unique_cloners_14d')} unique)"
        if "views_14d" in gh:
            line += f" | Views(14d)={gh.get('views_14d')} ({gh.get('unique_visitors_14d')} unique)"
        lines.append(line)
    lines.append("======================================================================")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Query real-time open-vgpu usage and adoption metrics")
    ap.add_argument("--hub-url", default=os.environ.get("OPEN_VGPU_HUB_URL", DEFAULT_HUB_URL))
    ap.add_argument("--admin-token", default=None, help="Override admin bearer token")
    ap.add_argument("--no-external", action="store_true", help="Skip PyPI and GitHub API queries")
    ap.add_argument("--json", action="store_true", help="Emit machine-readable JSON")
    args = ap.parse_args(argv)

    rep = collect_usage_report(
        hub_url=args.hub_url,
        admin_token=args.admin_token,
        include_external=not args.no_external,
    )
    if args.json:
        print(json.dumps(rep, indent=2, sort_keys=True))
    else:
        print(format_report_text(rep))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
