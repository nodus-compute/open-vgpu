// GET / — Production landing page & Interactive GPU Memory Slicer for https://vgpu.nodus-compute.ai
// Canonical nodus-compute-hub (nodus-landing) design system: self-hosted Instrument Sans, Nodus tokens, zero external CDNs.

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
  <meta name="theme-color" content="#fbfafa">
  <meta name="description" content="open-vgpu by Nodus Compute — Run several PyTorch, vLLM, SGLang, and Kubernetes AI workloads on one NVIDIA GPU with per-job memory limits and zero code changes.">
  <title>open-vgpu · Run Several AI Jobs on One NVIDIA GPU | Nodus Compute</title>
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
  --white: #fbfafa;
  --line: #dfdae2;
  --quiet: #625b69;
  --face: Instrument, Arial, sans-serif;
  --mono: "JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
::selection { background: var(--tint); color: var(--ink); }
html { scroll-behavior: smooth; scroll-padding-top: 96px; }
body {
  margin: 0;
  font: 16px/1.45 var(--face);
  color: var(--ink);
  background: var(--white);
  -webkit-font-smoothing: antialiased;
}
p, h1, h2, h3, figure { margin: 0; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); }
p code, li code, td code {
  font-size: 0.88em;
  background: #f2eef6;
  border: 1px solid var(--line);
  padding: 1px 5px;
  color: var(--ink);
}
[hidden] { display: none !important; }
:focus-visible { outline: 3px solid #8462c0; outline-offset: 4px; }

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

/* Nodus announcement strip */
.news-strip { background: var(--ink); color: var(--white); text-align: center; }
.news-link {
  display: inline-flex;
  align-items: center;
  gap: 0.65rem;
  max-width: 100%;
  min-height: 2.5rem;
  padding: 0.45rem 0.625rem;
  text-align: start;
}
.news-flag {
  flex: none;
  background: var(--tint);
  color: var(--ink);
  padding: 0.23rem 0.8rem 0.23rem 0.55rem;
  clip-path: polygon(0 0, 100% 0, calc(100% - 0.23rem) 50%, 100% 100%, 0 100%);
  font-size: 0.75rem;
  line-height: 1.1;
  font-weight: 650;
  letter-spacing: 0.025em;
}
.news-headline { font-size: 0.875rem; line-height: 1.3; font-weight: 500; }
.news-link:hover .news-headline,
.news-link:focus-visible .news-headline {
  text-decoration: underline;
  text-underline-offset: 0.2em;
}
.news-link:focus-visible { outline: 2px solid var(--lav); outline-offset: -3px; }

/* Nodus sticky masthead */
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
  transition: background 0.15s, border-color 0.15s, color 0.15s;
}
.action:hover { background: #4834bd; }
.action.compact { font-size: 14px; min-height: 39px; padding: 8px 17px; }
.action.secondary {
  background: #eee8f4;
  color: #4c375e;
  border-color: #d4cbd9;
}
.action.secondary:hover { background: #e5dceb; }
.underline {
  font-weight: 570;
  font-size: 14px;
  text-decoration: underline;
  text-underline-offset: 4px;
  text-decoration-color: var(--lav);
}
.underline:hover { color: var(--purple); text-decoration-color: currentColor; }
.menu { display: none; }

/* Display typography */
h1, h2, h3 { font-weight: 500; letter-spacing: -0.058em; }
h1 { font-size: clamp(42px, 3.8vw, 62px); line-height: 0.99; text-wrap: balance; }
h2 { font-size: clamp(36px, 3.8vw, 60px); line-height: 1.02; text-wrap: balance; }
em { font-style: normal; color: var(--purple); }
.tag, .section-index {
  font: 500 11px/1.4 var(--mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #67536f;
}
.section-index { display: block; margin-bottom: 12px; }

/* Architectural hero band (nodus-landing #fcfbfd network surface) */
.hero-band {
  background:
    linear-gradient(to right, rgba(212, 203, 217, 0.28) 1px, transparent 1px) 0 0 / 64px 64px,
    linear-gradient(to bottom, rgba(212, 203, 217, 0.28) 1px, transparent 1px) 0 0 / 64px 64px,
    #fcfbfd;
  border-bottom: 1px solid var(--line);
  padding: clamp(54px, 7vw, 96px) 0 clamp(52px, 6.5vw, 88px);
}
.hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.18fr) minmax(320px, 0.82fr);
  gap: clamp(28px, 5vw, 72px);
  align-items: center;
}
.hero-copy h1 { margin-top: 14px; max-width: 16.5ch; }
.hero-copy h1 em { display: block; margin-top: 6px; }
.hero-sub {
  margin-top: 20px;
  max-width: 50ch;
  color: var(--quiet);
  font-size: clamp(16px, 1.18vw, 19px);
  line-height: 1.5;
}
.hero-actions {
  display: flex;
  align-items: center;
  gap: 14px 20px;
  margin-top: 28px;
  flex-wrap: wrap;
}

/* Sharp Nodus operator-panel install box */
.install-panel {
  border: 1px solid #d4cbd9;
  background: #fcfbfd;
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
  padding: 16px;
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
  font-size: 13.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}
.copy-btn {
  background: #f9f6fb;
  border: 1px solid #d0c2dc;
  min-height: 34px;
  padding: 5px 13px;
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
.install-shares {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 16px;
  padding: 10px 16px;
  border-top: 1px solid #d4cbd9;
  background: #fcfbfd;
  font-size: 12.5px;
  color: var(--quiet);
}
.install-shares span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.install-shares span::before {
  content: "";
  width: 6px;
  height: 6px;
  background: #383741;
}
.install-shares .stat-dot::before { background: #8976ab; }

/* Disclosures (Nodus + / − pattern + progressive ::details-content) */
details.install-more { border-top: 1px solid #d4cbd9; background: #fcfbfd; }
details.disclosure-drawer {
  margin-top: 20px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: transparent;
}
details.install-more > summary,
details.disclosure-drawer > summary {
  padding: 14px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  list-style: none;
  cursor: pointer;
  font-size: 15px;
  font-weight: 520;
  color: var(--ink);
}
details.disclosure-drawer > summary { padding-inline: 0; font-size: 16px; }
summary::-webkit-details-marker { display: none; }
details.install-more > summary::after,
details.disclosure-drawer > summary::after {
  content: "+";
  color: var(--purple);
  font-family: var(--mono);
  font-size: 18px;
  line-height: 1;
}
details[open].install-more > summary::after,
details[open].disclosure-drawer > summary::after {
  content: "−";
}
@media (prefers-reduced-motion: no-preference) {
  details::details-content {
    interpolate-size: allow-keywords;
    overflow: clip;
    transition: block-size 0.22s ease, content-visibility 0.22s ease allow-discrete;
  }
  details:not([open])::details-content { block-size: 0; }
}
.alt-installs {
  padding: 4px 16px 16px;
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
  flex-wrap: wrap;
}
.alt-label {
  font: 500 11.5px/1.2 var(--mono);
  color: var(--quiet);
  min-width: 112px;
}
.alt-code {
  flex: 1;
  font-size: 12.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}

/* Chapters & 2-column Nodus editorial headings */
.chapter { margin-block: clamp(68px, 8.2vw, 132px); }
.heading-row, .managed-head {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: clamp(28px, 5vw, 72px);
  align-items: end;
  margin-bottom: 30px;
}
.heading-row > p, .managed-head > p {
  max-width: 49ch;
  color: var(--quiet);
  font-size: clamp(16px, 1.18vw, 19px);
  line-height: 1.5;
}

/* Interactive GPU Memory Slicer (Nodus .explorer sharp panel) */
.slicer-card {
  border: 1px solid var(--line);
  background: #fcfbfd;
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
  background: #fcfbfd;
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
  background: #eae4f6;
  color: var(--ink);
  box-shadow: inset 0 -3px var(--ink);
}
.mode-btn.mode-fabric.active {
  background: #eae4f6;
  color: #4834bd;
  box-shadow: inset 0 -3px #4834bd;
}

.slicer-stage { padding: clamp(20px, 2.6vw, 32px); }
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
  box-shadow: inset 0 0 0 3px var(--ink);
}
.hbm-phys-marker {
  position: absolute;
  top: -5px;
  bottom: -5px;
  width: 2px;
  background: #9e5a2a;
  pointer-events: none;
}
.hbm-phys-label {
  position: absolute;
  top: -20px;
  transform: translateX(-50%);
  font: 600 11px/1 var(--mono);
  color: #9e5a2a;
  white-space: nowrap;
}
.bar-caption {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 14px;
  color: var(--quiet);
  margin-bottom: 20px;
  flex-wrap: wrap;
}

.slices-list { display: grid; gap: 8px; }
.slice-row {
  background: #fff;
  border: 1px solid var(--line);
  padding: 11px 16px;
  display: grid;
  grid-template-columns: minmax(190px, 1.3fr) minmax(140px, 1.5fr) auto;
  align-items: center;
  gap: 16px;
}
.slice-row.rogue-target {
  border-color: #b3261e;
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
  background: #fcfbfd;
  color: var(--quiet);
  font-size: 15px;
  line-height: 1;
}
.remove-btn:hover { border-color: #b3261e; color: #b3261e; background: #fdecea; }

.slicer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 18px;
  flex-wrap: wrap;
}
.btn-oom {
  background: #fdecea;
  border: 1px solid #e6b3ae;
  color: #8c1d18;
  min-height: 38px;
  padding: 7px 15px;
  font-size: 13.5px;
  font-weight: 560;
}
.btn-oom:hover { border-color: #b3261e; background: #fadbd7; }
.btn-subtle {
  background: #fff;
  border: 1px solid #d0c2dc;
  color: var(--ink);
  min-height: 38px;
  padding: 7px 15px;
  font-size: 13.5px;
  font-weight: 560;
}
.btn-subtle:hover { background: #eee8f4; border-color: var(--purple); }

.oom-receipt {
  margin-top: 16px;
  padding: 13px 16px;
  background: #eee8f4;
  border-left: 3px solid var(--purple);
  font-size: 14.5px;
  color: var(--ink);
}
.oom-receipt strong { color: #4c375e; }

.config-card {
  background: #fff;
  border: 1px solid var(--line);
  margin-bottom: 16px;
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
  padding: 16px;
  font: 12.5px/1.6 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  max-height: 270px;
  white-space: pre;
}

/* Nodus .managed lavender-tinted chapter band */
.managed {
  background: #efedf3;
  padding: clamp(52px, 6.4vw, 92px) 0;
  border-block: 1px solid var(--line);
}
.managed-head h2 { font-size: clamp(32px, 3.2vw, 50px); line-height: 1.04; }
.reasons-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid #d6cadf;
  background: var(--white);
}
.reason-card {
  padding: 28px 26px;
  border-right: 1px solid #d6cadf;
}
.reason-card:last-child { border-right: 0; }
.reason-num {
  display: block;
  font: 500 11px/1 var(--mono);
  color: var(--purple);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  margin-bottom: 14px;
}
.reason-card h3 {
  font-size: 24px;
  line-height: 1.1;
  letter-spacing: -0.04em;
  margin-bottom: 10px;
}
.reason-card p {
  color: var(--quiet);
  font-size: 15.5px;
  line-height: 1.55;
}
.inline-link {
  color: var(--purple);
  text-decoration: underline;
  text-decoration-color: var(--lav);
  text-underline-offset: 3px;
}
.inline-link:hover { text-decoration-color: currentColor; }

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

/* Ecosystem comparison table (modern-web-guidance sticky + @container responsive cards) */
.table-wrap {
  background: #fff;
  border: 1px solid var(--line);
  overflow-x: auto;
  container-type: inline-size;
}
table.compare-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 14.5px;
  --col-2: "VRAM & cuMemGetInfo";
  --col-3: "SM Compute Control";
  --col-4: "Fault Isolation & Portability";
  --col-5: "Elasticity & Fit";
}
.compare-table th, .compare-table td {
  padding: 14px 18px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
  color: var(--quiet);
}
.compare-table thead th {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
  background: #f5f1f9;
  font: 500 11px/1.3 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #513963;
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
  font-size: 16px;
  letter-spacing: -0.03em;
  color: var(--ink);
  white-space: nowrap;
}
.compare-table tr.row-highlight,
.compare-table tr.row-highlight th {
  background: #f4eff8;
}
.compare-table tr.row-highlight td { color: var(--ink); }
@container (width < 760px) {
  table.compare-table, .compare-table thead, .compare-table tbody, .compare-table tr, .compare-table th, .compare-table td {
    display: block;
  }
  .compare-table thead { display: none; }
  .compare-table tr { border-bottom: 2px solid var(--line); }
  .compare-table tr:last-child { border-bottom: 0; }
  .compare-table tbody th {
    position: static;
    border-right: 0;
    background: #f5f1f9;
  }
  .compare-table tr.row-highlight th { background: #eae4f6; }
  .compare-table td { padding: 10px 16px; }
  .compare-table td::before {
    display: block;
    font: 500 10.5px/1.3 var(--mono);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #513963;
    margin-bottom: 3px;
  }
  .compare-table td:nth-child(2)::before { content: var(--col-2) ": "; }
  .compare-table td:nth-child(3)::before { content: var(--col-3) ": "; }
  .compare-table td:nth-child(4)::before { content: var(--col-4) ": "; }
  .compare-table td:nth-child(5)::before { content: var(--col-5) ": "; }
}

.roadmap-callout {
  margin-top: 22px;
  border: 1px solid #d4c8df;
  background: #fcfbfd;
  padding: clamp(20px, 2.6vw, 30px);
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 20px 32px;
  align-items: center;
}
.roadmap-callout h3 {
  font-size: clamp(24px, 2.2vw, 30px);
  line-height: 1.08;
  letter-spacing: -0.04em;
  margin: 8px 0 10px;
}
.roadmap-callout p { color: var(--quiet); font-size: 15.5px; line-height: 1.52; }
.roadmap-tracks {
  margin: 14px 0 0;
  padding-left: 18px;
  color: var(--ink);
  font-size: 14.5px;
  line-height: 1.58;
}
.roadmap-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-start;
}

.specs-body {
  padding: 4px 0 18px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 28px;
  font-size: 14.5px;
  color: var(--quiet);
}
.specs-body strong { color: var(--ink); font-weight: 580; }

/* Editions 2-column Nodus comparison */
.steps-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border: 1px solid var(--line);
  background: #fff;
}
.step-card {
  padding: clamp(24px, 3vw, 36px);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 22px;
}
.step-card + .step-card {
  border-left: 1px solid var(--line);
  background: #fcfbfd;
}
.step-card h3 {
  margin: 10px 0 10px;
  font-size: clamp(26px, 2.4vw, 34px);
  line-height: 1.06;
  letter-spacing: -0.045em;
}
.step-card p { color: var(--quiet); font-size: 16px; margin-bottom: 14px; }
.step-card ul { margin: 0; padding-left: 18px; color: var(--ink); font-size: 15px; line-height: 1.6; }
.step-card li + li { margin-top: 6px; }
.mini-cmd {
  padding: 10px 14px;
  margin-bottom: 14px;
  background: #f5f1f9;
  border: 1px solid #d4c8df;
  font-size: 12.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}

/* Nodus dark interior footer (#25202e) */
footer {
  background: #25202e;
  color: #fff;
}
.foot {
  padding-block: clamp(42px, 5vw, 76px);
}
.interior-foot {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 30px;
}
.interior-foot .brand-sub { color: #d6bfe7; }
.foot-tagline {
  margin-top: 12px;
  color: #c5bccd;
  font-size: 14px;
  max-width: 44ch;
}
.interior-foot nav {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 24px;
  font-size: 15px;
}

@media (max-width: 920px) {
  .hero-grid { grid-template-columns: 1fr; }
  .reasons-grid { grid-template-columns: 1fr; }
  .reason-card { border-right: 0; border-bottom: 1px solid #d6cadf; }
  .reason-card:last-child { border-bottom: 0; }
  .steps-grid { grid-template-columns: 1fr; }
  .step-card + .step-card { border-left: 0; border-top: 1px solid var(--line); }
  .specs-body { grid-template-columns: 1fr; }
  .roadmap-callout { grid-template-columns: 1fr; }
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
  .heading-row, .managed-head { grid-template-columns: minmax(0, 1fr); row-gap: 14px; }
  .mode-group { width: 100%; border-left: 0; border-top: 1px solid var(--line); }
  .mode-btn { flex: 1; text-align: center; }
  .slice-row { grid-template-columns: 1fr; gap: 8px; }
  .install-cmd-row { flex-direction: column; align-items: stretch; }
  .interior-foot { flex-direction: column; gap: 22px; }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  .action { transition: none; }
}
  </style>
</head>
<body id="top">
<a class="skip" href="#main">Skip to content</a>
<aside class="news-strip" aria-label="Announcement">
  <a class="news-link" href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb" target="_blank" rel="noreferrer">
    <span class="news-flag">open-vgpu v0.4.0</span>
    <span class="news-headline">Zero-header C11 CUDA memory slicing by Nodus Compute — run the 60s Colab demo</span>
  </a>
</aside>

<header>
  <div class="frame mast">
    <a class="brand" href="/" aria-current="page" aria-label="Nodus Compute open-vgpu home">
      <i class="nodus" aria-hidden="true"></i>Nodus Compute<span class="brand-sub">/ open-vgpu</span>
    </a>
    <nav id="navigation" aria-label="Main">
      <a href="#slicer">Slicer</a>
      <a href="#comparison">Roadmap &amp; Comparison</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
      <a href="/telemetry">Privacy</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Platform</a>
    </nav>
    <div class="tools">
      <a class="action compact" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">Star on GitHub</a>
      <button class="menu" id="mobile-menu-btn" aria-expanded="false" aria-controls="navigation" aria-label="Open navigation" type="button"><i></i></button>
    </div>
  </div>
</header>

<main id="main">
  <section class="hero-band" aria-labelledby="hero-heading">
    <div class="frame hero-grid">
      <div class="hero-copy">
        <p class="tag">Apache-2.0 · Open-Source Core by Nodus Compute</p>
        <h1 id="hero-heading">Run several AI jobs on one NVIDIA GPU. <em>Without crashes or rewrites.</em></h1>
        <p class="hero-sub">
          Give each workload its own GPU memory limit so an unexpected spike stays contained and everything else on the card keeps running.
        </p>
        <div class="hero-actions">
          <a class="action" href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb" target="_blank" rel="noreferrer">Try 60s Colab Demo</a>
          <a class="action secondary" href="/fleet">Open Fleet Console</a>
          <a class="underline" href="/guides">Migration Playbooks</a>
        </div>
      </div>

      <div class="install-panel" role="region" aria-label="Install open-vgpu">
        <div class="install-panel-head">
          <span>Quickstart · 1-Line Run &amp; 8-Command CLI</span>
          <span>libopenvgpu.so · glibc 2.31+</span>
        </div>
        <div class="install-cmd-row">
          <code class="install-code"><span class="cmd-prompt">$</span><span id="install-cmd-text">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh</span></code>
          <button type="button" class="copy-btn" id="install-copy-btn">Copy</button>
        </div>
        <div class="install-cmd-row">
          <code class="install-code"><span class="cmd-prompt">$</span><span id="quickstart-run-cmd">open-vgpu run -g 0 -m 12g -- python3 train.py</span></code>
          <button type="button" class="copy-btn alt-copy-btn" data-copy-id="quickstart-run-cmd">Copy</button>
        </div>
        <div class="install-shares">
          <span>Ampere · Ada · Hopper · Blackwell</span>
          <span class="stat-dot" id="live-community-stat">${stats.physical_gpus_7d > 0 ? escapeHtml(String(stats.physical_gpus_7d)) + " active community GPUs" : "v0.4.0 release"}</span>
        </div>
        <details class="install-more">
          <summary>8-command CLI directory, SM duty-cycle pacing &amp; Helm</summary>
          <div class="alt-installs">
            <div class="alt-row">
              <span class="alt-label">VRAM + SM Cap</span>
              <code class="alt-code" id="alt-cmd-sm">open-vgpu run -g 0 -m 50% --sm 50% -- vllm serve Qwen/Qwen3-8B</code>
              <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-sm">Copy</button>
            </div>
            <div class="alt-row">
              <span class="alt-label">8-Command CLI</span>
              <code class="alt-code" id="alt-cmd-dir">open-vgpu status --table &amp;&amp; open-vgpu audit -f deploy.yaml &amp;&amp; open-vgpu slice cdi</code>
              <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-dir">Copy</button>
            </div>
            <div class="alt-row">
              <span class="alt-label">MIG / UI / Cloud</span>
              <code class="alt-code" id="alt-cmd-ops">open-vgpu mig · open-vgpu ui · open-vgpu share · open-vgpu cloud</code>
              <a class="underline" href="https://github.com/nodus-compute/open-vgpu/blob/main/docs/cli.md" target="_blank" rel="noreferrer">CLI Docs</a>
            </div>
            <div class="alt-row">
              <span class="alt-label">Python / uv</span>
              <code class="alt-code" id="alt-cmd-pypi">uv tool install open-vgpu &amp;&amp; open-vgpu status --table</code>
              <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-pypi">Copy</button>
            </div>
            <div class="alt-row">
              <span class="alt-label">Kubernetes Helm</span>
              <code class="alt-code" id="alt-cmd-helm">helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 -n kube-system --set slicesPerGPU=8 --set webhook.enabled=true</code>
              <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-helm">Copy</button>
            </div>
          </div>
        </details>
      </div>
    </div>
  </section>

  <!-- 01 INTERACTIVE GPU MEMORY SLICER -->
  <section class="frame chapter" id="slicer" aria-labelledby="slicer-heading">
    <div class="heading-row">
      <div>
        <span class="section-index">01 · Interactive Slicer</span>
        <h2 id="slicer-heading">See how your jobs fit on <em>one card</em></h2>
      </div>
      <p>Drag any slider to resize a slice, or simulate a memory spike to see per-workload fault isolation in action.</p>
    </div>

    <div class="slicer-card">
      <div class="slicer-top">
        <div class="hw-picker">
          <label for="hw-select">Accelerator</label>
          <select id="hw-select" class="hw-select">
            <option value="h100" selected>NVIDIA H100 · 80 GB</option>
            <option value="a100">NVIDIA A100 · 80 GB</option>
            <option value="h200">NVIDIA H200 · 141 GB</option>
            <option value="rtx4090">NVIDIA RTX 4090 · 24 GB</option>
          </select>
        </div>
        <div class="mode-group" role="group" aria-label="Memory mode">
          <button type="button" class="mode-btn active" data-mode="core">Fixed limits (Apache-2.0)</button>
          <button type="button" class="mode-btn mode-fabric" data-mode="fabric">Preview Nodus Fabric</button>
        </div>
      </div>

      <div class="slicer-stage">
        <div class="bar-summary">
          <div class="gpu-heading">
            <span id="slicer-gpu-title">NVIDIA H100 80 GB</span>
            <span class="engine-pill" id="slicer-engine-badge">Fixed cap · 80 GiB</span>
          </div>
          <div class="vram-summary-txt" id="slicer-vram-kpi">74 / 80 GiB assigned · 6 GiB free</div>
        </div>

        <div class="hbm-bar-wrap">
          <div class="hbm-phys-label" id="hbm-phys-label" hidden>80 GiB physical card</div>
          <div class="hbm-phys-marker" id="hbm-phys-marker" hidden></div>
          <div class="hbm-bar" id="hbm-bar" aria-label="GPU memory allocation bar"></div>
        </div>
        <div class="bar-caption">
          <span id="hbm-caption-left">Each workload sees only its own assigned slice.</span>
          <span id="slicer-save-kpi" style="font-family:var(--mono);font-size:12.5px">4 jobs sharing 1 GPU</span>
        </div>

        <div class="slices-list" id="slices-list"></div>

        <div class="slicer-actions">
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn-oom" id="sim-oom-btn">Simulate out-of-memory error</button>
            <button type="button" class="btn-subtle" id="add-slice-btn">+ Add job</button>
          </div>
          <span style="font:500 12px/1 var(--mono);color:var(--quiet)" id="denials-counter">Contained OOM denials: 0</span>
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

  <!-- 02 WHY IT WORKS (Nodus .managed band) -->
  <section class="managed" id="why" aria-labelledby="why-heading">
    <div class="frame">
      <div class="managed-head">
        <div>
          <span class="section-index">02 · Why It Works</span>
          <h2 id="why-heading">Built for shared GPUs, <em>without the clutter</em></h2>
        </div>
        <p>Most AI services use only part of an 80 GB card. Slicing lets serving, post-training, and notebooks share one accelerator safely.</p>
      </div>

      <div class="reasons-grid">
        <article class="reason-card">
          <span class="reason-num">01 · Density</span>
          <h3>Pack more on every card</h3>
          <p>Run serving, fine-tuning, speech, and notebooks side by side on a single GPU instead of four separate cards.</p>
        </article>
        <article class="reason-card">
          <span class="reason-num">02 · Isolation</span>
          <h3>Contain memory spikes</h3>
          <p>Each job sees only its assigned memory limit, so <code>vLLM</code> and <code>SGLang</code> size startup caches cleanly without neighbor crashes.</p>
        </article>
        <article class="reason-card">
          <span class="reason-num">03 · Drop-In</span>
          <h3>Keep your existing code</h3>
          <p>Works directly with PyTorch, Docker, Kubernetes, and existing <code>HAMi</code> limits. Browse the <a class="inline-link" href="/guides">Migration Guides</a>.</p>
        </article>
      </div>
    </div>
  </section>

  <!-- 03 ECOSYSTEM COMPARISON & OPEN ROADMAP -->
  <section class="frame chapter" id="comparison" aria-labelledby="comparison-heading">
    <div class="heading-row">
      <div>
        <span class="section-index">03 · Ecosystem Comparison &amp; Open Roadmap</span>
        <h2 id="comparison-heading">How <code>open-vgpu</code> fits your <em>GPU stack</em></h2>
      </div>
      <p>Replace brittle CMake hooks and shared-fault MPS daemons on Kubernetes, or run inside GPU VMs provisioned by your cloud orchestrator.</p>
    </div>

    <div class="table-wrap" role="region" aria-labelledby="comparison-heading" tabindex="0">
      <table class="compare-table">
        <caption class="visually-hidden">Ecosystem feature comparison across open-vgpu, Project-HAMi, NVIDIA MPS and Time-Slicing, MIG and DRA, KAI Scheduler, SkyPilot and dstack, and Nodus Fabric</caption>
        <thead>
          <tr>
            <th scope="col">Platform</th>
            <th scope="col">VRAM &amp; cuMemGetInfo</th>
            <th scope="col">SM Compute Control</th>
            <th scope="col">Fault Isolation &amp; Portability</th>
            <th scope="col">Elasticity &amp; Fit</th>
          </tr>
        </thead>
        <tbody>
          <tr class="row-highlight">
            <th scope="row">open-vgpu (Apache-2.0)</th>
            <td>Exact MiB cap across 24/24 CUDA doors + virtualized slice <code>cuMemGetInfo</code></td>
            <td>OSS SM duty-cycle limiter (<code>--sm</code>, <code>VGPU_SM_LIMIT</code>, <code>CUDA_DEVICE_SM_LIMIT</code>, <code>gpucores</code>)</td>
            <td>Separate CUDA contexts · ~600 LOC zero-header C11 · Ubuntu 20.04 <code>glibc 2.31+</code></td>
            <td>Drop-in CLI, Docker CDI v0.6.0, K8s Device Plugin &amp; 1.32+ DRA up to 100% HBM</td>
          </tr>
          <tr>
            <th scope="row">Project-HAMi</th>
            <td>Leaks physical 80 GiB host <code>cuMemGetInfo</code> (causes <code>vLLM</code> startup OOMs)</td>
            <td>Token-bucket core throttle (+9.6% launch overhead, 32× slower symbol lookup)</td>
            <td>Separate CUDA contexts · ~22.7k LOC CMake + CUDA Toolkit SDK coupling</td>
            <td>Migrate to <code>open-vgpu</code> with zero Pod YAML edits</td>
          </tr>
          <tr>
            <th scope="row">NVIDIA MPS / Time-Slicing</th>
            <td>Time-slicing enforces 0 VRAM cap · MPS supports Volta+ env cap only</td>
            <td>Time-slicing uses equal quanta · MPS static thread-% wastes serving lull SMs</td>
            <td>MPS merges clients into 1 shared fault domain where 1 crash kills all neighbors</td>
            <td>Replace with <code>open-vgpu</code> for per-process fault containment</td>
          </tr>
          <tr>
            <th scope="row">MIG / DRA</th>
            <td>Hardware silicon partitions (max 7 fixed profiles on A100/H100/B200 only)</td>
            <td>Fixed hardware GPC/SM partition (unsupported on RTX 4090, L40S, or A10)</td>
            <td>Hardware fault boundary · managed directly via <code>open-vgpu mig</code> &amp; <code>gpu.open-vgpu.ai</code></td>
            <td>Combine hardware MIG with <code>open-vgpu</code> software slices &amp; K8s 1.32+ DRA</td>
          </tr>
          <tr>
            <th scope="row">KAI Scheduler</th>
            <td>Control-plane queue scheduler only (no CUDA driver VRAM wall by itself)</td>
            <td>Cluster fair-share queue quotas without node-level kernel pacing</td>
            <td>Standard Kubernetes PodGroups (composes with Kueue &amp; Volcano)</td>
            <td>Pair <code>KAI Scheduler</code> queues with <code>open-vgpu</code> node VRAM + SM enforcement</td>
          </tr>
          <tr>
            <th scope="row">SkyPilot &amp; dstack</th>
            <td>Provisions cloud GPU VMs and containers (1 task = whole GPU by default)</td>
            <td>Cloud accelerator selection without sub-GPU SM throttling</td>
            <td>VM / container orchestrator across cloud and on-prem providers</td>
            <td>Run <code>open-vgpu run -g 0 -m 12g</code> inside <code>SkyPilot</code> or <code>dstack</code> nodes for 4×–8× density</td>
          </tr>
          <tr>
            <th scope="row">Nodus Fabric</th>
            <td>Exact slice cap + dynamic 2 MiB CUDA VMM physical page ballooning</td>
            <td>5 ns CUDA 12.8 Dual-Green-Context hardware SM switching (<code>32 ↔ 132 SMs</code>)</td>
            <td>4-layer isolation (systemd eBPF, <code>netns</code> firewall, <code>runsc</code>/microVMs, HBM scrub)</td>
            <td>135.6% verified VRAM (0 OOMs), 93% lull speed recovery &amp; cross-org multi-tenancy</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="roadmap-callout" aria-labelledby="roadmap-callout-heading">
      <div>
        <span class="tag">Open Governance · 4 Starter Contributor Tracks (3 Require No GPU)</span>
        <h3 id="roadmap-callout-heading">Build the open-source GPU virtualization layer with us</h3>
        <p>The Apache-2.0 core stays small (~600 LOC C11, zero-dependency Python stdlib, Go K8s plugin, pure-<code>std</code> Rust) so you can compile and verify changes on any laptop in seconds.</p>
        <ul class="roadmap-tracks">
          <li><strong>Track 1 · Silicon Benchmark Receipts:</strong> Add your NVIDIA GPU or free Colab T4 run to the qualification matrix.</li>
          <li><strong>Track 2 · Stack &amp; Scheduler Recipes:</strong> Copy-paste packing blueprints for <code>SkyPilot</code>, <code>KAI Scheduler</code>, <code>Kueue</code>, <code>vLLM</code>, and <code>SGLang</code>.</li>
          <li><strong>Track 3 · GPU &amp; K8s Security Audit Rules:</strong> Pure-stdlib static CVE and loader-hygiene checks in <code>open-vgpu audit -f</code>.</li>
          <li><strong>Track 4 · Core C11, Rust &amp; Go Systems:</strong> Mock-tested C11 interposer, <code>open-vgpu-rs</code> metrics, and Go K8s 1.32+ DRA enhancements.</li>
        </ul>
      </div>
      <div class="roadmap-actions">
        <a class="action" href="https://github.com/nodus-compute/open-vgpu/blob/main/ROADMAP.md" target="_blank" rel="noreferrer">Read Public ROADMAP.md</a>
        <a class="action secondary" href="https://github.com/nodus-compute/open-vgpu/blob/main/CONTRIBUTING.md" target="_blank" rel="noreferrer">Contribute on GitHub</a>
        <a class="underline" href="https://github.com/nodus-compute/open-vgpu/blob/main/docs/cli.md" target="_blank" rel="noreferrer">Browse 8-Command CLI Reference →</a>
      </div>
    </div>

    <details class="disclosure-drawer">
      <summary>Technical specifications &amp; benchmark details</summary>
      <div class="specs-body">
        <div><strong>Overhead:</strong> +0.08% kernel launch latency and 0.088 µs symbol lookup across 24 CUDA allocation paths.</div>
        <div><strong>Footprint &amp; Portability:</strong> ~600 lines of zero-header C11 (<code>libopenvgpu.so</code>, Ubuntu 20.04 <code>glibc 2.31+</code>), zero Python or Rust runtime dependencies.</div>
        <div><strong>Kubernetes:</strong> Device Plugin, K8s 1.32+ DRA driver, TLS 1.3 admission webhook, OSS SM duty-cycle <code>gpucores</code>, and OCI CDI v0.6.0 specs.</div>
        <div><strong>GPUs supported:</strong> NVIDIA Ampere, Ada, Hopper, and Blackwell on Linux driver 535+.</div>
      </div>
    </details>
  </section>

  <!-- 04 TWO-STEP PATH -->
  <section class="frame chapter" id="editions" aria-labelledby="editions-heading">
    <div class="heading-row">
      <div>
        <span class="section-index">04 · Editions</span>
        <h2 id="editions-heading">Start free. Scale when you <em>need elasticity.</em></h2>
      </div>
      <p>Single-team GPU slicing is 100% open source under Apache-2.0. Upgrade to Nodus Fabric when workloads outgrow fixed slices.</p>
    </div>

    <div class="steps-grid">
      <article class="step-card">
        <div>
          <span class="tag">Open Source · Apache-2.0</span>
          <h3>open-vgpu</h3>
          <p>Fixed per-job memory limits for workstations, servers, and Kubernetes clusters.</p>
          <ul>
            <li>1-command CLI, Docker CDI, and Helm install</li>
            <li>Kubernetes Device Plugin and 1.32+ DRA support</li>
            <li>Manifest scanner and <a class="inline-link" href="/fleet">Live Fleet Console</a></li>
          </ul>
        </div>
        <a class="action secondary" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">View on GitHub</a>
      </article>

      <article class="step-card">
        <div>
          <span class="tag" style="color:var(--purple)">Elastic &amp; Multi-Tenant Upgrade</span>
          <h3>Nodus Fabric</h3>
          <p>For workloads that burst past physical memory, share idle compute, or isolate untrusted tenants.</p>
          <ul>
            <li><strong>Free with idle sharing:</strong> your own jobs always keep priority</li>
            <li><strong>Private enterprise license:</strong> 100% offline with zero external sharing</li>
            <li>Adds microVM boundaries and elastic memory paging</li>
          </ul>
          <details class="disclosure-drawer">
            <summary>View upgrade command &amp; enterprise contact</summary>
            <div class="mini-cmd"><code>open-vgpu share on --token &lt;your-nodus-token&gt;</code> · <a class="inline-link" href="mailto:enterprise@nodus-compute.ai">enterprise@nodus-compute.ai</a></div>
          </details>
        </div>
        <a class="action" href="/fleet">Explore Fleet Console</a>
      </article>
    </div>
  </section>
</main>

<footer>
  <div class="frame foot interior-foot">
    <div>
      <a class="brand" href="#top"><i class="nodus" aria-hidden="true"></i>Nodus Compute<span class="brand-sub">/ open-vgpu</span></a>
      <p class="foot-tagline">Apache-2.0 open-source GPU memory virtualization core by Nodus Compute.</p>
    </div>
    <nav aria-label="Footer">
      <a href="#comparison">Comparison &amp; Roadmap</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
      <a href="/telemetry">Privacy</a>
      <a href="https://github.com/nodus-compute/open-vgpu/blob/main/ROADMAP.md" target="_blank" rel="noreferrer">ROADMAP.md</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Nodus Platform</a>
      <a href="https://research.nodus-compute.ai" target="_blank" rel="noreferrer">Research</a>
      <a href="/llms-full.txt">llms-full.txt</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub</a>
    </nav>
  </div>
</footer>

<script${nonceAttr}>
(function () {
  var INITIAL_STATS = ${embeddedStatsJson};
  var PRIMARY_INSTALL_CMD = 'curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh';

  var HARDWARE = {
    h100: { id: 'h100', name: 'NVIDIA H100 80 GB', memGib: 80, rateUsd: 2.10 },
    a100: { id: 'a100', name: 'NVIDIA A100 80 GB', memGib: 80, rateUsd: 1.35 },
    h200: { id: 'h200', name: 'NVIDIA H200 141 GB', memGib: 141, rateUsd: 2.80 },
    rtx4090: { id: 'rtx4090', name: 'NVIDIA RTX 4090 24 GB', memGib: 24, rateUsd: 0.55 }
  };

  var PALETTE = ['#654a7d', '#383741', '#4834bd', '#8976ab', '#2c7a1b', '#9e5a2a'];

  var EXTRA_WORKLOADS = [
    { name: 'SGLang DeepSeek-R1', shortName: 'SGLang', role: 'Reasoning service', cmd: 'python3 -m sglang.launch_server --model deepseek-r1-distill', gib80: 16, gib24: 4 },
    { name: 'BGE Reranker', shortName: 'Rerank', role: 'Embeddings', cmd: 'python3 reranker_service.py --port 8082', gib80: 8, gib24: 2 },
    { name: 'ResNet Vision Batch', shortName: 'Vision', role: 'Image worker', cmd: 'python3 vision_worker.py --batch 128', gib80: 10, gib24: 3 }
  ];

  function defaultSlicesFor(hwId) {
    var small = hwId === 'rtx4090';
    return [
      { id: 's1', name: 'vLLM Qwen3-32B (quantized)', shortName: 'vLLM', role: 'Model serving', gib: small ? 10 : 36, cmd: 'vllm serve Qwen/Qwen3-32B-AWQ --port 8000' },
      { id: 's2', name: 'GRPO RL Rollout', shortName: 'RL', role: 'Training job', gib: small ? 6 : 20, cmd: 'python3 grpo_rollout.py --steps 5000' },
      { id: 's3', name: 'Whisper-v3 Voice', shortName: 'Voice', role: 'Speech service', gib: small ? 4 : 10, cmd: 'python3 whisper_stream.py --port 8081' },
      { id: 's4', name: 'PyTorch Dev Sandbox', shortName: 'Dev', role: 'Notebook', gib: small ? 3 : 8, cmd: 'jupyter lab --no-browser --port 8888' }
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
    btn.textContent = 'Copied ✓';
    btn.classList.add('copied');
    setTimeout(function () {
      btn.textContent = defaultLabel;
      btn.classList.remove('copied');
    }, 1500);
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
      badge.style.color = '#4834bd';
      badge.style.borderColor = '#c2b5e6';
      badge.style.background = '#eae4f6';
    } else {
      badge.textContent = 'Fixed cap · ' + hw.memGib + ' GiB';
      badge.style.color = '#4c375e';
      badge.style.borderColor = '#d0c2dc';
      badge.style.background = '#eee8f4';
    }

    byId('slicer-vram-kpi').textContent = totalGib + ' / ' + ceiling + ' GiB assigned · ' + freeGib + ' GiB free';
    byId('slicer-save-kpi').textContent = state.slices.length + ' jobs sharing 1 GPU';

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
      byId('hbm-caption-left').textContent = 'Preview: Nodus Fabric pages inactive memory beyond physical capacity when workload peaks do not overlap.';
    } else {
      byId('hbm-caption-left').textContent = 'Each workload sees only its own assigned slice.';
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
    strong.textContent = 'Out-of-memory contained: ';
    receipt.appendChild(strong);
    var msg = '"' + rogue.name + '" asked for more memory than its ' + rogue.gib +
      ' GiB limit and received an out-of-memory error. ' +
      (otherCount > 0
        ? 'The other ' + otherCount + (otherCount === 1 ? ' job' : ' jobs') + ' on this GPU kept running normally.'
        : 'The GPU stayed healthy with zero driver resets.');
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
        byId('live-community-stat').textContent = d.physical_gpus_7d + ' active community GPUs';
      }
    }).catch(function () {});
  }

  renderSlicer();
})();
</script>
</body>
</html>`;
}
