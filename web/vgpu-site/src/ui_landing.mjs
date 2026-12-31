// GET / — Production landing page & framed live GPU slicer preview for https://vgpu.nodus-compute.ai
// Direction A — Airy Platform: pure light-only (#FAFAFA canvas, #FFFFFF bordered cards, #18181B monochrome hierarchy),
// self-hosted variable WOFF2 fonts, zero dark bars or footers, zero purple fills, and zero external CDNs.

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

export function renderLandingHTML(publicStats = {}, nonce = "") {
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";
  const stats = {
    human_installs_total: safeInt(publicStats.human_installs_total, 0),
    active_installs_7d: safeInt(publicStats.active_installs_7d, 0),
    physical_gpus_7d: safeInt(publicStats.physical_gpus_7d, 0),
    active_slices_7d: safeInt(publicStats.active_slices_7d, 0),
    install_sh_downloads: safeInt(publicStats.install_sh_downloads, 0),
    fleets_registered: safeInt(publicStats.fleets_registered, 0),
  };
  const embeddedStatsJson = JSON.stringify(stats).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
  <link rel="icon" href="/marks/nodus.svg">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#fafafa">
  <meta name="description" content="open-vgpu by Nodus Compute — Exact fractional NVIDIA GPUs without OOMs or driver forks. Run several PyTorch, vLLM, SGLang, and Kubernetes AI workloads on one GPU.">
  <title>open-vgpu — Nodus Compute</title>
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/instrument-sans.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/inter.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/jetbrains-mono.woff2">
  <style>
@font-face {
  font-family: Instrument;
  src: url("/fonts/instrument-sans.woff2") format("woff2");
  font-style: normal;
  font-weight: 400 700;
  font-display: swap;
}
@font-face {
  font-family: "Inter Variable";
  src: url("/fonts/inter.woff2") format("woff2-variations"),
       url("/fonts/inter.woff2") format("woff2");
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
}
@font-face {
  font-family: "JetBrains Mono Variable";
  src: url("/fonts/jetbrains-mono.woff2") format("woff2-variations"),
       url("/fonts/jetbrains-mono.woff2") format("woff2");
  font-style: normal;
  font-weight: 100 800;
  font-display: swap;
}
:root {
  color-scheme: light;
  --surface: #fafafa;
  --surface-lowest: #ffffff;
  --surface-low: #f4f4f5;
  --surface-mid: #ececee;
  --ink: #18181b;
  --secondary: #3f3f46;
  --muted: #52525b;
  --subtle: #71717a;
  --line: #e4e4e7;
  --status-online: #15803d;
  --status-online-bg: #f0fdf4;
  --status-cordoned: #b45309;
  --status-cordoned-bg: #fffbeb;
  --status-error: #b91c1c;
  --status-error-bg: #fef2f2;
  --vram-0: #27272a;
  --vram-1: #71717a;
  --vram-2: #a1a1aa;
  --vram-3: #d4d4d8;
  --vram-track: #f4f4f5;
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-xl: 16px;
  --display: Instrument, "Inter Variable", ui-sans-serif, system-ui, sans-serif;
  --face: "Inter Variable", Instrument, ui-sans-serif, system-ui, -apple-system, sans-serif;
  --mono: "JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
::selection { background: #e4e4e7; color: var(--ink); }
html { scroll-behavior: smooth; scroll-padding-top: 84px; background: var(--surface); color: var(--ink); }
body {
  margin: 0;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  font: 15px/1.55 var(--face);
  color: var(--ink);
  background: var(--surface);
  -webkit-font-smoothing: antialiased;
}
p, h1, h2, h3, figure { margin: 0; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); }
p code, li code, td code {
  font-size: 0.88em;
  background: var(--surface-low);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 1px 5px;
  color: var(--ink);
}
[hidden] { display: none !important; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.tabular { font-variant-numeric: tabular-nums; }

.frame {
  max-width: 1160px;
  width: 100%;
  margin-inline: auto;
  padding-inline: 32px;
}
.skip {
  position: fixed;
  z-index: 40;
  left: 16px;
  top: -60px;
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 8px 14px;
  font-size: 13px;
}
.skip:focus { top: 10px; }

/* Pure-Light Top Navigation */
header.site-header {
  position: sticky;
  top: 0;
  z-index: 20;
  width: 100%;
  background: var(--surface-lowest);
  border-bottom: 1px solid var(--line);
}
.mast {
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  position: relative;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font: 600 16px/1.2 var(--face);
  letter-spacing: -0.015em;
  color: var(--ink);
  white-space: nowrap;
}
.nodus-mark {
  width: 24px;
  height: 15px;
  display: inline-block;
  background: var(--ink);
  -webkit-mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
  mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
}
.brand-sep { color: var(--subtle); font-weight: 400; }
.nav-group {
  display: flex;
  align-items: center;
  gap: 28px;
}
.nav-links {
  display: flex;
  align-items: center;
  gap: 24px;
  font-size: 14px;
  font-weight: 500;
  color: var(--muted);
}
.nav-links a { transition: color 100ms ease-out; }
.nav-links a:hover { color: var(--ink); }
.menu-toggle { display: none; }

/* Buttons */
.btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 38px;
  padding: 0 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--ink);
  background: var(--ink);
  color: #ffffff;
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 100ms ease-out, border-color 100ms ease-out;
}
.btn-primary:hover {
  background: var(--secondary);
  border-color: var(--secondary);
}
.btn-primary.lg {
  height: 42px;
  padding: 0 20px;
}
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--surface-lowest);
  color: var(--ink);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 100ms ease-out, border-color 100ms ease-out;
}
.btn-secondary:hover {
  background: var(--surface-low);
  border-color: #d4d4d8;
}
.btn-secondary.copied {
  background: var(--ink);
  border-color: var(--ink);
  color: #ffffff;
}

/* Main Vertical Rhythm */
main {
  flex: 1;
  padding-block: 64px 80px;
  display: flex;
  flex-direction: column;
  gap: 64px;
}

