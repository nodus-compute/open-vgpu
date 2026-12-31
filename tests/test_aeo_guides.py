"""Mechanical validation for AEO & Agent-Swarm Migration Guides and SSR Worker routes.

Pure Python 3.10+ stdlib unittest (zero external dependencies) enforcing:
  1. All 8 docs/migrate/*.md guides exist, contain required AEO + Agent-Swarm sections,
     have valid internal links, and contain ZERO semicolons in human-readable prose.
  2. llms.txt, AGENTS.md, and README.md link the migration guides, llms-full.txt, and
     open-vgpu security-audit with ZERO semicolons in prose.
  3. web/vgpu-site/src/ui_guides.mjs, worker.mjs, ui_landing.mjs, worker.test.mjs, and
     wrangler.toml export all 8 guide slugs, AEO routes (/guides, /robots.txt, /sitemap.xml,
     /llms.txt, /llms-full.txt), JSON-LD schemas (TechArticle, HowTo, FAQPage, BreadcrumbList),
     Nodus brand tokens, balanced JS/HTML syntax, zero prose semicolons, and Workers observability.
"""
from __future__ import annotations

import json
import re
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

try:
    import tomllib  # Python 3.11+
except ModuleNotFoundError:  # pragma: no cover - Python 3.10 fallback
    tomllib = None  # type: ignore[assignment]

ROOT = Path(__file__).resolve().parents[1]

EXPECTED_MIGRATE_DOCS = (
    "docs/migrate/README.md",
    "docs/migrate/from-hami-core.md",
    "docs/migrate/from-nvidia-mps-and-timeslicing.md",
    "docs/migrate/from-runai-and-kai-scheduler.md",
    "docs/migrate/from-k8s-device-plugin-and-dra.md",
    "docs/migrate/from-docker-vllm-sglang-pytorch.md",
    "docs/migrate/from-ray-skypilot-slurm-jupyterhub.md",
    "docs/migrate/multi-tenant-gpu-security-hardening.md",
)

EXPECTED_GUIDE_SLUGS = (
    "migrate-from-hami-core",
    "migrate-from-nvidia-mps-timeslicing",
    "migrate-from-runai-kai-scheduler",
    "migrate-from-kubernetes-device-plugin-dra",
    "migrate-from-docker-vllm-sglang-pytorch",
    "migrate-from-ray-skypilot-slurm-jupyterhub",
    "multi-tenant-gpu-security-hardening",
    "agent-swarm-autonomous-migration",
)

NODUS_LANDING_TOKENS = (
    "color-scheme: light",
    "--surface: #fafafa",
    "--surface-lowest: #ffffff",
    "--surface-low: #f4f4f5",
    "--ink: #18181b",
    "--muted: #52525b",
    "--subtle: #71717a",
    "--line: #e4e4e7",
    "/fonts/instrument-sans.woff2",
    "/fonts/inter.woff2",
    "/fonts/jetbrains-mono.woff2",
    "/marks/nodus.svg",
)

NODUS_CONSOLE_TOKENS = (
    "color-scheme: light",
    "--nd-bg-canvas: #ffffff",
    "--nd-bg-shell: #fafafa",
    "--nd-bg-subtle: #f4f4f5",
    "--nd-border-default: #e4e4e7",
    "--nd-text-primary: #18181b",
    "--nd-text-secondary: #52525b",
    "--nd-accent: #18181b",
    "--nd-action-primary: #18181b",
    "--nd-action-primary-fg: #ffffff",
    "--nd-action-primary-border: #18181b",
    "--vram-0: #27272a",
    "--vram-track: #f4f4f5",
    "/fonts/inter.woff2",
    "/fonts/jetbrains-mono.woff2",
    "/marks/nodus.svg",
)

HTML_ENTITY_RE = re.compile(r"&(?:#[0-9]+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]+);")
INLINE_CODE_RE = re.compile(r"`[^`\n]*`")
MD_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)]+)\)")


def find_markdown_prose_semicolons(md_text: str) -> list[tuple[int, str]]:
    """Return (line_number, raw_line) for any semicolon in prose outside fenced blocks and backticks."""
    violations: list[tuple[int, str]] = []
    in_fence = False
    for line_no, line in enumerate(md_text.splitlines(), 1):
        stripped_lead = line.lstrip()
        if stripped_lead.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        cleaned = INLINE_CODE_RE.sub("", line)
        cleaned = HTML_ENTITY_RE.sub("", cleaned)
        if ";" in cleaned:
            violations.append((line_no, line))
    return violations


