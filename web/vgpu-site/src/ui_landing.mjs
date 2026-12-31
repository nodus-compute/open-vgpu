// GET / — Production landing page & Interactive GPU Memory Slicer for https://vgpu.nodus-compute.ai
// Canonical nodus-compute-hub (nodus-compute.ai) light-first design system: self-hosted Instrument & JetBrains Mono, sharp 0px geometry, zero external CDNs.

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function renderLandingHTML(publicStatsOrNonce = {}, maybeNonce = "") {
  const isStringFirst = typeof publicStatsOrNonce === "string";
  const nonce = isStringFirst ? publicStatsOrNonce : maybeNonce;
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";

  return `<!doctype html>
<html lang="en">
<head>
  <link rel="icon" href="/marks/nodus.svg">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#fbfafa">
  <meta name="description" content="open-vgpu by Nodus Compute — Exact fractional NVIDIA GPUs without OOMs or driver forks. Hard per-process VRAM and SM limits in 600 lines of zero-header C11.">
  <title>open-vgpu — Exact fractional NVIDIA GPUs without OOMs or driver forks</title>
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/instrument-sans.woff2">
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
  font-family: "JetBrains Mono Variable";
  src: url("/fonts/jetbrains-mono.woff2") format("woff2-variations"),
       url("/fonts/jetbrains-mono.woff2") format("woff2");
  font-style: normal;
  font-weight: 100 800;
  font-display: swap;
}
:root {
  color-scheme: light;
  --ink: #211c29;
  --purple: #654a7d;
  --active: var(--purple);
  --lav: #b9a0cf;
  --tint: #e8dbf0;
  --pick: #eae4f6;
  --white: #fbfafa;
  --wash: #fcfbfd;
  --line: #dfdae2;
  --quiet: #625b69;
  --face: Instrument, Arial, sans-serif;
  --mono: "JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
::selection { background: var(--tint); color: var(--ink); }
html { scroll-behavior: smooth; scroll-padding-top: 92px; background: var(--white); color: var(--ink); }
body {
  margin: 0;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  font: 16px/1.45 var(--face);
  color: var(--ink);
  background: var(--white);
  -webkit-font-smoothing: antialiased;
}
main { flex: 1; }
p, h1, h2, h3, figure { margin: 0; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; border-radius: 0; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); font-variant-numeric: tabular-nums; }
p code, li code, td code {
  font-size: 0.88em;
  background: #f2eef6;
  border: 1px solid var(--line);
  padding: 1px 5px;
  color: var(--ink);
}
[hidden] { display: none !important; }
:focus-visible { outline: 3px solid #8462c0; outline-offset: 3px; }

.frame {
  max-width: 1248px;
  margin-inline: auto;
  width: calc(100% - clamp(40px, 12vw, 190px));
}
.skip {
  position: fixed;
  z-index: 30;
  left: 15px;
  top: -60px;
  background: #fff;
  border: 1px solid var(--line);
  padding: 8px 14px;
}
.skip:focus { top: 8px; }

/* Nodus 72px sticky masthead */
header {
  background: var(--white);
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid var(--line);
}
.mast, .mast nav, .tools, .brand, .action, .menu { display: flex; align-items: center; }
.mast { min-height: 72px; gap: clamp(14px, 2.25vw, 36px); position: relative; }
.mast .brand { margin-right: auto; }
.brand {
  gap: 8px;
  font: 640 21px/1 var(--face);
  letter-spacing: -0.065em;
  white-space: nowrap;
}
.brand-sub {
  font: 500 13px/1 var(--mono);
  letter-spacing: -0.01em;
  color: var(--quiet);
  margin-left: 2px;
}
.nodus {
  width: 33px;
  height: 19px;
  display: inline-block;
  background: currentColor;
  -webkit-mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
  mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
}
.mast nav { gap: inherit; font-size: 14px; }
.mast nav a:hover, .foot nav a:hover {
  text-decoration: underline;
  text-underline-offset: 4px;
}
.tools { display: contents; }
.action {
  width: max-content;
  justify-content: center;
  min-height: 45px;
  padding: 11px 21px;
  background: var(--active);
  color: #fff;
  font-weight: 580;
  font-size: 15px;
  border: 1px solid transparent;
  border-radius: 0;
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.action:hover { background: #4c375e; }
.action.compact { font-size: 14px; min-height: 39px; padding: 8px 17px; }
.action.secondary {
  background: #eee8f4;
  color: #4c375e;
  border-color: #d4cbd9;
}
.action.secondary:hover { background: #e5dceb; }
.menu { display: none; }

/* Display typography */
h1, h2, h3 { font-weight: 500; letter-spacing: -0.058em; }
h1 { font-size: clamp(40px, 3.7vw, 60px); line-height: 1.0; text-wrap: balance; }
h2 { font-size: clamp(34px, 3.4vw, 52px); line-height: 1.03; text-wrap: balance; }
em { font-style: normal; color: var(--purple); }
.tag, .section-index {
  font: 500 11px/1.4 var(--mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #67536f;
}
.section-index { display: block; margin-bottom: 10px; }

/* Architectural hero band (#fcfbfd network grid surface) */
.hero-band {
  background:
    linear-gradient(to right, rgba(212, 203, 217, 0.28) 1px, transparent 1px) 0 0 / 64px 64px,
    linear-gradient(to bottom, rgba(212, 203, 217, 0.28) 1px, transparent 1px) 0 0 / 64px 64px,
    var(--wash);
  border-bottom: 1px solid var(--line);
  padding: clamp(48px, 6.4vw, 88px) 0;
}
.hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(320px, 0.92fr);
  gap: clamp(28px, 4.5vw, 64px);
  align-items: center;
}
.hero-copy h1 { margin-top: 14px; max-width: 17ch; }
.hero-sub {
  margin-top: 18px;
  max-width: 46ch;
  color: var(--quiet);
  font-size: clamp(16px, 1.18vw, 19px);
  line-height: 1.48;
}
.hero-actions {
  display: flex;
  align-items: center;
  gap: 12px 16px;
  margin-top: 26px;
  flex-wrap: wrap;
}

/* Sharp Nodus operator-panel install box */
.install-panel {
  border: 1px solid #d4cbd9;
  background: var(--wash);
}
.install-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  background: #eee8f4;
  border-bottom: 1px solid #d4cbd9;
  font: 500 11.5px/1.3 var(--mono);
  color: #4c375e;
}
.install-cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  background: #fff;
}
.install-cmd-row + .install-cmd-row {
  border-top: 1px solid #e6dfec;
}
.cmd-prompt {
  color: var(--purple);
  user-select: none;
  margin-right: 10px;
  font-weight: 600;
}
.install-code {
  flex: 1;
  font-size: 13px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}
.copy-btn {
  background: #f9f6fb;
  border: 1px solid #d0c2dc;
  min-height: 32px;
  padding: 4px 12px;
  font: 500 12px/1.2 var(--mono);
  color: #513963;
  white-space: nowrap;
  transition: background 0.15s, border-color 0.15s;
}
.copy-btn:hover { background: #e5dcec; border-color: var(--purple); }
.copy-btn.copied {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--white);
}

/* Disclosures (Nodus + / − pattern + progressive ::details-content) */
details.install-more { border-top: 1px solid #d4cbd9; background: var(--wash); }
details.disclosure-drawer {
  margin-top: 18px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: transparent;
}
details.install-more > summary,
details.disclosure-drawer > summary {
  padding: 12px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  list-style: none;
  cursor: pointer;
  font-size: 14px;
  font-weight: 520;
  color: var(--ink);
}
details.disclosure-drawer > summary { padding-inline: 0; font-size: 15px; }
summary::-webkit-details-marker { display: none; }
details.install-more > summary::after,
details.disclosure-drawer > summary::after {
  content: "+";
  color: var(--purple);
  font-family: var(--mono);
  font-size: 17px;
  line-height: 1;
}
details[open].install-more > summary::after,
details[open].disclosure-drawer > summary::after {
  content: "−";
}
details::details-content {
  interpolate-size: allow-keywords;
  overflow: clip;
  contain: layout;
}
details:not([open])::details-content { block-size: 0; }
@media (prefers-reduced-motion: no-preference) {
  details::details-content {
    transition: block-size 0.2s ease, content-visibility 0.2s ease allow-discrete;
  }
}
.alt-installs {
  padding: 2px 16px 14px;
  display: grid;
  gap: 8px;
}
.alt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  background: #fff;
  border: 1px solid var(--line);
}
.alt-code {
  flex: 1;
  font-size: 12.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}

/* Sections */
.chapter { margin-block: clamp(56px, 7vw, 104px); }
.section-head { margin-bottom: 24px; }

/* Interactive GPU Memory Slicer */
.slicer-card {
  border: 1px solid var(--line);
  background: var(--wash);
}
.slicer-top {
  display: flex;
  align-items: stretch;
  justify-content: space-between;
  gap: 16px;
  border-bottom: 1px solid var(--line);
  background: #fff;
  flex-wrap: wrap;
}
.hw-picker {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 20px;
}
.hw-picker label {
  font: 500 11px/1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--quiet);
}
.hw-select {
  background: var(--wash);
  border: 1px solid #d0c2dc;
  min-height: 36px;
  padding: 4px 12px;
  font-size: 14px;
  font-weight: 550;
  color: var(--ink);
}
.mode-group {
  display: flex;
  border-left: 1px solid var(--line);
}
.mode-btn {
  background: transparent;
  border: 0;
  border-left: 1px solid var(--line);
  padding: 14px 20px;
  font-size: 14px;
  font-weight: 550;
  color: var(--quiet);
  transition: background 0.15s, color 0.15s;
}
.mode-btn:first-child { border-left: 0; }
.mode-btn:hover { color: var(--ink); background: #f5f1f9; }
.mode-btn.active {
  background: var(--pick);
  color: var(--ink);
  box-shadow: inset 0 -3px var(--ink);
}
.mode-btn.mode-fabric.active {
  background: var(--pick);
  color: var(--purple);
  box-shadow: inset 0 -3px var(--purple);
}

.slicer-stage { padding: clamp(20px, 2.4vw, 30px); }
.bar-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.gpu-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 20px;
  font-weight: 550;
  letter-spacing: -0.035em;
  color: var(--ink);
}
.engine-pill {
  font: 500 11.5px/1.2 var(--mono);
  padding: 4px 9px;
  background: #eee8f4;
  border: 1px solid #d0c2dc;
  color: #4c375e;
}
.vram-summary-txt {
  font: 500 12.5px/1.2 var(--mono);
  color: var(--quiet);
  font-variant-numeric: tabular-nums;
}

.hbm-bar-wrap {
  position: relative;
  margin: 18px 0 10px;
}
.hbm-bar {
  min-height: 42px;
  background: #efedf3;
  border: 1px solid #cbbdd7;
  display: flex;
  overflow: hidden;
}
.hbm-seg {
  min-height: 42px;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 500 12px/1 var(--mono);
  color: #fff;
  border-right: 1px solid rgba(255, 255, 255, 0.78);
  transition: width 0.2s ease;
  overflow: hidden;
  white-space: nowrap;
  padding: 0 8px;
}
.hbm-seg.rogue-flash {
  box-shadow: inset 0 0 0 3px #a3263a;
}
.hbm-phys-marker {
  position: absolute;
  top: -5px;
  bottom: -5px;
  width: 2px;
  background: #945800;
  pointer-events: none;
}
.hbm-phys-label {
  position: absolute;
  top: -20px;
  transform: translateX(-50%);
  font: 600 11px/1 var(--mono);
  color: #945800;
  white-space: nowrap;
}
.bar-caption {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13.5px;
  color: var(--quiet);
  margin-bottom: 18px;
  flex-wrap: wrap;
}
.bar-kpi-mono {
  font: 500 12.5px/1.3 var(--mono);
  font-variant-numeric: tabular-nums;
}

.slices-list { display: grid; gap: 8px; }
.slice-row {
  background: #fff;
  border: 1px solid var(--line);
  padding: 10px 16px;
  display: grid;
  grid-template-columns: minmax(190px, 1.3fr) minmax(140px, 1.5fr) auto;
  align-items: center;
  gap: 16px;
}
.slice-row.rogue-target {
  border-color: #a3263a;
  background: #fdecea;
}
.slice-id-col {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.slice-dot {
  width: 10px;
  height: 10px;
  flex-shrink: 0;
}
.slice-name-txt {
  font-weight: 560;
  font-size: 15px;
  letter-spacing: -0.02em;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.slice-role-txt {
  font: 400 12px/1.3 var(--mono);
  color: var(--quiet);
}
.slice-slider-col input[type="range"] {
  width: 100%;
  accent-color: var(--purple);
  cursor: pointer;
}
.slice-val-col {
  display: flex;
  align-items: center;
  gap: 10px;
}
.gib-badge {
  font: 500 13px/1 var(--mono);
  min-width: 60px;
  text-align: right;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.remove-btn {
  width: 28px;
  height: 28px;
  border: 1px solid var(--line);
  background: var(--wash);
  color: var(--quiet);
  font-size: 15px;
  line-height: 1;
}
.remove-btn:hover { border-color: #a3263a; color: #a3263a; background: #fdecea; }

.slicer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  flex-wrap: wrap;
}
.slicer-btn-row { display: flex; gap: 8px; flex-wrap: wrap; }
.btn-oom {
  background: #fdecea;
  border: 1px solid #e6b3ae;
  color: #a3263a;
  min-height: 36px;
  padding: 6px 14px;
  font-size: 13.5px;
  font-weight: 560;
}
.btn-oom:hover { border-color: #a3263a; background: #fadbd7; }
.btn-subtle {
  background: #fff;
  border: 1px solid #d0c2dc;
  color: var(--ink);
  min-height: 36px;
  padding: 6px 14px;
  font-size: 13.5px;
  font-weight: 560;
}
.btn-subtle:hover { background: #eee8f4; border-color: var(--purple); }
.denials-txt {
  font: 500 12px/1 var(--mono);
  color: var(--quiet);
  font-variant-numeric: tabular-nums;
}

.oom-receipt {
  margin-top: 14px;
  padding: 12px 16px;
  background: #eee8f4;
  border-left: 3px solid var(--purple);
  font-size: 14px;
  color: var(--ink);
}
.oom-receipt strong { color: #4c375e; }

.config-card {
  background: #fff;
  border: 1px solid var(--line);
  margin-bottom: 14px;
}
.config-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: #f5f1f9;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.cfg-tabs { display: flex; gap: 6px; }
.cfg-tab {
  position: relative;
  background: transparent;
  border: 1px solid transparent;
  padding: 6px 12px;
  font: 500 12px/1.2 var(--mono);
  color: var(--quiet);
}
.cfg-tab:hover { color: var(--ink); }
.cfg-tab[aria-selected="true"] {
  background: #fff;
  border-color: #d0c2dc;
  color: var(--ink);
}
.cfg-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 -1px;
  border-bottom: 2px solid var(--purple);
}
.config-pre {
  margin: 0;
  padding: 14px 16px;
  font: 12.5px/1.6 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  max-height: 260px;
  white-space: pre;
}

/* Section 02: Nodus .managed lavender-neutral band (#efedf3) */
.managed {
  background: #efedf3;
  padding: clamp(52px, 6.4vw, 88px) 0;
  border-block: 1px solid var(--line);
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

/* Scannable stack comparison matrix */
.table-wrap {
  background: #fff;
  border: 1px solid #d4cbd9;
  overflow-x: auto;
  container-type: inline-size;
}
table.compare-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 14px;
  --col-2: "VRAM Limit";
  --col-3: "cuMemGetInfo";
  --col-4: "SM Control";
  --col-5: "Portability";
}
.compare-table th, .compare-table td {
  padding: 13px 16px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
  color: var(--quiet);
}
.compare-table thead th {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  background: #f4eff8;
  font: 500 11px/1.3 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #4c375e;
}
.compare-table tbody tr:last-child th,
.compare-table tbody tr:last-child td { border-bottom: 0; }
.compare-table tbody th {
  position: sticky;
  inset-inline-start: 0;
  z-index: 1;
  background: #fff;
  border-right: 1px solid var(--line);
  font-weight: 580;
  font-size: 15px;
  letter-spacing: -0.025em;
  color: var(--ink);
  white-space: nowrap;
}
.compare-table tr.row-highlight th,
.compare-table tr.row-highlight td {
  background: var(--pick);
  color: var(--ink);
}
.compare-table tr.row-highlight th {
  box-shadow: inset 3px 0 var(--ink);
}
@container (width < 720px) {
  table.compare-table, .compare-table thead, .compare-table tbody, .compare-table tr, .compare-table th, .compare-table td {
    display: block;
  }
  .compare-table thead { display: none; }
  .compare-table tr { border-bottom: 2px solid var(--line); }
  .compare-table tr:last-child { border-bottom: 0; }
  .compare-table tbody th {
    position: static;
    border-right: 0;
    background: #f4eff8;
  }
  .compare-table tr.row-highlight th { background: var(--pick); }
  .compare-table td { padding: 9px 16px; }
  .compare-table td::before {
    display: block;
    font: 500 10.5px/1.3 var(--mono);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #4c375e;
    margin-bottom: 2px;
  }
  .compare-table td:nth-child(2)::before { content: var(--col-2) ": "; }
  .compare-table td:nth-child(3)::before { content: var(--col-3) ": "; }
  .compare-table td:nth-child(4)::before { content: var(--col-4) ": "; }
  .compare-table td:nth-child(5)::before { content: var(--col-5) ": "; }
}

/* Single compact 1-row action bar below stack matrix */
.stack-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid #d4cbd9;
  border-top: 0;
  background: var(--wash);
}
.stack-actions a {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
  padding: 10px 16px;
  font-size: 14px;
  font-weight: 560;
  color: var(--ink);
  transition: background 0.15s, color 0.15s;
}
.stack-actions a + a {
  border-left: 1px solid #d4cbd9;
}
.stack-actions a:hover {
  background: var(--pick);
  color: #4c375e;
}

.managed details.disclosure-drawer {
  border-color: #d4cbd9;
}
.specs-grid {
  padding: 4px 0 16px;
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px 20px;
}
.spec-cell {
  background: #fff;
  border: 1px solid #d4cbd9;
  padding: 10px 12px;
  font: 500 12.5px/1.4 var(--mono);
  color: var(--ink);
}

/* Nodus dark interior footer (#25202e) */
footer {
  background: #25202e;
  color: #fff;
}
.foot {
  padding-block: clamp(36px, 4.5vw, 64px);
}
.interior-foot {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 30px;
}
.interior-foot .brand-sub { color: #d6bfe7; }
.foot-tagline {
  margin-top: 10px;
  color: #c5bccd;
  font-size: 14px;
}
.interior-foot nav {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 22px;
  font-size: 14.5px;
}
.interior-foot nav a { color: #fff; }
.interior-foot nav a:last-child { color: #d6bfe7; }

@media (max-width: 920px) {
  .hero-grid { grid-template-columns: 1fr; }
  .specs-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 860px) {
  .mast { gap: 13px; }
  .mast nav { font-size: 13px; }
  .frame { width: calc(100% - 56px); }
}
@media (max-width: 700px) {
  html { scroll-padding-top: 75px; }
  .frame { width: calc(100% - 38px); }
  .mast { min-height: 60px; gap: 14px; }
  .brand { font-size: 19px; }
  .brand .nodus { width: 27px; height: 17px; }
  .tools { display: flex; gap: 8px; }
  .action.compact { min-height: 34px; font-size: 12px; padding: 7px 11px; }
  .menu {
    display: grid;
    place-items: center;
    background: transparent;
    border: 0;
    width: 33px;
    height: 35px;
  }
  .menu i { height: 9px; width: 19px; border-block: 1px solid; }
  .mast nav {
    display: none;
    position: absolute;
    top: 100%;
    inset-inline: 0;
    flex-direction: column;
    align-items: stretch;
    gap: 0;
    background: var(--white);
    border-bottom: 1px solid var(--line);
    padding: 4px 19px 12px;
    font-size: 16px;
  }
  .mast nav.open { display: flex; }
  .mast nav a { padding: 9px 0; }
  .mode-group { width: 100%; border-left: 0; border-top: 1px solid var(--line); }
  .mode-btn { flex: 1; text-align: center; }
  .slice-row { grid-template-columns: 1fr; gap: 8px; }
  .install-cmd-row, .alt-row { flex-direction: column; align-items: stretch; }
  .stack-actions { grid-template-columns: 1fr; }
  .stack-actions a + a { border-left: 0; border-top: 1px solid #d4cbd9; }
  .specs-grid { grid-template-columns: 1fr; }
  .interior-foot { flex-direction: column; gap: 20px; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  .action { transition: none; }
}
  </style>
</head>
<body id="top">
<a class="skip" href="#main">Skip to content</a>

<header>
  <div class="frame mast">
    <a class="brand" href="/" aria-current="page" aria-label="Nodus Compute open-vgpu home">
      <i class="nodus" aria-hidden="true"></i>Nodus Compute<span class="brand-sub">/ open-vgpu</span>
    </a>
    <nav id="navigation" aria-label="Main">
      <a href="#slicer">Slicer</a>
      <a href="#comparison">Stack</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
    </nav>
    <div class="tools">
      <a class="action compact" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noopener">Star on GitHub</a>
      <button class="menu" id="mobile-menu-btn" aria-expanded="false" aria-controls="navigation" aria-label="Open navigation" type="button"><i></i></button>
    </div>
  </div>
</header>

<main id="main">
  <section class="hero-band" aria-labelledby="hero-heading">
    <div class="frame hero-grid">
      <div class="hero-copy">
        <p class="tag">Apache-2.0 · Open-Source GPU Slicing</p>
        <h1 id="hero-heading">Run several AI jobs on one NVIDIA GPU. <em>Zero OOMs.</em></h1>
        <p class="hero-sub">Hard per-process VRAM and SM limits in 600 lines of zero-header C11.</p>
        <div class="hero-actions">
          <a class="action" href="/fleet">Open Fleet Console</a>
          <a class="action secondary" href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab_quickstart.ipynb" target="_blank" rel="noopener">60s Colab Demo</a>
        </div>
      </div>

      <div class="install-panel" role="region" aria-label="Install open-vgpu">
        <div class="install-panel-head">
          <span>Quickstart · Linux &amp; CUDA</span>
          <span>libopenvgpu.so</span>
        </div>
        <div class="install-cmd-row">
          <code class="install-code"><span class="cmd-prompt">$</span><span id="install-cmd-text">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh</span></code>
          <button type="button" class="copy-btn" id="install-copy-btn">Copy</button>
        </div>
        <div class="install-cmd-row">
          <code class="install-code"><span class="cmd-prompt">$</span><span id="quickstart-run-cmd">open-vgpu run -g 0 -m 12g -- python3 train.py</span></code>
          <button type="button" class="copy-btn alt-copy-btn" data-copy-id="quickstart-run-cmd">Copy</button>
        </div>
        <details class="install-more">
          <summary>SM cap &amp; Kubernetes Helm</summary>
          <div class="alt-installs">
            <div class="alt-row">
              <code class="alt-code" id="alt-cmd-sm">open-vgpu run -g 0 -m 16g --sm 50% -- vllm serve Qwen/Qwen3-8B</code>
              <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-sm">Copy</button>
            </div>
            <div class="alt-row">
              <code class="alt-code" id="alt-cmd-helm">helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0</code>
              <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-helm">Copy</button>
            </div>
          </div>
        </details>
      </div>
    </div>
  </section>

  <!-- 01 · INTERACTIVE SLICER -->
  <section class="frame chapter" id="slicer" aria-labelledby="slicer-heading">
    <div class="section-head">
      <span class="section-index">01 · Interactive Slicer</span>
      <h2 id="slicer-heading">Pack one card. <em>Contain every spike.</em></h2>
    </div>

    <div class="slicer-card">
      <div class="slicer-top">
        <div class="hw-picker">
          <label for="hw-select">GPU</label>
          <select id="hw-select" class="hw-select">
            <option value="h100" selected>H100 80 GB</option>
            <option value="a100">A100 80 GB</option>
            <option value="h200">H200 141 GB</option>
            <option value="rtx4090">RTX 4090 24 GB</option>
          </select>
        </div>
        <div class="mode-group" role="group" aria-label="Memory mode">
          <button type="button" class="mode-btn active" data-mode="oss" aria-pressed="true">Fixed limits (Apache-2.0)</button>
          <button type="button" class="mode-btn mode-fabric" data-mode="fabric" aria-pressed="false">Nodus Fabric</button>
        </div>
      </div>

      <div class="slicer-stage">
        <div class="bar-summary">
          <div class="gpu-heading">
            <span id="slicer-gpu-title">H100 80 GB</span>
            <span class="engine-pill" id="slicer-engine-badge">Fixed cap · 80 GiB</span>
          </div>
          <div class="vram-summary-txt" id="slicer-vram-kpi">74 / 80 GiB assigned · 6 GiB free</div>
        </div>

        <div class="hbm-bar-wrap">
          <div class="hbm-phys-label" id="hbm-phys-label" hidden>80 GiB physical card</div>
          <div class="hbm-phys-marker" id="hbm-phys-marker" hidden></div>
          <div class="hbm-bar" id="hbm-bar" role="img" aria-label="GPU VRAM allocation bar"></div>
        </div>
        <div class="bar-caption">
          <span id="hbm-caption-left">Exact per-slice cuMemGetInfo ceiling.</span>
          <span class="bar-kpi-mono" id="slicer-save-kpi">4 jobs · 1 GPU</span>
        </div>

        <div class="slices-list" id="slices-list"></div>

        <div class="slicer-actions">
          <div class="slicer-btn-row">
            <button type="button" class="btn-oom" id="sim-oom-btn">Simulate out-of-memory error</button>
            <button type="button" class="btn-subtle" id="add-slice-btn">+ Add job</button>
          </div>
          <span class="denials-txt" id="denials-counter">Contained OOM denials: 0</span>
        </div>

        <div class="oom-receipt" id="oom-receipt" role="status" aria-live="polite" hidden></div>

        <details class="disclosure-drawer">
          <summary>Generated CLI commands &amp; Kubernetes YAML</summary>
          <div class="config-card">
            <div class="config-bar">
              <div class="cfg-tabs" role="tablist" aria-label="Configuration format">
                <button type="button" class="cfg-tab active" data-cfg="cli" role="tab" aria-selected="true">CLI commands</button>
                <button type="button" class="cfg-tab" data-cfg="k8s" role="tab" aria-selected="false">Kubernetes YAML</button>
              </div>
              <button type="button" class="copy-btn" id="cfg-copy-btn">Copy</button>
            </div>
            <pre class="config-pre" role="region" aria-label="Generated configuration" tabindex="0"><code id="cfg-output"></code></pre>
          </div>
        </details>
      </div>
    </div>
  </section>

  <!-- 02 · STACK COMPARISON -->
  <section class="managed" id="comparison" aria-labelledby="comparison-heading">
    <div class="frame">
      <div class="section-head">
        <span class="section-index">02 · Stack Comparison</span>
        <h2 id="comparison-heading">Built for <em>your stack.</em></h2>
      </div>

      <div class="table-wrap" role="region" aria-labelledby="comparison-heading" tabindex="0">
        <table class="compare-table">
          <caption class="visually-hidden">Stack comparison across open-vgpu, Project-HAMi, MPS and Time-Slicing, MIG and K8s DRA, KAI Scheduler, SkyPilot and dstack, and Nodus Fabric</caption>
          <thead>
            <tr>
              <th scope="col">Layer</th>
              <th scope="col">VRAM Limit</th>
              <th scope="col">cuMemGetInfo</th>
              <th scope="col">SM Control</th>
              <th scope="col">Portability</th>
            </tr>
          </thead>
          <tbody>
            <tr class="row-highlight">
              <th scope="row">open-vgpu (Apache-2.0)</th>
              <td>Hard per-slice cap</td>
              <td>Exact slice size</td>
              <td>Duty-cycle (<code>--sm</code>)</td>
              <td>~600 LOC C11 · glibc 2.31+</td>
            </tr>
            <tr>
              <th scope="row">Project-HAMi (HAMi)</th>
              <td>Hard cap (+9.6% launch)</td>
              <td>Leaks host VRAM</td>
              <td>Token-bucket (+9.6%)</td>
              <td>~22.7k LOC CMake</td>
            </tr>
            <tr>
              <th scope="row">MPS / Time-Slicing</th>
              <td>Uncapped or shared fault</td>
              <td>Physical GPU total</td>
              <td>Static MPS thread %</td>
              <td>All NVIDIA GPUs</td>
            </tr>
            <tr>
              <th scope="row">MIG / K8s DRA</th>
              <td>Fixed hardware slices</td>
              <td>Hardware slice size</td>
              <td>Fixed SM slices</td>
              <td>A100 / H100 / B200 only</td>
            </tr>
            <tr>
              <th scope="row">KAI Scheduler</th>
              <td>Cluster queue only</td>
              <td>Pairs with <code>open-vgpu</code></td>
              <td>Cluster quota</td>
              <td>Kubernetes</td>
            </tr>
            <tr>
              <th scope="row">SkyPilot &amp; dstack</th>
              <td>VM orchestrator</td>
              <td>Pairs via <code>open-vgpu run</code></td>
              <td>Pairs via <code>--sm</code></td>
              <td>Multi-cloud &amp; SSH</td>
            </tr>
            <tr>
              <th scope="row">Nodus Fabric</th>
              <td>135.6% VMM ballooning</td>
              <td>Dynamic virtual cap</td>
              <td>5 ns Green Contexts</td>
              <td>4-layer microVM</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="stack-actions">
        <a href="https://github.com/nodus-compute/open-vgpu/blob/main/ROADMAP.md" target="_blank" rel="noopener"><span>Public Roadmap</span><span>→</span></a>
        <a href="https://github.com/nodus-compute/open-vgpu/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener"><span>Contribute on GitHub</span><span>→</span></a>
        <a href="/guides"><span>8 Stack Migration Guides</span><span>→</span></a>
      </div>

      <details class="disclosure-drawer">
        <summary>Runtime specifications &amp; benchmarks</summary>
        <div class="specs-grid">
          <div class="spec-cell">+0.08% launch · 32x cuGetProcAddress</div>
          <div class="spec-cell">~600 LOC zero-header C11 · glibc 2.31+</div>
          <div class="spec-cell">CDI v0.6 · K8s 1.32+ DRA · Helm</div>
          <div class="spec-cell">Ampere · Ada · Hopper · Blackwell</div>
        </div>
      </details>
    </div>
  </section>
</main>

<footer>
  <div class="frame foot interior-foot">
    <div>
      <a class="brand" href="#top"><i class="nodus" aria-hidden="true"></i>Nodus Compute<span class="brand-sub">/ open-vgpu</span></a>
      <p class="foot-tagline">Apache-2.0 GPU virtualization core by Nodus Compute.</p>
    </div>
    <nav aria-label="Footer">
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
      <a href="/telemetry">Privacy</a>
      <a href="https://github.com/nodus-compute/open-vgpu/blob/main/ROADMAP.md" target="_blank" rel="noopener">ROADMAP.md</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noopener">GitHub</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noopener">nodus-compute.ai</a>
    </nav>
  </div>
</footer>

<script${nonceAttr}>
(function () {
  var PRIMARY_INSTALL_CMD = 'curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh';

  var HARDWARE = {
    h100: { id: 'h100', name: 'H100 80 GB', memGib: 80 },
    a100: { id: 'a100', name: 'A100 80 GB', memGib: 80 },
    h200: { id: 'h200', name: 'H200 141 GB', memGib: 141 },
    rtx4090: { id: 'rtx4090', name: 'RTX 4090 24 GB', memGib: 24 }
  };

  var PALETTE = ['#654a7d', '#211c29', '#4834bd', '#8976ab', '#2c7a1b', '#9e5a2a'];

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
    mode: 'oss',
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
      lines.push('# ' + hw.name + ' — ' + state.slices.length + ' jobs (' + totalGib + ' GiB assigned)');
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

    byId('slicer-gpu-title').textContent = hw.name;
    var badge = byId('slicer-engine-badge');
    if (state.mode === 'fabric') {
      badge.textContent = 'Nodus Fabric · 135.6% VMM (' + ceiling + ' GiB)';
      badge.style.color = '#654a7d';
      badge.style.borderColor = '#b9a0cf';
      badge.style.background = '#eae4f6';
    } else {
      badge.textContent = 'Fixed cap · ' + hw.memGib + ' GiB';
      badge.style.color = '#4c375e';
      badge.style.borderColor = '#d0c2dc';
      badge.style.background = '#eee8f4';
    }

    byId('slicer-vram-kpi').textContent = totalGib + ' / ' + ceiling + ' GiB assigned · ' + freeGib + ' GiB free';
    byId('slicer-save-kpi').textContent = state.slices.length + ' jobs · 1 GPU';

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
      var widthPct = Math.max(2, (sl.gib / ceiling) * 100);
      seg.style.width = widthPct.toFixed(2) + '%';
      seg.style.background = PALETTE[sIdx % PALETTE.length];
      seg.textContent = widthPct >= 13 ? ((sl.shortName || sl.name) + ' · ' + sl.gib + 'G') : (widthPct >= 7 ? (sl.gib + 'G') : '');
      bar.appendChild(seg);
    }

    if (state.mode === 'fabric') {
      byId('hbm-caption-left').textContent = '2 MiB CUDA VMM ballooning up to 135.6% virtual VRAM.';
    } else {
      byId('hbm-caption-left').textContent = 'Exact per-slice cuMemGetInfo ceiling.';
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
      state.mode = nextMode === 'fabric' ? 'fabric' : 'oss';
      for (var j = 0; j < modeBtns.length; j++) {
        var active = modeBtns[j].getAttribute('data-mode') === state.mode;
        modeBtns[j].classList.toggle('active', active);
        modeBtns[j].setAttribute('aria-pressed', active ? 'true' : 'false');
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
    var msg = rogue.name + ' hit its ' + rogue.gib + ' GiB cap. ' +
      (otherCount > 0
        ? 'All other ' + otherCount + (otherCount === 1 ? ' job' : ' jobs') + ' kept running.'
        : 'GPU 0 stayed healthy.');
    receipt.appendChild(document.createTextNode(msg));
    receipt.hidden = false;

    renderSlicer();
    setTimeout(function () {
      state.rogueSliceId = null;
      renderSlicer();
    }, 1600);
  });

  renderSlicer();
})();
</script>
</body>
</html>`;
}