/* Centered Hero */
.hero {
  max-width: 760px;
  margin-inline: auto;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}
.hero-pill {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  border-radius: 9999px;
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  font: 500 12px/1.4 var(--mono);
  color: var(--muted);
}
.hero-pill-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--status-online);
}
.hero h1 {
  font-family: var(--display);
  font-size: clamp(34px, 4.2vw, 50px);
  font-weight: 600;
  line-height: 1.12;
  letter-spacing: -0.03em;
  color: var(--ink);
  text-wrap: balance;
}
.hero-sub {
  max-width: 660px;
  font-size: 17px;
  line-height: 1.6;
  color: var(--muted);
  text-wrap: pretty;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding-top: 6px;
}
.install-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  max-width: 100%;
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  border-radius: 9999px;
  padding: 5px 6px 5px 16px;
}
.install-pill code {
  font-size: 13px;
  font-weight: 500;
  color: var(--ink);
  white-space: nowrap;
  overflow-x: auto;
  user-select: all;
}
.pill-copy-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border-radius: 9999px;
  border: 0;
  background: var(--surface-low);
  color: var(--muted);
  font: 500 12px/1 var(--mono);
  transition: background 100ms ease-out, color 100ms ease-out;
}
.pill-copy-btn:hover {
  background: var(--surface-mid);
  color: var(--ink);
}
.pill-copy-btn.copied {
  background: var(--ink);
  color: #ffffff;
}

/* Quiet Progressive Disclosure Drawers */
details.disclosure-drawer {
  width: 100%;
  border-top: 1px solid var(--line);
  text-align: left;
}
details.disclosure-drawer > summary {
  padding: 12px 2px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  list-style: none;
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  color: var(--muted);
  transition: color 100ms ease-out;
}
details.disclosure-drawer > summary:hover { color: var(--ink); }
summary::-webkit-details-marker { display: none; }
details.disclosure-drawer > summary::after {
  content: "+";
  font-family: var(--mono);
  font-size: 15px;
  color: var(--subtle);
}
details[open].disclosure-drawer > summary::after { content: "−"; }
@media (prefers-reduced-motion: no-preference) {
  details::details-content {
    interpolate-size: allow-keywords;
    overflow: clip;
    transition: block-size 0.18s ease, content-visibility 0.18s ease allow-discrete;
  }
  details:not([open])::details-content { block-size: 0; }
}
.hero-cli-drawer {
  max-width: 680px;
  border-bottom: 1px solid var(--line);
  margin-top: 4px;
}
.alt-installs {
  padding: 4px 0 14px;
  display: grid;
  gap: 8px;
}
.alt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  flex-wrap: wrap;
}
.alt-label {
  font: 500 11.5px/1.2 var(--mono);
  color: var(--subtle);
  min-width: 108px;
}
.alt-code {
  flex: 1;
  font-size: 12.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}

/* Framed Light Preview of the Fleet Console & Interactive Slicer */
.preview-frame {
  width: 100%;
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  border-radius: var(--radius-xl);
  overflow: hidden;
}
.preview-chrome {
  padding: 10px 20px;
  background: var(--surface-low);
  border-bottom: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.chrome-left, .chrome-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.chrome-url {
  font: 400 12px/1.4 var(--mono);
  color: var(--muted);
}
.chrome-divider {
  width: 1px;
  height: 14px;
  background: var(--line);
  display: inline-block;
}
.hw-select {
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line);
  background: var(--surface-lowest);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--ink);
}
.mode-switch {
  display: inline-flex;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: var(--surface-mid);
  border: 1px solid var(--line);
}
.mode-btn {
  border: 0;
  background: transparent;
  padding: 4px 10px;
  border-radius: 4px;
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
  transition: background 100ms ease-out, color 100ms ease-out;
}
.mode-btn:hover { color: var(--ink); }
.mode-btn.active {
  background: var(--surface-lowest);
  color: var(--ink);
}
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border-radius: 9999px;
  background: var(--status-online-bg);
  color: var(--status-online);
  font-size: 12px;
  font-weight: 500;
}
.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  background: var(--status-online);
}

.preview-body {
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.gpu-bar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.gpu-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.gpu-mono-name {
  font: 500 13.5px/1.4 var(--mono);
  color: var(--ink);
}
.engine-pill {
  font: 500 11.5px/1.3 var(--mono);
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--surface-low);
  border: 1px solid var(--line);
  color: var(--muted);
}
.vram-summary-txt {
  font: 400 12.5px/1.4 var(--mono);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.hbm-bar-wrap {
  position: relative;
  margin-block: 2px;
}
.hbm-bar {
  height: 14px;
  width: 100%;
  border-radius: var(--radius-sm);
  background: var(--vram-track);
  overflow: hidden;
  display: flex;
  gap: 2px;
}
.hbm-seg {
  height: 100%;
  transition: width 150ms ease-out;
}
.hbm-seg.rogue-flash {
  background: var(--status-error) !important;
}
.hbm-phys-marker {
  position: absolute;
  top: -4px;
  bottom: -4px;
  width: 2px;
  background: var(--status-cordoned);
  pointer-events: none;
}
.hbm-phys-label {
  position: absolute;
  top: -18px;
  transform: translateX(-50%);
  font: 500 11px/1 var(--mono);
  color: var(--status-cordoned);
  white-space: nowrap;
}
.bar-caption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--subtle);
  flex-wrap: wrap;
}