REGEX_PRECEDING_TOKENS = frozenset({
    "(", "[", "{", ",", ";", ":", "=", "?", "!", "&", "|", "^", "~", "+", "-", "*", "%", "<", ">",
    "return", "case", "throw", "typeof", "void", "delete", "in", "instanceof", "new",
})


def check_js_balanced_delimiters(js_source: str) -> tuple[bool, str]:
    """Recursive lexical balance check for (), [], {}, strings, regex literals, template literals, and comments."""
    n = len(js_source)
    pairs = {"(": ")", "[": "]", "{": "}"}
    closers = {")": "(", "]": "[", "}": "{"}

    def scan(i: int, line: int, stop_at_brace: bool = False) -> tuple[bool, str, int, int]:
        stack: list[tuple[str, int]] = []
        last_tok = "("  # start-of-expression allows regex literal

        while i < n:
            ch = js_source[i]
            if ch in (" ", "\t", "\r"):
                i += 1
                continue
            if ch == "\n":
                line += 1
                i += 1
                continue
            # Line comment
            if ch == "/" and i + 1 < n and js_source[i + 1] == "/":
                i += 2
                while i < n and js_source[i] != "\n":
                    i += 1
                continue
            # Block comment
            if ch == "/" and i + 1 < n and js_source[i + 1] == "*":
                start_ln = line
                i += 2
                while i + 1 < n and not (js_source[i] == "*" and js_source[i + 1] == "/"):
                    if js_source[i] == "\n":
                        line += 1
                    i += 1
                if i + 1 >= n:
                    return False, f"unterminated /* comment starting at line {start_ln}", i, line
                i += 2
                continue
            # Regex literal vs division operator
            if ch == "/" and last_tok in REGEX_PRECEDING_TOKENS:
                start_ln = line
                i += 1
                in_char_class = False
                while i < n:
                    rc = js_source[i]
                    if rc == "\\":
                        i += 2
                        continue
                    if rc == "\n":
                        return False, f"unterminated regex literal at line {start_ln}", i, line
                    if rc == "[" and not in_char_class:
                        in_char_class = True
                    elif rc == "]" and in_char_class:
                        in_char_class = False
                    elif rc == "/" and not in_char_class:
                        i += 1
                        while i < n and js_source[i].isalpha():
                            i += 1
                        break
                    i += 1
                else:
                    return False, f"unterminated regex literal at line {start_ln}", i, line
                last_tok = "REGEX"
                continue
            # Single or double quoted string
            if ch in ("'", '"'):
                quote = ch
                start_ln = line
                i += 1
                while i < n and js_source[i] != quote:
                    if js_source[i] == "\\":
                        if i + 1 < n and js_source[i + 1] == "\n":
                            line += 1
                        i += 2
                        continue
                    if js_source[i] == "\n":
                        return False, f"unterminated {quote} string starting at line {start_ln}", i, line
                    i += 1
                if i >= n:
                    return False, f"unterminated {quote} string starting at line {start_ln}", i, line
                i += 1
                last_tok = "STR"
                continue
            # Template literal with recursive ${...} scanning
            if ch == "`":
                start_ln = line
                i += 1
                while i < n and js_source[i] != "`":
                    if js_source[i] == "\\":
                        if i + 1 < n and js_source[i + 1] == "\n":
                            line += 1
                        i += 2
                        continue
                    if js_source[i] == "\n":
                        line += 1
                        i += 1
                        continue
                    if js_source[i] == "$" and i + 1 < n and js_source[i + 1] == "{":
                        ok, err, i, line = scan(i + 2, line, stop_at_brace=True)
                        if not ok:
                            return False, err, i, line
                        continue
                    i += 1
                if i >= n:
                    return False, f"unterminated template literal starting at line {start_ln}", i, line
                i += 1
                last_tok = "TPL"
                continue

            if stop_at_brace and ch == "}" and not stack:
                return True, "ok", i + 1, line

            if ch in pairs:
                stack.append((ch, line))
                last_tok = ch
                i += 1
                continue
            if ch in closers:
                if not stack or stack[-1][0] != closers[ch]:
                    top = stack[-1] if stack else ("<empty>", 0)
                    return False, f"mismatched '{ch}' at line {line} (open {top[0]} from line {top[1]})", i, line
                stack.pop()
                last_tok = ch
                i += 1
                continue

            # Identifier or keyword
            if ch.isalpha() or ch in ("_", "$"):
                start_i = i
                while i < n and (js_source[i].isalnum() or js_source[i] in ("_", "$")):
                    i += 1
                last_tok = js_source[start_i:i]
                continue
            if ch.isdigit():
                while i < n and (js_source[i].isalnum() or js_source[i] == "."):
                    i += 1
                last_tok = "NUM"
                continue

            last_tok = ch
            i += 1

        if stop_at_brace:
            return False, "unclosed '${' expression inside template literal", i, line
        if stack:
            open_ch, open_ln = stack[-1]
            return False, f"unclosed '{open_ch}' opened at line {open_ln}", i, line
        return True, "ok", i, line

    ok, msg, _, _ = scan(0, 1, stop_at_brace=False)
    return ok, msg


class TestAEOMigrationGuides(unittest.TestCase):
    def test_all_eight_migrate_docs_exist_with_required_sections_and_metrics(self) -> None:
        self.assertEqual(len(EXPECTED_MIGRATE_DOCS), 8)
        for rel in EXPECTED_MIGRATE_DOCS:
            path = ROOT / rel
            self.assertTrue(path.is_file(), f"missing migration guide: {rel}")
            text = path.read_text(encoding="utf-8")
            self.assertGreater(len(text), 2500, f"guide unexpectedly short: {rel}")

            lines = text.splitlines()
            self.assertTrue(lines and lines[0].startswith("# "), f"{rel} must start with an H1 heading")

            # Required AEO + Agent-Swarm sections
            self.assertRegex(text, r"(?i)##\s+60-Second.*TL;?DR", f"{rel} missing 60-Second TLDR section")
            self.assertIn("## One-Shot Agent Swarm Migration Prompt", text, f"{rel} missing Agent Prompt section")
            self.assertIn("```text\n", text, f"{rel} must contain a fenced text block for the agent prompt")
            self.assertIn("open-vgpu security-audit", text, f"{rel} must reference open-vgpu security-audit")
            self.assertIn("## Drop-In Compatibility and Feature Matrix", text, f"{rel} missing Compatibility Matrix")
            self.assertIn("## Step-by-Step Before and After Migration Diffs", text, f"{rel} missing Before/After Diffs")
            self.assertIn("## Zero-Downtime Canary and Rollback Verification", text, f"{rel} missing Rollback section")
            self.assertIn("## When to Upgrade to Nodus Fabric", text, f"{rel} missing Nodus Fabric section")
            self.assertIn("## Frequently Asked Questions", text, f"{rel} missing FAQ section")

            faq_part = text.split("## Frequently Asked Questions", 1)[1]
            faq_questions = re.findall(r"^###\s+.+\?$", faq_part, flags=re.MULTILINE)
            self.assertGreaterEqual(len(faq_questions), 3, f"{rel} must contain at least 3 FAQ Q&As")

            # Verified silicon metrics & honest framing
            for metric in ("+0.08%", "32x", "cuMemGetInfo", "600 LOC", "Ampere", "Ada", "Hopper", "Blackwell"):
                self.assertIn(metric, text, f"{rel} missing verified metric/architecture {metric!r}")

    def test_zero_semicolons_in_markdown_prose_and_agent_prompts(self) -> None:
        checked_files = list(EXPECTED_MIGRATE_DOCS) + [
            "llms.txt",
            "AGENTS.md",
            "README.md",
            "ROADMAP.md",
            "CONTRIBUTING.md",
            "FRONTIER_ROADMAP.md",
            "docs/cli.md",
        ]
        for rel in checked_files:
            text = (ROOT / rel).read_text(encoding="utf-8")
            violations = find_markdown_prose_semicolons(text)
            self.assertEqual(
                violations,
                [],
                f"Prose semicolon violation(s) in {rel}: {violations}",
            )

    def test_internal_markdown_links_resolve_and_root_docs_wired(self) -> None:
        checked_files = list(EXPECTED_MIGRATE_DOCS) + [
            "llms.txt",
            "AGENTS.md",
            "README.md",
            "ROADMAP.md",
            "CONTRIBUTING.md",
            "FRONTIER_ROADMAP.md",
            "docs/cli.md",
        ]
        for rel in checked_files:
            src_path = ROOT / rel
            text = src_path.read_text(encoding="utf-8")
            for raw_target in MD_LINK_RE.findall(text):
                target = raw_target.strip().split()[0]
                if target.startswith(("http://", "https://", "mailto:", "#")):
                    continue
                rel_part = target.split("#", 1)[0]
                if not rel_part:
                    continue
                resolved = (src_path.parent / rel_part).resolve()
                self.assertTrue(
                    resolved.exists(),
                    f"Broken relative markdown link {raw_target!r} in {rel} -> {resolved}",
                )

        for root_doc in ("llms.txt", "AGENTS.md", "README.md"):
            content = (ROOT / root_doc).read_text(encoding="utf-8")
            self.assertIn("docs/migrate/README.md", content, f"{root_doc} must link docs/migrate/README.md")
            self.assertIn("https://vgpu.nodus-compute.ai/guides", content, f"{root_doc} must link /guides")
            self.assertIn("https://vgpu.nodus-compute.ai/llms-full.txt", content, f"{root_doc} must link /llms-full.txt")
            self.assertIn("security-audit", content, f"{root_doc} must reference open-vgpu security-audit")

    def test_ui_guides_mjs_slugs_schemas_brand_tokens_and_zero_prose_semicolons(self) -> None:
        ui_guides_path = ROOT / "web" / "vgpu-site" / "src" / "ui_guides.mjs"
        self.assertTrue(ui_guides_path.is_file(), "missing web/vgpu-site/src/ui_guides.mjs")
        src = ui_guides_path.read_text(encoding="utf-8")

        ok, msg = check_js_balanced_delimiters(src)
        self.assertTrue(ok, f"ui_guides.mjs delimiter error: {msg}")

        # Required exports
        for export_name in (
            "export const GUIDES",
            "export function renderGuidesIndexHTML",
            "export function renderGuideDetailHTML",
            "export function renderRobotsTxt",
            "export function renderSitemapXml",
            "export function renderLlmsTxt",
            "export function renderLlmsFullTxt",
        ):
            self.assertIn(export_name, src, f"ui_guides.mjs missing {export_name}")

        # Verify all 8 required slugs and matching repoDocPath files
        found_slugs = re.findall(r'slug:\s*"([^"]+)"', src)
        self.assertEqual(tuple(found_slugs), EXPECTED_GUIDE_SLUGS)

        found_repo_paths = re.findall(r'repoDocPath:\s*"([^"]+)"', src)
        self.assertEqual(len(found_repo_paths), 8)
        for rp in found_repo_paths:
            self.assertTrue((ROOT / rp).is_file(), f"ui_guides.mjs repoDocPath does not exist: {rp}")

        # Verify canonical nodus-landing CSS custom properties & zero external CDN assets
        for token in NODUS_LANDING_TOKENS:
            self.assertIn(token, src, f"ui_guides.mjs missing Nodus landing token {token!r}")
        self.assertIsNone(re.search(r'<script[^>]+src=["\']https?://', src, re.I))
        self.assertIsNone(re.search(r'<link[^>]+href=["\']https?://', src, re.I))

        # Semantic HTML5 & JSON-LD Schema.org types
        for tag in ("<header", "<nav", "<main", "<article", "<aside", "<table", "<footer"):
            self.assertIn(tag, src, f"ui_guides.mjs missing semantic HTML5 tag {tag}")
        for schema_type in ("TechArticle", "HowTo", "FAQPage", "BreadcrumbList", "CollectionPage", "ItemList"):
            self.assertIn(f'"@type": "{schema_type}"', src, f"ui_guides.mjs missing JSON-LD {schema_type}")

        # Balanced <script> and <style> tags in HTML templates
        self.assertEqual(len(re.findall(r"<script\b", src)), len(re.findall(r"</script>", src)))
        self.assertEqual(len(re.findall(r"<style\b", src)), len(re.findall(r"</style>", src)))

        # Verify robots.txt crawlers and admin disallow
        for bot in (
            "OAI-SearchBot",
            "GPTBot",
            "ChatGPT-User",
            "PerplexityBot",
            "ClaudeBot",
            "anthropic-ai",
            "Google-Extended",
            "Googlebot",
            "Bingbot",
        ):
            self.assertIn(f'"{bot}"', src, f"renderRobotsTxt missing {bot}")
        self.assertIn("Disallow: /api/v1/telemetry/admin", src)
        self.assertIn("Sitemap: ${SITE_ORIGIN}/sitemap.xml", src)

        # Verify prose fields inside GUIDES have ZERO semicolons
        prose_field_patterns = (
            r'title:\s*"([^"]+)"',
            r'shortTitle:\s*"([^"]+)"',
            r'category:\s*"([^"]+)"',
            r'badge:\s*"([^"]+)"',
            r'metaDescription:\s*\n?\s*"([^"]+)"',
            r'tldr:\s*\n?\s*"([^"]+)"',
            r'fabricNote:\s*\n?\s*"([^"]+)"',
            r'name:\s*"([^"]+)"',
            r'text:\s*"([^"]+)"',
            r'q:\s*"([^"]+)"',
            r'a:\s*"([^"]+)"',
            r'beforeLabel:\s*"([^"]+)"',
            r'afterLabel:\s*"([^"]+)"',
        )
        for pat in prose_field_patterns:
            matches = re.findall(pat, src)
            self.assertGreater(len(matches), 0, f"pattern {pat} matched 0 prose fields")
            for val in matches:
                self.assertNotIn(";", val, f"Prose semicolon found in ui_guides.mjs string: {val!r}")

    def test_worker_routes_landing_nav_tests_and_wrangler_observability(self) -> None:
        for rel_js in (
            "web/vgpu-site/src/worker.mjs",
            "web/vgpu-site/src/ui_assets.mjs",
            "web/vgpu-site/src/ui_landing.mjs",
            "web/vgpu-site/src/ui_fleet.mjs",
            "web/vgpu-site/tests/worker.test.mjs",
        ):
            js_text = (ROOT / rel_js).read_text(encoding="utf-8")
            ok, msg = check_js_balanced_delimiters(js_text)
            self.assertTrue(ok, f"{rel_js} delimiter error: {msg}")

        worker_src = (ROOT / "web/vgpu-site/src/worker.mjs").read_text(encoding="utf-8")
        for route in (
            'pathname === "/guides"',
            'pathname.startsWith("/guides/")',
            'pathname === "/robots.txt"',
            'pathname === "/sitemap.xml"',
            'pathname === "/llms.txt"',
            'pathname === "/llms-full.txt"',
            'pathname === "/marks/nodus.svg"',
            'pathname.startsWith("/fonts/")',
        ):
            self.assertIn(route, worker_src, f"worker.mjs missing route check {route}")

        landing_src = (ROOT / "web/vgpu-site/src/ui_landing.mjs").read_text(encoding="utf-8")
        guides_src = (ROOT / "web/vgpu-site/src/ui_guides.mjs").read_text(encoding="utf-8")
        fleet_src = (ROOT / "web/vgpu-site/src/ui_fleet.mjs").read_text(encoding="utf-8")
        for token in NODUS_LANDING_TOKENS:
            self.assertIn(token, landing_src, f"ui_landing.mjs missing Nodus landing token {token!r}")
            self.assertIn(token, fleet_src, f"ui_fleet.mjs missing Nodus landing token {token!r}")
        for token in NODUS_CONSOLE_TOKENS:
            self.assertIn(token, fleet_src, f"ui_fleet.mjs missing Nodus console token {token!r}")
        for pure_light_src in (landing_src, guides_src, fleet_src):
            self.assertNotIn('content="dark"', pure_light_src)
            self.assertNotIn('data-theme="dark"', pure_light_src)
            self.assertNotIn("prefers-color-scheme: dark", pure_light_src)
        self.assertGreaterEqual(
            landing_src.count('href="/guides">Migration Guides</a>'),
            2,
            "ui_landing.mjs must link /guides in both topbar and footer",
        )

        wrangler_path = ROOT / "web/vgpu-site/wrangler.toml"
        wrangler_raw = wrangler_path.read_text(encoding="utf-8")
        if tomllib is not None:
            cfg = tomllib.loads(wrangler_raw)
            self.assertIs(cfg.get("observability", {}).get("enabled"), True)
            self.assertIs(cfg.get("observability", {}).get("traces", {}).get("enabled"), True)
        else:
            self.assertIn("[observability]", wrangler_raw)
            self.assertIn("[observability.traces]", wrangler_raw)

    def test_rendered_outputs_via_jsc_when_available(self) -> None:
        jsc_bin = Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc")
        if not jsc_bin.is_file():
            return
        ui_guides_path_str = str((ROOT / "web/vgpu-site/src/ui_guides.mjs").resolve())
        harness = f"""
import {{
  GUIDES,
  renderGuidesIndexHTML,
  renderGuideDetailHTML,
  renderRobotsTxt,
  renderSitemapXml,
  renderLlmsTxt,
  renderLlmsFullTxt,
}} from {json.dumps(ui_guides_path_str)};

const payload = {{
  slugs: GUIDES.map((g) => g.slug),
  indexHtml: renderGuidesIndexHTML(),
  details: Object.fromEntries(GUIDES.map((g) => [g.slug, renderGuideDetailHTML(g.slug)])),
  missing: renderGuideDetailHTML("unknown-guide-slug"),
  robots: renderRobotsTxt(),
  sitemap: renderSitemapXml(),
  llms: renderLlmsTxt(),
  llmsFull: renderLlmsFullTxt(),
}};
print(JSON.stringify(payload));
"""
        with tempfile.NamedTemporaryFile("w", suffix=".mjs", delete=False, encoding="utf-8") as tmp:
            tmp.write(harness)
            tmp_path = Path(tmp.name)
        try:
            proc = subprocess.run(
                [str(jsc_bin), "-m", str(tmp_path)],
                check=True,
                capture_output=True,
                text=True,
            )
        finally:
            tmp_path.unlink(missing_ok=True)

        rendered = json.loads(proc.stdout)
        self.assertEqual(tuple(rendered["slugs"]), EXPECTED_GUIDE_SLUGS)
        self.assertIsNone(rendered["missing"])

        # Validate rendered XML sitemap with stdlib ElementTree XML parser
        xml_root = ET.fromstring(rendered["sitemap"])
        locs = [el.text for el in xml_root.findall("{http://www.sitemaps.org/schemas/sitemap/0.9}url/{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
        for expected_url in (
            "https://vgpu.nodus-compute.ai/",
            "https://vgpu.nodus-compute.ai/guides",
            "https://vgpu.nodus-compute.ai/fleet",
            "https://vgpu.nodus-compute.ai/telemetry",
            "https://vgpu.nodus-compute.ai/llms.txt",
            "https://vgpu.nodus-compute.ai/llms-full.txt",
            *(f"https://vgpu.nodus-compute.ai/guides/{s}" for s in EXPECTED_GUIDE_SLUGS),
        ):
            self.assertIn(expected_url, locs)

        # Validate rendered llms.txt and llms-full.txt have ZERO prose semicolons
        self.assertEqual(find_markdown_prose_semicolons(rendered["llms"]), [])
        self.assertEqual(find_markdown_prose_semicolons(rendered["llmsFull"]), [])

        # Validate rendered JSON-LD blocks on /guides and all 8 /guides/:slug pages
        ld_re = re.compile(r'<script type="application/ld\+json">([\s\S]*?)</script>')
        idx_ld_matches = ld_re.findall(rendered["indexHtml"])
        self.assertEqual(len(idx_ld_matches), 1)
        json.loads(idx_ld_matches[0])

        for slug, html in rendered["details"].items():
            matches = ld_re.findall(html)
            self.assertEqual(len(matches), 1, f"expected 1 JSON-LD script in {slug}")
            parsed = json.loads(matches[0])
            types = {node.get("@type") for node in parsed.get("@graph", [])}
            self.assertTrue({"TechArticle", "HowTo", "FAQPage", "BreadcrumbList"}.issubset(types))


if __name__ == "__main__":
    unittest.main()