.slices-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.slice-row {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  padding: 10px 14px;
  display: grid;
  grid-template-columns: minmax(140px, 1.2fr) minmax(90px, 1fr) auto;
  align-items: center;
  gap: 12px;
}
.slice-row.rogue-target {
  border-color: #fecaca;
  background: var(--status-error-bg);
}
.slice-id-col {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.slice-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex-shrink: 0;
}
.slice-name-txt {
  font: 500 13px/1.3 var(--mono);
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.slice-role-txt {
  font-size: 12px;
  color: var(--subtle);
}
.slice-slider-col input[type="range"] {
  width: 100%;
  accent-color: var(--ink);
  cursor: pointer;
}
.slice-val-col {
  display: flex;
  align-items: center;
  gap: 8px;
}
.gib-badge {
  font: 500 12.5px/1 var(--mono);
  min-width: 54px;
  text-align: right;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.remove-btn {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line);
  background: var(--surface-lowest);
  color: var(--subtle);
  font-size: 14px;
  line-height: 1;
}
.remove-btn:hover {
  border-color: #fca5a5;
  color: var(--status-error);
  background: var(--status-error-bg);
}

.slicer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 4px;
  flex-wrap: wrap;
}
.slicer-btns {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.oom-receipt {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--surface-low);
  border: 1px solid var(--line);
  font-size: 13.5px;
  color: var(--ink);
}

.config-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  overflow: hidden;
  margin-bottom: 4px;
}
.config-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: var(--surface-low);
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.cfg-tabs { display: flex; gap: 4px; }
.cfg-tab {
  border: 1px solid transparent;
  background: transparent;
  border-radius: var(--radius-sm);
  padding: 4px 10px;
  font: 500 12px/1.2 var(--mono);
  color: var(--muted);
}
.cfg-tab:hover { color: var(--ink); }
.cfg-tab[aria-selected="true"] {
  background: var(--surface-lowest);
  border-color: var(--line);
  color: var(--ink);
}
.config-pre {
  margin: 0;
  padding: 14px 16px;
  font: 12px/1.6 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  max-height: 240px;
  white-space: pre;
}

/* 3 Quiet Technical Proof Cards */
.proof-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
}
.proof-card {
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.proof-card h2 {
  font-family: var(--face);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: -0.01em;
  color: var(--ink);
}
.proof-card p {
  font-size: 14px;
  line-height: 1.6;
  color: var(--muted);
  text-wrap: pretty;
}

/* Clean Monochrome Comparison Section */
.section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}
.section-index {
  display: block;
  font: 500 11.5px/1.4 var(--mono);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--subtle);
  margin-bottom: 6px;
}
.section-head h2 {
  font-family: var(--display);
  font-size: clamp(24px, 2.6vw, 30px);
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: -0.025em;
  color: var(--ink);
}
.section-head p {
  max-width: 52ch;
  font-size: 14.5px;
  color: var(--muted);
}

.table-wrap {
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  overflow-x: auto;
}
table.compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
  min-width: 720px;
}
.compare-table th, .compare-table td {
  padding: 13px 18px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
  color: var(--muted);
}
.compare-table thead th {
  background: var(--surface-low);
  font: 500 12px/1.3 var(--face);
  color: var(--muted);
}
.compare-table tbody tr:last-child th,
.compare-table tbody tr:last-child td { border-bottom: 0; }
.compare-table tbody th {
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}
.compare-table tr.row-primary th,
.compare-table tr.row-primary td {
  background: var(--surface);
  color: var(--ink);
}

.roadmap-bar {
  margin-top: 16px;
  padding: 16px 20px;
  border-radius: var(--radius-lg);
  background: var(--surface-lowest);
  border: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.roadmap-copy {
  font-size: 13.5px;
  color: var(--muted);
}
.roadmap-copy strong { color: var(--ink); font-weight: 600; }
.roadmap-links {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.visually-hidden {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}

/* Minimal Pure-Light Footer */
footer.site-footer {
  width: 100%;
  background: var(--surface-lowest);
  border-top: 1px solid var(--line);
}
.foot-inner {
  padding-block: 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.foot-meta {
  font-size: 13.5px;
  color: var(--muted);
}
.foot-links {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-wrap: wrap;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--muted);
}
.foot-links a:hover { color: var(--ink); }
.foot-domain {
  font: 400 12px/1 var(--mono);
  color: var(--subtle);
}

@media (max-width: 900px) {
  .proof-grid { grid-template-columns: 1fr; gap: 16px; }
  .slices-list { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
  .frame { padding-inline: 20px; }
  main { padding-block: 44px 56px; gap: 48px; }
  .menu-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 34px;
    height: 34px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--line);
    background: var(--surface-lowest);
  }
  .menu-toggle i {
    width: 16px;
    height: 8px;
    border-block: 1.5px solid var(--ink);
  }
  .nav-links {
    display: none;
    position: absolute;
    top: 64px;
    inset-inline: 0;
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
    padding: 8px 20px 14px;
    background: var(--surface-lowest);
    border-bottom: 1px solid var(--line);
  }
  .nav-links.open { display: flex; }
  .nav-links a { padding: 8px 0; width: 100%; }
  .install-pill { border-radius: var(--radius-lg); flex-wrap: wrap; justify-content: center; padding: 10px 12px; }
  .slice-row { grid-template-columns: 1fr; gap: 8px; }
}
  </style>
</head>
<body id="top">
  <a class="skip" href="#main">Skip to content</a>

  <header class="site-header">
    <div class="frame mast">
      <a class="brand" href="/" aria-current="page" aria-label="Nodus Compute open-vgpu home">
        <span class="nodus-mark" aria-hidden="true"></span>
        <span>Nodus <span class="brand-sep">/</span> open-vgpu</span>
      </a>

      <div class="nav-group">
        <nav class="nav-links" id="navigation" aria-label="Primary navigation">
          <a href="/guides">Migration Guides</a>
          <a href="https://github.com/nodus-compute/open-vgpu/blob/main/docs/cli.md" target="_blank" rel="noreferrer">CLI</a>
          <a href="#comparison">Comparison</a>
          <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub</a>
        </nav>
        <a class="btn-primary" href="/fleet">Open Fleet Console</a>
        <button class="menu-toggle" id="mobile-menu-btn" aria-expanded="false" aria-controls="navigation" aria-label="Open navigation" type="button"><i></i></button>
      </div>
    </div>
  </header>

  <main id="main" class="frame">
    <!-- Centered Airy Hero -->
    <section class="hero" aria-labelledby="hero-heading">
      <div class="hero-pill">
        <span class="hero-pill-dot" aria-hidden="true"></span>
        <span id="live-community-stat">${stats.physical_gpus_7d > 0 ? escapeHtml(String(stats.physical_gpus_7d)) + " active community GPUs · Apache-2.0" : "Apache-2.0 · v0.4.0 · glibc 2.31+"}</span>
      </div>

      <h1 id="hero-heading">Exact fractional NVIDIA GPUs without OOMs or driver forks.</h1>

      <p class="hero-sub">
        Run several AI jobs on one NVIDIA GPU with Apache-2.0 C11 CUDA memory and SM interposition (~600 LOC, +0.08% launch overhead) for Docker, Kubernetes, vLLM, SGLang, and PyTorch.
      </p>

      <div class="hero-actions">
        <a class="btn-primary lg" href="/fleet">Open Fleet Console</a>
        <div class="install-pill" role="region" aria-label="Install open-vgpu">
          <code id="install-cmd-text">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh</code>
          <button type="button" class="pill-copy-btn" id="install-copy-btn" aria-label="Copy install command">Copy</button>
        </div>
      </div>

      <details class="disclosure-drawer hero-cli-drawer">
        <summary>Quickstart CLI, uv, and Kubernetes Helm commands</summary>
        <div class="alt-installs">
          <div class="alt-row">
            <span class="alt-label">1-Line Run</span>
            <code class="alt-code" id="quickstart-run-cmd">open-vgpu run -g 0 -m 12g --sm 50% -- python3 train.py</code>
            <button type="button" class="btn-secondary alt-copy-btn" data-copy-id="quickstart-run-cmd">Copy</button>
          </div>
          <div class="alt-row">
            <span class="alt-label">Python / uv</span>
            <code class="alt-code" id="alt-cmd-pypi">uv tool install open-vgpu &amp;&amp; open-vgpu status --table</code>
            <button type="button" class="btn-secondary alt-copy-btn" data-copy-id="alt-cmd-pypi">Copy</button>
          </div>
          <div class="alt-row">
            <span class="alt-label">OCI Helm</span>
            <code class="alt-code" id="alt-cmd-helm">helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 -n kube-system --set slicesPerGPU=8 --set webhook.enabled=true</code>
            <button type="button" class="btn-secondary alt-copy-btn" data-copy-id="alt-cmd-helm">Copy</button>
          </div>
        </div>
      </details>
    </section>

    <!-- Framed Light Preview of the Fleet Console & Interactive Slicer -->
    <section id="slicer" aria-label="Fleet Console and GPU Slice Preview">
      <div class="preview-frame">
        <div class="preview-chrome">
          <div class="chrome-left">
            <span class="chrome-url">vgpu.nodus-compute.ai/fleet</span>
            <span class="chrome-divider" aria-hidden="true"></span>
            <label for="hw-select" class="visually-hidden">Accelerator</label>
            <select id="hw-select" class="hw-select">
              <option value="h100" selected>dgx-h100-01 · H100 80 GB</option>
              <option value="a100">ampere-04 · A100 80 GB</option>
              <option value="h200">hopper-02 · H200 141 GB</option>
              <option value="rtx4090">ada-edge-01 · RTX 4090 24 GB</option>
            </select>
          </div>

          <div class="chrome-right">
            <span class="vram-summary-txt" id="slicer-vram-kpi">74 / 80 GiB packed</span>
            <span class="status-pill"><span class="status-dot" aria-hidden="true"></span>Online</span>
            <div class="mode-switch" role="group" aria-label="Memory mode">
              <button type="button" class="mode-btn active" data-mode="core">Apache-2.0 Core</button>
              <button type="button" class="mode-btn" data-mode="fabric">Nodus Fabric</button>
            </div>
          </div>
        </div>

        <div class="preview-body">
          <div class="gpu-bar-header">
            <div class="gpu-title-group">
              <span class="gpu-mono-name" id="slicer-gpu-title">dgx-h100-01 · GPU 0 (H100 80 GB)</span>
              <span class="engine-pill" id="slicer-engine-badge">Fixed cap · 80 GiB</span>
            </div>
            <span class="vram-summary-txt" id="slicer-save-kpi">4 slices · 100% SM</span>
          </div>

          <div class="hbm-bar-wrap">
            <div class="hbm-phys-label" id="hbm-phys-label" hidden>80 GiB physical card</div>
            <div class="hbm-phys-marker" id="hbm-phys-marker" hidden></div>
            <div class="hbm-bar" id="hbm-bar" role="img" aria-label="GPU VRAM allocation bar"></div>
          </div>

          <div class="bar-caption">
            <span id="hbm-caption-left">Each process sees only its assigned cuMemGetInfo slice ceiling.</span>
            <span class="tabular" style="font-family:var(--mono);font-size:12px" id="denials-counter">Contained OOM denials: 0</span>
          </div>

          <div class="slices-list" id="slices-list"></div>

          <div class="slicer-actions">
            <div class="slicer-btns">
              <button type="button" class="btn-secondary" id="add-slice-btn">+ Add slice</button>
              <button type="button" class="btn-secondary" id="sim-oom-btn">Simulate out-of-memory error</button>
            </div>
            <a class="btn-secondary" href="/fleet">Manage live nodes in Fleet Console →</a>
          </div>

          <div class="oom-receipt" id="oom-receipt" role="status" aria-live="polite" hidden></div>

          <details class="disclosure-drawer">
            <summary>Generated CLI commands &amp; Kubernetes Pod YAML</summary>
            <div class="config-card">
              <div class="config-bar">
                <div class="cfg-tabs" role="tablist" aria-label="Configuration format">
                  <button type="button" class="cfg-tab active" data-cfg="cli" role="tab" aria-selected="true">CLI commands</button>
                  <button type="button" class="cfg-tab" data-cfg="k8s" role="tab" aria-selected="false">Kubernetes YAML</button>
                </div>
                <button type="button" class="btn-secondary" id="cfg-copy-btn">Copy</button>
              </div>
              <pre class="config-pre" role="region" aria-label="Generated configuration" tabindex="0"><code id="cfg-output"></code></pre>
            </div>
          </details>
        </div>
      </div>
    </section>

    <!-- 3 Quiet Technical Proof Cards -->
    <section class="proof-grid" aria-label="Technical guarantees">
      <article class="proof-card">
        <h2>Exact cuMemGetInfo</h2>
        <p>
          Intercepts CUDA memory queries and all 24 allocation paths at runtime so PyTorch, <code>vLLM</code>, and <code>SGLang</code> size startup KV caches against the exact slice ceiling without OOMs.
        </p>
      </article>

      <article class="proof-card">
        <h2>Zero-Header C11 Shim</h2>
        <p>
          Compiles to a single ~600 LOC shared library (<code>libopenvgpu.so</code>, Ubuntu 20.04 <code>glibc 2.31+</code>) with zero CUDA SDK headers, adding +0.08% launch overhead on stock NVIDIA drivers.
        </p>
      </article>

      <article class="proof-card">
        <h2>Kubernetes &amp; DRA Ready</h2>
        <p>
          Enforce VRAM and SM duty-cycle quotas in Docker CDI, Kubernetes Device Plugin, Dynamic Resource Allocation (<code>gpu.open-vgpu.ai</code>), or drop-in <code>HAMi</code> manifests.
        </p>
      </article>
    </section>

    <!-- Clean Monochrome Ecosystem Comparison -->
    <section id="comparison" aria-labelledby="comparison-heading">
      <div class="section-head">
        <div>
          <span class="section-index">Ecosystem Comparison</span>
          <h2 id="comparison-heading">How open-vgpu fits your GPU stack</h2>
        </div>
        <p>Replace shared-fault daemons on Kubernetes, or pack multiple jobs inside cloud GPU VMs provisioned by your orchestrator.</p>
      </div>

      <div class="table-wrap" role="region" aria-labelledby="comparison-heading" tabindex="0">
        <table class="compare-table">
          <caption class="visually-hidden">Comparison across open-vgpu, Project-HAMi, NVIDIA MPS and Time-Slicing, MIG and DRA, KAI Scheduler, SkyPilot and dstack, and Nodus Fabric</caption>
          <thead>
            <tr>
              <th scope="col">Platform</th>
              <th scope="col">VRAM &amp; cuMemGetInfo</th>
              <th scope="col">SM Compute Control</th>
              <th scope="col">Fault Isolation &amp; Portability</th>
              <th scope="col">Fit</th>
            </tr>
          </thead>
          <tbody>
            <tr class="row-primary">
              <th scope="row">open-vgpu (Apache-2.0)</th>
              <td>Exact MiB cap across 24/24 CUDA doors + virtualized slice <code>cuMemGetInfo</code></td>
              <td>OSS SM duty-cycle limiter (<code>--sm</code>, <code>VGPU_SM_LIMIT</code>, <code>CUDA_DEVICE_SM_LIMIT</code>, <code>gpucores</code>)</td>
              <td>Separate CUDA contexts · ~600 LOC C11 · Ubuntu 20.04 <code>glibc 2.31+</code></td>
              <td>CLI, Docker CDI v0.6.0, K8s Device Plugin &amp; 1.32+ DRA</td>
            </tr>
            <tr>
              <th scope="row">Project-HAMi</th>
              <td>Leaks physical 80 GiB host <code>cuMemGetInfo</code> (triggers <code>vLLM</code> startup OOMs)</td>
              <td>Token-bucket core throttle (+9.6% launch overhead, 32× slower lookup)</td>
              <td>Separate CUDA contexts · ~22.7k LOC CMake + CUDA Toolkit SDK coupling</td>
              <td>Drop-in migration to <code>open-vgpu</code> with zero YAML edits</td>
            </tr>
            <tr>
              <th scope="row">NVIDIA MPS / Time-Slicing</th>
              <td>Time-slicing enforces 0 VRAM cap · MPS supports env cap only</td>
              <td>Time-slicing equal quanta · MPS static thread-% leaves lull SMs idle</td>
              <td>MPS merges clients into one shared fault domain</td>
              <td>Replace with <code>open-vgpu</code> for per-process fault boundaries</td>
            </tr>
            <tr>
              <th scope="row">MIG / DRA</th>
              <td>Hardware partitions (max 7 fixed profiles on A100, H100, and B200)</td>
              <td>Fixed hardware GPC/SM partition (not available on RTX 4090 or L40S)</td>
              <td>Hardware boundary managed via <code>open-vgpu mig</code> &amp; <code>gpu.open-vgpu.ai</code></td>
              <td>Combine hardware MIG with <code>open-vgpu</code> software slices</td>
            </tr>
            <tr>
              <th scope="row">KAI Scheduler</th>
              <td>Cluster queue scheduler without node-level CUDA memory wall</td>
              <td>Cluster fair-share queues without kernel launch pacing</td>
              <td>Standard Kubernetes PodGroups (composes with Kueue &amp; Volcano)</td>
              <td>Pair <code>KAI Scheduler</code> queues with <code>open-vgpu</code> node enforcement</td>
            </tr>
            <tr>
              <th scope="row">SkyPilot &amp; dstack</th>
              <td>Provisions cloud GPU VMs and containers (whole GPU per task by default)</td>
              <td>Cloud accelerator selection without sub-GPU SM pacing</td>
              <td>Multi-cloud VM and container orchestrator</td>
              <td>Run <code>open-vgpu run -g 0 -m 12g</code> inside <code>SkyPilot</code> or <code>dstack</code> tasks</td>
            </tr>
            <tr>
              <th scope="row">Nodus Fabric</th>
              <td>Exact slice cap + dynamic 2 MiB CUDA VMM physical page ballooning</td>
              <td>5 ns CUDA 12.8 Dual-Green-Context SM switching (<code>32 ↔ 132 SMs</code>)</td>
              <td>4-layer isolation (eBPF, <code>netns</code> firewall, <code>runsc</code>/microVMs, HBM scrub)</td>
              <td>135.6% verified VRAM (0 OOMs) &amp; cross-org multi-tenancy</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="roadmap-bar">
        <div class="roadmap-copy">
          <strong>Open roadmap &amp; 4 contributor tracks.</strong> Build with zero external Python or Rust dependencies and zero-GPU mock test suites.
        </div>
        <div class="roadmap-links">
          <a class="btn-secondary" href="https://github.com/nodus-compute/open-vgpu/blob/main/ROADMAP.md" target="_blank" rel="noreferrer">ROADMAP.md</a>
          <a class="btn-secondary" href="https://github.com/nodus-compute/open-vgpu/blob/main/CONTRIBUTING.md" target="_blank" rel="noreferrer">CONTRIBUTING.md</a>
          <a class="btn-secondary" href="/guides">Migration Playbooks</a>
        </div>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="frame foot-inner">
      <span class="foot-meta">Nodus Compute · open-vgpu · Apache-2.0 License</span>
      <nav class="foot-links" aria-label="Footer">
        <a href="/guides">Migration Guides</a>
        <a href="/fleet">Fleet Console</a>
        <a href="https://github.com/nodus-compute/open-vgpu/blob/main/docs/cli.md" target="_blank" rel="noreferrer">CLI</a>
        <a href="/telemetry">Privacy</a>
        <a href="/llms-full.txt">llms-full.txt</a>
        <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub</a>
        <span class="foot-domain">vgpu.nodus-compute.ai</span>
      </nav>
    </div>
  </footer>

<script${nonceAttr}>
(function () {
  var INITIAL_STATS = ${embeddedStatsJson};
  var PRIMARY_INSTALL_CMD = 'curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh';

  var HARDWARE = {
    h100: { id: 'h100', host: 'dgx-h100-01', name: 'H100 80 GB', memGib: 80 },
    a100: { id: 'a100', host: 'ampere-04', name: 'A100 80 GB', memGib: 80 },
    h200: { id: 'h200', host: 'hopper-02', name: 'H200 141 GB', memGib: 141 },
    rtx4090: { id: 'rtx4090', host: 'ada-edge-01', name: 'RTX 4090 24 GB', memGib: 24 }
  };

  var PALETTE = ['#27272a', '#71717a', '#a1a1aa', '#52525b', '#3f3f46', '#d4d4d8'];

  var EXTRA_WORKLOADS = [
    { name: 'SGLang DeepSeek-R1', shortName: 'SGLang', role: '30% SM · serving', cmd: 'python3 -m sglang.launch_server --model deepseek-r1-distill', gib80: 16, gib24: 4 },
    { name: 'BGE Reranker', shortName: 'Rerank', role: '15% SM · embeddings', cmd: 'python3 reranker_service.py --port 8082', gib80: 8, gib24: 2 },
    { name: 'ResNet Vision Batch', shortName: 'Vision', role: '20% SM · batch', cmd: 'python3 vision_worker.py --batch 128', gib80: 10, gib24: 3 }
  ];

  function defaultSlicesFor(hwId) {
    var small = hwId === 'rtx4090';
    return [
      { id: 's1', name: 'vLLM Qwen3-32B', shortName: 'vLLM', role: '45% SM · serving', gib: small ? 10 : 36, cmd: 'vllm serve Qwen/Qwen3-32B-AWQ --port 8000' },
      { id: 's2', name: 'GRPO RL Rollout', shortName: 'RL', role: '25% SM · training', gib: small ? 6 : 20, cmd: 'python3 grpo_rollout.py --steps 5000' },
      { id: 's3', name: 'Whisper-v3 Voice', shortName: 'Voice', role: '15% SM · speech', gib: small ? 4 : 10, cmd: 'python3 whisper_stream.py --port 8081' },
      { id: 's4', name: 'PyTorch Dev Sandbox', shortName: 'Dev', role: '15% SM · notebook', gib: small ? 3 : 8, cmd: 'jupyter lab --no-browser --port 8888' }
    ];
  }

  var state = {
    hw: 'h100',
    mode: 'core',
    cfgTab: 'cli',
    slices: defaultSlicesFor('h100'),
    nextId: 5,
    extraIdx: 0,
    oomCount: 0,
    rogueSliceId: null
  };

  function byId(id) { return document.getElementById(id); }

  var menuBtn = byId('mobile-menu-btn');
  var navEl = byId('navigation');
  if (menuBtn && navEl) {
    menuBtn.addEventListener('click', function () {
      var open = navEl.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }

  function copyText(text, btn, defaultLabel) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
    btn.textContent = 'Copied';
    btn.classList.add('copied');
    setTimeout(function () {
      btn.textContent = defaultLabel;
      btn.classList.remove('copied');
    }, 1400);
  }

  byId('install-copy-btn').addEventListener('click', function () {
    copyText(PRIMARY_INSTALL_CMD, this, 'Copy');
  });

  var altCopyBtns = document.querySelectorAll('.alt-copy-btn');
  for (var a = 0; a < altCopyBtns.length; a++) {
    altCopyBtns[a].addEventListener('click', function () {
      var targetId = this.getAttribute('data-copy-id');
      var el = targetId ? byId(targetId) : null;
      if (el) copyText(el.textContent || '', this, 'Copy');
    });
  }

  function getCeilingGib() {
    var hw = HARDWARE[state.hw];
    return state.mode === 'fabric' ? Math.round(hw.memGib * 1.356) : hw.memGib;
  }

  function clampSlicesToCeiling() {
    var ceiling = getCeilingGib();
    var total = 0;
    for (var i = 0; i < state.slices.length; i++) {
      state.slices[i].gib = Math.max(1, Math.min(ceiling, Math.round(state.slices[i].gib)));
      total += state.slices[i].gib;
    }
    if (total > ceiling && state.slices.length > 0) {
      var scale = ceiling / total;
      var running = 0;
      for (var k = 0; k < state.slices.length; k++) {
        var scaled = Math.max(1, Math.floor(state.slices[k].gib * scale));
        if (running + scaled > ceiling) {
          scaled = Math.max(1, ceiling - running);
        }
        state.slices[k].gib = scaled;
        running += scaled;
      }
    }
  }

  function slugify(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workload';
  }

  function buildConfigText() {
    var hw = HARDWARE[state.hw];
    var lines = [];
    var totalGib = 0;
    for (var i = 0; i < state.slices.length; i++) totalGib += state.slices[i].gib;

    if (state.cfgTab === 'cli') {
      lines.push('# ' + hw.host + ' (' + hw.name + ') — ' + state.slices.length + ' slices (' + totalGib + ' GiB assigned)');
      if (state.mode === 'fabric') {
        lines.push('open-vgpu share on --token <your-nodus-token>');
      }
      for (var c = 0; c < state.slices.length; c++) {
        var s = state.slices[c];
        lines.push('open-vgpu run -g 0 -m ' + s.gib + 'g -- ' + s.cmd);
      }
      return lines.join('\\n');
    }

    lines.push('# Kubernetes pods sharing ' + hw.name);
    for (var k = 0; k < state.slices.length; k++) {
      var sk = state.slices[k];
      if (k > 0) lines.push('---');
      lines.push('apiVersion: v1');
      lines.push('kind: Pod');
      lines.push('metadata:');
      lines.push('  name: ' + slugify(sk.name));
      lines.push('  annotations:');
      lines.push('    open-vgpu.nodus.ai/memory-mb: "' + (sk.gib * 1024) + '"');
      lines.push('spec:');
      lines.push('  containers:');
      lines.push('    - name: app');
      lines.push('      image: nvcr.io/nvidia/pytorch:25.01-py3');
      lines.push('      command: ["sh", "-c", "' + sk.cmd + '"]');
      lines.push('      resources:');
      lines.push('        limits:');
      lines.push('          open-vgpu.ai/gpu: "1"');
    }
    return lines.join('\\n');
  }

  function renderSlicer() {
    var hw = HARDWARE[state.hw];
    var ceiling = getCeilingGib();
    var totalGib = 0;
    for (var i = 0; i < state.slices.length; i++) totalGib += state.slices[i].gib;
    var freeGib = Math.max(0, ceiling - totalGib);

    byId('slicer-gpu-title').textContent = hw.host + ' · GPU 0 (' + hw.name + ')';
    var badge = byId('slicer-engine-badge');
    if (state.mode === 'fabric') {
      badge.textContent = 'Nodus Fabric · 135.6% VMM (' + ceiling + ' GiB)';
    } else {
      badge.textContent = 'Fixed cap · ' + hw.memGib + ' GiB';
    }

    byId('slicer-vram-kpi').textContent = totalGib + ' / ' + ceiling + ' GiB packed';
    byId('slicer-save-kpi').textContent = state.slices.length + ' slices · ' + freeGib + ' GiB free';

    var physMarker = byId('hbm-phys-marker');
    var physLabel = byId('hbm-phys-label');
    if (state.mode === 'fabric') {
      var pctPhys = ((hw.memGib / ceiling) * 100).toFixed(2) + '%';
      physMarker.style.left = pctPhys;
      physLabel.style.left = pctPhys;
      physLabel.textContent = hw.memGib + ' GiB physical card';
      physMarker.hidden = false;
      physLabel.hidden = false;
    } else {
      physMarker.hidden = true;
      physLabel.hidden = true;
    }

    var bar = byId('hbm-bar');
    while (bar.firstChild) bar.removeChild(bar.firstChild);
    for (var sIdx = 0; sIdx < state.slices.length; sIdx++) {
      var sl = state.slices[sIdx];
      var seg = document.createElement('div');
      seg.className = 'hbm-seg' + (state.rogueSliceId === sl.id ? ' rogue-flash' : '');
      var widthPct = Math.max(1.5, (sl.gib / ceiling) * 100);
      seg.style.width = widthPct.toFixed(2) + '%';
      seg.style.background = PALETTE[sIdx % PALETTE.length];
      seg.title = sl.name + ' · ' + sl.gib + ' GiB';
      bar.appendChild(seg);
    }

    if (state.mode === 'fabric') {
      byId('hbm-caption-left').textContent = 'Nodus Fabric pages inactive memory beyond physical capacity when peaks do not overlap.';
    } else {
      byId('hbm-caption-left').textContent = 'Each process sees only its assigned cuMemGetInfo slice ceiling.';
    }

    var list = byId('slices-list');
    while (list.firstChild) list.removeChild(list.firstChild);

    state.slices.forEach(function (slice, idx) {
      var row = document.createElement('div');
      row.className = 'slice-row' + (state.rogueSliceId === slice.id ? ' rogue-target' : '');

      var idCol = document.createElement('div');
      idCol.className = 'slice-id-col';
      var dot = document.createElement('span');
      dot.className = 'slice-dot';
      dot.style.background = PALETTE[idx % PALETTE.length];
      var textWrap = document.createElement('div');
      textWrap.style.minWidth = '0';
      var nameEl = document.createElement('div');
      nameEl.className = 'slice-name-txt';
      nameEl.textContent = slice.name;
      var roleEl = document.createElement('div');
      roleEl.className = 'slice-role-txt';
      roleEl.textContent = slice.role;
      textWrap.appendChild(nameEl);
      textWrap.appendChild(roleEl);
      idCol.appendChild(dot);
      idCol.appendChild(textWrap);

      var sliderCol = document.createElement('div');
      sliderCol.className = 'slice-slider-col';
      var range = document.createElement('input');
      range.type = 'range';
      range.min = '1';
      range.max = String(Math.max(4, ceiling - Math.max(0, state.slices.length - 1)));
      range.value = String(slice.gib);
      range.setAttribute('aria-label', slice.name + ' memory limit in GiB');
      range.addEventListener('input', function () {
        var desired = parseInt(this.value, 10) || 1;
        var others = 0;
        for (var m = 0; m < state.slices.length; m++) {
          if (state.slices[m].id !== slice.id) others += state.slices[m].gib;
        }
        var maxAllowed = Math.max(1, getCeilingGib() - others);
        slice.gib = Math.min(desired, maxAllowed);
        renderSlicer();
      });
      sliderCol.appendChild(range);

      var valCol = document.createElement('div');
      valCol.className = 'slice-val-col';
      var gibBadge = document.createElement('span');
      gibBadge.className = 'gib-badge';
      gibBadge.textContent = slice.gib + ' GiB';
      valCol.appendChild(gibBadge);

      if (state.slices.length > 1) {
        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'remove-btn';
        delBtn.textContent = '×';
        delBtn.setAttribute('aria-label', 'Remove ' + slice.name);
        delBtn.addEventListener('click', function () {
          if (state.slices.length <= 1) return;
          state.slices = state.slices.filter(function (x) { return x.id !== slice.id; });
          renderSlicer();
        });
        valCol.appendChild(delBtn);
      }

      row.appendChild(idCol);
      row.appendChild(sliderCol);
      row.appendChild(valCol);
      list.appendChild(row);
    });

    byId('cfg-output').textContent = buildConfigText();
  }

  var hwSelect = byId('hw-select');
  hwSelect.addEventListener('change', function () {
    var nextHw = this.value;
    if (!HARDWARE[nextHw]) return;
    var prevSmall = state.hw === 'rtx4090';
    var nextSmall = nextHw === 'rtx4090';
    state.hw = nextHw;
    if (prevSmall !== nextSmall) {
      state.slices = defaultSlicesFor(nextHw);
    } else {
      clampSlicesToCeiling();
    }
    byId('oom-receipt').hidden = true;
    state.rogueSliceId = null;
    renderSlicer();
  });

  var modeBtns = document.querySelectorAll('.mode-btn');
  for (var m = 0; m < modeBtns.length; m++) {
    modeBtns[m].addEventListener('click', function () {
      var nextMode = this.getAttribute('data-mode');
      state.mode = nextMode === 'fabric' ? 'fabric' : 'core';
      for (var j = 0; j < modeBtns.length; j++) {
        modeBtns[j].classList.toggle('active', modeBtns[j].getAttribute('data-mode') === state.mode);
      }
      clampSlicesToCeiling();
      renderSlicer();
    });
  }

  var cfgBtns = document.querySelectorAll('.cfg-tab');
  for (var c = 0; c < cfgBtns.length; c++) {
    cfgBtns[c].addEventListener('click', function () {
      state.cfgTab = this.getAttribute('data-cfg') || 'cli';
      for (var j = 0; j < cfgBtns.length; j++) {
        var active = cfgBtns[j].getAttribute('data-cfg') === state.cfgTab;
        cfgBtns[j].classList.toggle('active', active);
        cfgBtns[j].setAttribute('aria-selected', active ? 'true' : 'false');
      }
      byId('cfg-output').textContent = buildConfigText();
    });
  }

  byId('cfg-copy-btn').addEventListener('click', function () {
    copyText(byId('cfg-output').textContent, this, 'Copy');
  });

  byId('add-slice-btn').addEventListener('click', function () {
    if (state.slices.length >= 6) return;
    var ceiling = getCeilingGib();
    var used = 0;
    for (var i = 0; i < state.slices.length; i++) used += state.slices[i].gib;
    var free = ceiling - used;
    if (free < 1) {
      var largest = state.slices[0];
      for (var k = 1; k < state.slices.length; k++) {
        if (state.slices[k].gib > largest.gib) largest = state.slices[k];
      }
      if (largest && largest.gib > 2) {
        largest.gib -= 2;
        free = 2;
      } else {
        return;
      }
    }
    var tmpl = EXTRA_WORKLOADS[state.extraIdx % EXTRA_WORKLOADS.length];
    state.extraIdx += 1;
    var targetGib = state.hw === 'rtx4090' ? tmpl.gib24 : tmpl.gib80;
    state.slices.push({
      id: 's' + (state.nextId++),
      name: tmpl.name,
      shortName: tmpl.shortName,
      role: tmpl.role,
      gib: Math.max(1, Math.min(free, targetGib)),
      cmd: tmpl.cmd
    });
    renderSlicer();
  });

  byId('sim-oom-btn').addEventListener('click', function () {
    if (state.slices.length === 0) return;
    var rogue = state.slices[state.slices.length - 1];
    var otherCount = state.slices.length - 1;
    state.oomCount += 1;
    state.rogueSliceId = rogue.id;
    byId('denials-counter').textContent = 'Contained OOM denials: ' + state.oomCount;

    var receipt = byId('oom-receipt');
    while (receipt.firstChild) receipt.removeChild(receipt.firstChild);
    var strong = document.createElement('strong');
    strong.textContent = 'CUDA_ERROR_OUT_OF_MEMORY contained: ';
    receipt.appendChild(strong);
    var msg = '"' + rogue.name + '" exceeded its ' + rogue.gib +
      ' GiB slice fence and received a clean OOM return. ' +
      (otherCount > 0
        ? 'The other ' + otherCount + (otherCount === 1 ? ' slice' : ' slices') + ' on GPU 0 continued uninterrupted.'
        : 'GPU 0 stayed healthy with zero driver resets.');
    receipt.appendChild(document.createTextNode(msg));
    receipt.hidden = false;

    renderSlicer();
    setTimeout(function () {
      state.rogueSliceId = null;
      renderSlicer();
    }, 1600);
  });

  if (!INITIAL_STATS.physical_gpus_7d) {
    fetch('/api/v1/telemetry/public').then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (d) {
      if (d && d.ok && d.physical_gpus_7d > 0 && byId('live-community-stat')) {
        byId('live-community-stat').textContent = d.physical_gpus_7d + ' active community GPUs · Apache-2.0';
      }
    }).catch(function () {});
  }

  renderSlicer();
})();
</script>
</body>
</html>`;
}
