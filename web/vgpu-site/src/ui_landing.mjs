// GET / — Production landing page & Interactive GPU Memory Slicer for https://vgpu.nodus-compute.ai
// Unified Nodus Compute + Advanced Research Lab light theme (pure zero-dependency ESM, strict self-contained CSP).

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
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="description" content="open-vgpu by Nodus Compute — Run several PyTorch, vLLM, SGLang, and Kubernetes AI workloads on one NVIDIA GPU with per-job memory limits and zero code changes.">
<title>open-vgpu · Run Several AI Jobs on One NVIDIA GPU | Nodus Compute</title>
<style>
:root {
  color-scheme: light;
  --bg: #fbfbf8;
  --paper: #ffffff;
  --bg-elev: #ffffff;
  --bg-well: #f2f4ef;
  --bg-hover: #e8ece3;
  --line: #dfe3da;
  --line-bright: #91998a;
  --rule-ink: #161916;
  --ink: #161916;
  --ink-dim: #2f352e;
  --muted: #555c52;
  --accent: #2f6e18;
  --accent-bright: #79c94e;
  --accent-soft: #eff8e9;
  --cyan: #2f6e18;
  --blue: #235784;
  --violet: #583e9e;
  --emerald: #1f6b41;
  --amber: #945300;
  --rose: #b42318;
  --serif: "Source Serif 4", "Iowan Old Style", "Palatino Linotype", Palatino, Charter, Georgia, serif;
  --sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
::selection { background: #dff6cc; color: var(--ink); }
html { scroll-behavior: smooth; background: var(--bg); color: var(--ink); }
body {
  margin: 0;
  font: 16px/1.68 var(--sans);
  background: var(--bg);
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
h1, h2, h3, h4 {
  font-family: var(--serif);
  font-weight: 400;
  color: var(--ink);
  text-wrap: balance;
}
p, li { text-wrap: pretty; }
:target { scroll-margin-top: 5rem; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); }
p code, li code, td code {
  font-size: 0.88em;
  background: var(--bg-well);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 1px 5px;
  color: var(--ink);
}
[hidden] { display: none !important; }

.container { max-width: 1020px; margin: 0 auto; padding: 0 28px; }

/* Masthead Navigation — Cohesive with nodus-compute.ai & research.nodus-compute.ai */
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  background: rgba(251, 251, 248, 0.92);
  border-bottom: 1px solid var(--line);
}
.topbar-inner {
  max-width: 1020px;
  margin: 0 auto;
  padding: 0 28px;
  min-height: 64px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.brand-cluster {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1.5px solid transparent;
}
.brand[aria-current="page"] { border-bottom-color: var(--ink); }
.brand-wordmark {
  font: 400 23px/1 var(--serif);
  letter-spacing: -0.04em;
  color: var(--ink);
}
.brand-lab-link {
  font: 500 11px/1 var(--mono);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
  transition: color 0.15s;
}
.brand-lab-link:hover { color: var(--accent); }

.nav-links {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.nav-link {
  padding: 6px 11px;
  border-radius: 6px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--muted);
  border-bottom: 1.5px solid transparent;
  transition: color 0.15s, background 0.15s;
}
.nav-link:hover { color: var(--ink); background: var(--bg-well); }
.nav-link[aria-current="page"] {
  color: var(--ink);
  border-bottom-color: var(--accent);
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}
.nav-link.gh-btn {
  color: var(--ink);
  border: 1px solid var(--line-bright);
  background: var(--paper);
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
  margin-left: 6px;
}
.nav-link.gh-btn:hover {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}

/* Editorial Research Hero */
.hero {
  padding: 68px 0 60px;
}
.lab-kicker {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font: 500 11.5px/1.4 var(--mono);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--muted);
  margin-bottom: 20px;
}
.lab-kicker .kicker-tag {
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid #bcdca8;
  padding: 3px 8px;
  border-radius: 999px;
}
.hero h1 {
  margin: 0 0 20px;
  font-size: clamp(2.45rem, 5.2vw, 3.8rem);
  line-height: 1.04;
  letter-spacing: -0.035em;
  max-width: 17ch;
}
.hero-sub {
  margin: 0 0 32px;
  max-width: 62ch;
  font-size: 18px;
  line-height: 1.66;
  color: var(--ink-dim);
}

/* Archival Specimen Install Sheet */
.install-box {
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-radius: 8px;
  max-width: 740px;
  overflow: hidden;
}
.install-cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  background: var(--paper);
}
.cmd-prompt {
  color: var(--accent);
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
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  border-radius: 6px;
  min-height: 36px;
  padding: 0 14px;
  font: 500 12px/1 var(--mono);
  color: var(--ink);
  white-space: nowrap;
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.copy-btn:hover { border-color: var(--ink); background: var(--bg-hover); }
.copy-btn.copied {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
}
.install-meta {
  padding: 9px 16px;
  border-top: 1px solid var(--line);
  background: #f6f7f3;
  font: 400 12px/1.4 var(--mono);
  color: var(--muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
details.install-more {
  border-top: 1px solid var(--line);
  background: #f6f7f3;
}
details.install-more summary {
  padding: 10px 16px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ink-dim);
  cursor: pointer;
}
details.install-more summary:hover { color: var(--accent); }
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
  border-radius: 6px;
  background: var(--paper);
  border: 1px solid var(--line);
  flex-wrap: wrap;
}
.alt-label {
  font: 500 11.5px/1.2 var(--mono);
  color: var(--muted);
  min-width: 130px;
}
.alt-code {
  flex: 1;
  font-size: 12.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}

.hero-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 24px;
  flex-wrap: wrap;
}
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 42px;
  padding: 0 18px;
  border-radius: 6px;
  font-size: 14px;
  font-weight: 500;
  border: 1px solid var(--line-bright);
  background: var(--paper);
  color: var(--ink);
  transition: border-color 0.15s, background 0.15s, color 0.15s;
}
.btn:hover { border-color: var(--ink); background: var(--bg-well); }
.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.btn-primary:hover {
  background: #245811;
  border-color: #245811;
  color: #ffffff;
}

/* Research Monograph Sections — Top Charcoal Hairline Rules */
section.block {
  padding: 56px 0 68px;
  border-top: 1px solid var(--rule-ink);
}
.section-head {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  gap: 24px;
  margin-bottom: 32px;
  align-items: baseline;
}
.section-index {
  font: 500 11.5px/1.5 var(--mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
}
.section-head h2 {
  margin: 0 0 10px;
  font-size: clamp(1.7rem, 3.2vw, 2.3rem);
  line-height: 1.14;
  letter-spacing: -0.03em;
}
.section-head p {
  margin: 0;
  color: var(--muted);
  max-width: 62ch;
  font-size: 16px;
}

/* Interactive Apparatus: GPU Memory Partitioner */
.slicer-card {
  background: var(--paper);
  border: 1px solid #c9cfc2;
  border-radius: 8px;
  padding: 24px;
}
.figure-caption-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
  font: 500 11px/1.4 var(--mono);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--muted);
  flex-wrap: wrap;
}
.slicer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.hw-picker {
  display: flex;
  align-items: center;
  gap: 10px;
}
.hw-picker label {
  font: 500 12px/1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}
.hw-select {
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  border-radius: 6px;
  min-height: 36px;
  padding: 0 12px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--ink);
}
.mode-group {
  display: inline-flex;
  background: var(--bg-well);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 3px;
  gap: 3px;
  flex-wrap: wrap;
}
.mode-btn {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
}
.mode-btn:hover { color: var(--ink); }
.mode-btn.active {
  background: var(--paper);
  border-color: var(--line-bright);
  color: var(--ink);
}
.mode-btn.mode-fabric.active {
  border-color: #b7a8e0;
  background: #f6f4fc;
  color: var(--violet);
}

.bar-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 20px;
  flex-wrap: wrap;
}
.gpu-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: var(--serif);
  font-size: 19px;
  letter-spacing: -0.02em;
}
.engine-pill {
  font: 500 11px/1 var(--mono);
  padding: 5px 9px;
  border-radius: 999px;
  background: var(--accent-soft);
  border: 1px solid #b5d8a1;
  color: var(--accent);
}
.vram-summary-txt {
  font: 500 12.5px/1 var(--mono);
  color: var(--ink-dim);
}

.hbm-bar-wrap {
  position: relative;
  margin: 14px 0 10px;
}
.hbm-bar {
  height: 38px;
  border-radius: 6px;
  background: #edf0e9;
  border: 1px solid var(--line-bright);
  display: flex;
  overflow: hidden;
}
.hbm-seg {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 500 11.5px/1 var(--mono);
  color: #ffffff;
  border-right: 1px solid rgba(255, 255, 255, 0.8);
  transition: width 0.2s ease;
  overflow: hidden;
  white-space: nowrap;
  padding: 0 6px;
}
.hbm-seg.rogue-flash {
  box-shadow: inset 0 0 0 2.5px var(--ink);
}
.hbm-phys-marker {
  position: absolute;
  top: -5px;
  bottom: -5px;
  width: 2px;
  background: var(--amber);
  pointer-events: none;
}
.hbm-phys-label {
  position: absolute;
  top: -19px;
  transform: translateX(-50%);
  font: 600 10.5px/1 var(--mono);
  color: var(--amber);
  white-space: nowrap;
}
.bar-caption {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  color: var(--muted);
  margin-bottom: 18px;
  flex-wrap: wrap;
}

.slices-list {
  display: grid;
  gap: 8px;
}
.slice-row {
  background: #f8f9f6;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px 14px;
  display: grid;
  grid-template-columns: minmax(180px, 1.3fr) minmax(140px, 1.5fr) auto;
  align-items: center;
  gap: 14px;
}
.slice-row.rogue-target {
  border-color: var(--rose);
  background: #fef5f4;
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
  border-radius: 2px;
  flex-shrink: 0;
}
.slice-name-txt {
  font-weight: 550;
  font-size: 14px;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.slice-role-txt {
  font: 400 11.5px/1.3 var(--mono);
  color: var(--muted);
}
.slice-slider-col input[type="range"] {
  width: 100%;
  accent-color: var(--accent);
  cursor: pointer;
}
.slice-val-col {
  display: flex;
  align-items: center;
  gap: 8px;
}
.gib-badge {
  font: 500 12.5px/1 var(--mono);
  min-width: 58px;
  text-align: right;
  color: var(--ink);
}
.remove-btn {
  width: 26px;
  height: 26px;
  border-radius: 4px;
  border: 1px solid var(--line-bright);
  background: var(--paper);
  color: var(--muted);
  font-size: 14px;
  line-height: 1;
}
.remove-btn:hover { border-color: var(--rose); color: var(--rose); background: #fef3f2; }

.slicer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 16px;
  flex-wrap: wrap;
}
.btn-oom {
  background: #fef3f2;
  border: 1px solid #df9f9a;
  color: var(--rose);
  min-height: 36px;
  padding: 0 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
}
.btn-oom:hover { border-color: var(--rose); background: #fde6e4; }
.btn-subtle {
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  color: var(--ink);
  min-height: 36px;
  padding: 0 14px;
  border-radius: 6px;
  font-size: 13px;
  font-weight: 500;
}
.btn-subtle:hover { border-color: var(--ink); background: var(--bg-hover); }

.oom-receipt {
  margin-top: 16px;
  padding: 13px 16px;
  border-radius: 6px;
  background: var(--accent-soft);
  border: 1px solid #9fd087;
  font-size: 13.5px;
  color: var(--ink);
}
.oom-receipt strong { color: var(--accent); }

.config-card {
  margin-top: 20px;
  background: #f5f6f2;
  border: 1px solid #cdd3c7;
  border-radius: 6px;
  overflow: hidden;
}
.config-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: #ebeee7;
  border-bottom: 1px solid #cdd3c7;
  flex-wrap: wrap;
}
.cfg-tabs { display: flex; gap: 6px; }
.cfg-tab {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 5px 11px;
  font: 500 12px/1.2 var(--mono);
  color: var(--muted);
}
.cfg-tab:hover { color: var(--ink); }
.cfg-tab.active {
  background: var(--paper);
  border-color: var(--line-bright);
  color: var(--accent);
}
.config-pre {
  margin: 0;
  padding: 14px 16px;
  font: 12.5px/1.62 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  max-height: 280px;
  white-space: pre;
}

/* Three Reasons — Hairline Architectural Specimen Grid */
.reasons-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  background: var(--paper);
}
.reason-card {
  padding: 24px 22px;
  border-right: 1px solid var(--line);
}
.reason-card:last-child { border-right: none; }
.reason-num {
  display: block;
  font: 500 11px/1 var(--mono);
  color: var(--accent);
  letter-spacing: 0.04em;
  margin-bottom: 12px;
}
.reason-card h3 {
  margin: 0 0 10px;
  font-size: 21px;
  line-height: 1.2;
  letter-spacing: -0.02em;
}
.reason-card p {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.65;
  color: var(--muted);
}
.inline-link {
  color: var(--accent);
  text-decoration: underline;
  text-decoration-color: #9ec889;
  text-underline-offset: 3px;
}
.inline-link:hover { text-decoration-color: var(--accent); }

/* Publication-Grade 3-Column Comparison Table */
.table-wrap {
  background: var(--paper);
  border-top: 1px solid var(--ink);
  border-bottom: 1px solid var(--line-bright);
  overflow-x: auto;
}
table.compare-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 620px;
  font-size: 14.5px;
}
.compare-table th, .compare-table td {
  padding: 15px 18px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
.compare-table thead th {
  background: #f4f6f1;
  font: 600 11.5px/1.3 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.compare-table tbody tr:last-child th,
.compare-table tbody tr:last-child td { border-bottom: none; }
.compare-table tbody th {
  font-family: var(--serif);
  font-size: 17px;
  font-weight: 400;
  letter-spacing: -0.015em;
  color: var(--ink);
  white-space: nowrap;
}
.compare-table tr.row-highlight {
  background: var(--accent-soft);
}

/* Two-Step Open Core vs Nodus Fabric */
.steps-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}
.step-card {
  background: var(--paper);
  border: 1px solid #c9cfc2;
  border-top: 2px solid var(--ink);
  border-radius: 6px;
  padding: 26px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 18px;
}
.step-card.fabric {
  border-top-color: var(--accent);
}
.step-eyebrow {
  font: 500 11px/1.2 var(--mono);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.step-card.fabric .step-eyebrow { color: var(--accent); }
.step-card h3 {
  margin: 10px 0 8px;
  font-size: 25px;
  line-height: 1.15;
  letter-spacing: -0.025em;
}
.step-card p {
  margin: 0 0 14px;
  font-size: 14.5px;
  color: var(--muted);
}
.step-card ul {
  margin: 0;
  padding-left: 18px;
  color: var(--ink-dim);
  font-size: 14px;
}
.step-card li { margin-bottom: 8px; }
.mini-cmd {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 6px;
  background: #f5f6f2;
  border: 1px solid var(--line);
  font-size: 12.5px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
}

/* Unified Nodus Compute Footer */
footer.site-footer {
  border-top: 1px solid var(--rule-ink);
  padding: 30px 0 48px;
  color: var(--muted);
  font-size: 13px;
}
.footer-inner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.footer-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.footer-brand strong {
  font: 400 18px/1 var(--serif);
  letter-spacing: -0.03em;
  color: var(--ink);
}
.footer-links { display: flex; gap: 18px; flex-wrap: wrap; }
.footer-links a:hover { color: var(--accent); }

@media (max-width: 860px) {
  .section-head { grid-template-columns: 1fr; gap: 8px; }
  .reasons-grid { grid-template-columns: 1fr; }
  .reason-card { border-right: none; border-bottom: 1px solid var(--line); }
  .reason-card:last-child { border-bottom: none; }
  .steps-grid { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .container, .topbar-inner { padding: 0 16px; }
  .hero { padding: 44px 0 40px; }
  section.block { padding: 44px 0 52px; }
  .slicer-card { padding: 16px; }
  .slice-row { grid-template-columns: 1fr; gap: 8px; }
  .install-cmd-row { flex-direction: column; align-items: stretch; }
  .copy-btn { width: 100%; }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand-cluster">
      <a href="/" class="brand" aria-current="page" aria-label="open-vgpu home">
        <svg width="26" height="16" viewBox="6 30 88 40" fill="none" aria-hidden="true">
          <path d="M12 50H88" stroke="#161916" stroke-width="5.5" stroke-linecap="round"/>
          <circle cx="50" cy="50" r="12" fill="#fbfbf8" stroke="#2f6e18" stroke-width="5.5"/>
        </svg>
        <span class="brand-wordmark">open-vgpu</span>
      </a>
      <a class="brand-lab-link" href="https://nodus-compute.ai" target="_blank" rel="noreferrer">[Nodus Compute ↗]</a>
    </div>
    <nav class="nav-links" aria-label="Primary">
      <a class="nav-link" href="#slicer">Try the Slicer</a>
      <a class="nav-link" href="/guides">Migration Guides</a>
      <a class="nav-link" href="/fleet">Live Fleet Demo</a>
      <a class="nav-link gh-btn" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">★ Star on GitHub</a>
    </nav>
  </div>
</header>

<main class="container">
  <section class="hero">
    <div class="lab-kicker">
      <span class="kicker-tag">Apache-2.0 Open Source</span>
      <span>Nodus Compute Systems Research · v0.4.0</span>
    </div>
    <h1>Run several AI jobs on one NVIDIA GPU.</h1>
    <p class="hero-sub">
      Give each PyTorch, vLLM, SGLang, or Kubernetes workload its own GPU memory limit. When one job asks for too much memory, only that job gets an out-of-memory error while everything else on the card keeps running — with no code changes.
    </p>

    <div class="install-box" role="region" aria-label="Install open-vgpu">
      <div class="install-cmd-row">
        <code class="install-code"><span class="cmd-prompt">$</span><span id="install-cmd-text">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh</span></code>
        <button type="button" class="copy-btn" id="install-copy-btn">Copy</button>
      </div>
      <div class="install-meta">
        <span>Free and open source (Apache-2.0) · Linux with NVIDIA GPUs, Docker, and Kubernetes</span>
        <span id="live-community-stat">${stats.physical_gpus_7d > 0 ? escapeHtml(String(stats.physical_gpus_7d)) + " active community GPUs" : "v0.4.0 latest release"}</span>
      </div>
      <details class="install-more">
        <summary>Other ways to install (PyPI, uv, Kubernetes Helm, Docker CDI)</summary>
        <div class="alt-installs">
          <div class="alt-row">
            <span class="alt-label">Python / uv</span>
            <code class="alt-code" id="alt-cmd-pypi">uv tool install open-vgpu &amp;&amp; open-vgpu quickstart</code>
            <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-pypi">Copy</button>
          </div>
          <div class="alt-row">
            <span class="alt-label">Kubernetes Helm</span>
            <code class="alt-code" id="alt-cmd-helm">helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 -n kube-system --set slicesPerGPU=8 --set webhook.enabled=true</code>
            <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-helm">Copy</button>
          </div>
          <div class="alt-row">
            <span class="alt-label">Docker CDI</span>
            <code class="alt-code" id="alt-cmd-cdi">open-vgpu cdi generate --output /etc/cdi/open-vgpu.yaml</code>
            <button type="button" class="copy-btn alt-copy-btn" data-copy-id="alt-cmd-cdi">Copy</button>
          </div>
        </div>
      </details>
    </div>

    <div class="hero-actions">
      <a class="btn btn-primary" href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb" target="_blank" rel="noreferrer">▶ Try 60-Second Free Colab Demo</a>
      <a class="btn" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">★ Star on GitHub</a>
      <a class="btn" href="https://research.nodus-compute.ai" target="_blank" rel="noreferrer">Read Silicon Research ↗</a>
    </div>
  </section>

  <!-- [01] INTERACTIVE GPU MEMORY SLICER -->
  <section class="block" id="slicer" aria-labelledby="slicer-heading">
    <div class="section-head">
      <div class="section-index">[01] Interactive Apparatus</div>
      <div>
        <h2 id="slicer-heading">See how your jobs fit on one GPU</h2>
        <p>Pick a GPU, drag the sliders to adjust each job's memory limit, and test what happens when one job spikes past its cap.</p>
      </div>
    </div>

    <div class="slicer-card">
      <div class="figure-caption-top">
        <span>Fig. 01 — Per-Workload GPU Memory Partitioner</span>
        <span>Zero Code Changes · Exact Slice Visibility</span>
      </div>
      <div class="slicer-top">
        <div class="hw-picker">
          <label for="hw-select">GPU model</label>
          <select id="hw-select" class="hw-select">
            <option value="h100" selected>NVIDIA H100 · 80 GB</option>
            <option value="a100">NVIDIA A100 · 80 GB</option>
            <option value="h200">NVIDIA H200 · 141 GB</option>
            <option value="rtx4090">NVIDIA RTX 4090 · 24 GB</option>
          </select>
        </div>
        <div class="mode-group" role="group" aria-label="Memory mode">
          <button type="button" class="mode-btn active" data-mode="core">Fixed limits (Free)</button>
          <button type="button" class="mode-btn mode-fabric" data-mode="fabric">Preview Nodus Fabric</button>
        </div>
      </div>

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
        <span id="hbm-caption-left">Each job sees only its assigned memory slice instead of the full card.</span>
        <span id="slicer-save-kpi" style="font-family:var(--mono);font-size:12px">4 jobs sharing 1 GPU</span>
      </div>

      <div class="slices-list" id="slices-list"></div>

      <div class="slicer-actions">
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn-oom" id="sim-oom-btn">Simulate out-of-memory error</button>
          <button type="button" class="btn-subtle" id="add-slice-btn">+ Add job</button>
        </div>
        <span style="font:500 12px/1 var(--mono);color:var(--muted)" id="denials-counter">Contained OOM denials: 0</span>
      </div>

      <div class="oom-receipt" id="oom-receipt" role="status" aria-live="polite" hidden></div>

      <div class="config-card">
        <div class="config-bar">
          <div class="cfg-tabs" role="tablist">
            <button type="button" class="cfg-tab active" data-cfg="cli" role="tab" aria-selected="true">CLI commands</button>
            <button type="button" class="cfg-tab" data-cfg="k8s" role="tab" aria-selected="false">Kubernetes YAML</button>
          </div>
          <button type="button" class="copy-btn" id="cfg-copy-btn">Copy</button>
        </div>
        <pre class="config-pre" role="region" aria-label="Generated configuration" tabindex="0"><code id="cfg-output"></code></pre>
      </div>
    </div>
  </section>

  <!-- [02] THREE PLAIN-ENGLISH REASONS -->
  <section class="block" id="why" aria-labelledby="why-heading">
    <div class="section-head">
      <div class="section-index">[02] Rationale</div>
      <div>
        <h2 id="why-heading">Why teams use open-vgpu</h2>
        <p>Most AI workloads use a fraction of an 80 GB GPU, yet dedicating whole cards leaves expensive memory sitting idle.</p>
      </div>
    </div>

    <div class="reasons-grid">
      <article class="reason-card">
        <span class="reason-num">[02.1] PACKING DENSITY</span>
        <h3>Use more of every GPU</h3>
        <p>Run model serving, fine-tuning, speech pipelines, and interactive notebooks side by side on a single GPU instead of provisioning four separate cards.</p>
      </article>
      <article class="reason-card">
        <span class="reason-num">[02.2] FAULT BOUNDARIES</span>
        <h3>Stop noisy-neighbor crashes</h3>
        <p>Each job sees and uses only its assigned memory limit, so <code>vLLM</code> and <code>SGLang</code> size their KV cache accurately on startup instead of grabbing the whole card.</p>
      </article>
      <article class="reason-card">
        <span class="reason-num">[02.3] DROP-IN ADOPTION</span>
        <h3>Keep your existing code</h3>
        <p>Works with PyTorch, vLLM, SGLang, Docker, and Kubernetes without code changes, and honors <code>HAMi</code> memory-limit settings. Read the <a class="inline-link" href="/guides">Migration Guides</a>.</p>
      </article>
    </div>
  </section>

  <!-- [03] CLEAN 3-COLUMN COMPARISON -->
  <section class="block" id="compare" aria-labelledby="compare-heading">
    <div class="section-head">
      <div class="section-index">[03] Ecosystem</div>
      <div>
        <h2 id="compare-heading">Where open-vgpu fits</h2>
        <p><code>open-vgpu</code> slices memory inside a GPU, so it either replaces existing Kubernetes sharing hooks or runs right inside cloud VMs launched by orchestrators.</p>
      </div>
    </div>

    <div class="table-wrap" role="region" aria-labelledby="compare-heading" tabindex="0">
      <table class="compare-table">
        <thead>
          <tr>
            <th>Tool</th>
            <th>Main job</th>
            <th>When to choose it</th>
          </tr>
        </thead>
        <tbody>
          <tr class="row-highlight">
            <th scope="row">open-vgpu (Apache-2.0)</th>
            <td>Enforces per-job GPU memory limits for CLI tasks, Docker containers, and Kubernetes pods</td>
            <td>Several AI workloads need to share one NVIDIA GPU reliably without code changes</td>
          </tr>
          <tr>
            <th scope="row">HAMi</th>
            <td>Kubernetes GPU sharing webhook and scheduler with memory and compute limits</td>
            <td>Switch to <code>open-vgpu</code> when you want exact per-slice memory visibility for <code>vLLM</code>, hardened Kubernetes admission defaults, and a small zero-CUDA-header library</td>
          </tr>
          <tr>
            <th scope="row">SkyPilot</th>
            <td>Finds and launches GPU VMs and batch jobs across cloud providers and Kubernetes</td>
            <td>Pair <code>open-vgpu</code> inside the GPU nodes <code>SkyPilot</code> launches to pack multiple jobs per card</td>
          </tr>
          <tr>
            <th scope="row">dstack</th>
            <td>Orchestrates AI dev environments, tasks, and services across clouds or your own servers</td>
            <td>Run <code>open-vgpu</code> on your <code>dstack</code> hosts when multiple containers share a single GPU</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- [04] TWO-STEP PATH: OPEN-VGPU -> NODUS FABRIC -->
  <section class="block" id="editions" aria-labelledby="editions-heading">
    <div class="section-head">
      <div class="section-index">[04] Progression</div>
      <div>
        <h2 id="editions-heading">Start free. Upgrade only when you outgrow fixed limits.</h2>
        <p>Everything you need for single-team GPU slicing is free and open source under Apache-2.0.</p>
      </div>
    </div>

    <div class="steps-grid">
      <article class="step-card">
        <div>
          <span class="step-eyebrow">Step 1 · Free &amp; Open Source (Apache-2.0)</span>
          <h3>open-vgpu</h3>
          <p>Fixed per-job GPU memory limits for one team's workstations, servers, and Kubernetes clusters.</p>
          <ul>
            <li>1-command CLI (<code>open-vgpu slice run</code>) and Docker CDI spec generator</li>
            <li>Kubernetes Device Plugin, K8s 1.32+ DRA driver, and Helm chart</li>
            <li>Built-in manifest scanner (<code>open-vgpu security-audit --manifest</code>)</li>
            <li>Hardware NVIDIA MIG helper and <a class="inline-link" href="/fleet">Live Fleet Demo</a></li>
          </ul>
        </div>
        <a class="btn" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">View GitHub Repository ↗</a>
      </article>

      <article class="step-card fabric">
        <div>
          <span class="step-eyebrow">Step 2 · Optional Elastic &amp; Multi-Tenant Upgrade</span>
          <h3>Nodus Fabric</h3>
          <p>For teams that need more than 100% of a card's memory, dynamic compute borrowing during serving lulls, or isolation across untrusted teams.</p>
          <ul>
            <li><strong>Free with idle sharing:</strong> Nodus runs encrypted workloads during your idle GPU windows while your own jobs keep priority</li>
            <li><strong>Paid offline license:</strong> Keep 100% of capacity private with zero external sharing (<a class="inline-link" href="mailto:enterprise@nodus-compute.ai">enterprise@nodus-compute.ai</a>)</li>
            <li>Adds microVM, hardware MIG, kernel network rules, and GPU memory scrubbing for multi-tenant clusters</li>
          </ul>
          <div class="mini-cmd"><code>open-vgpu share on --token &lt;your-nodus-token&gt;</code></div>
        </div>
        <a class="btn btn-primary" href="/fleet">Explore Live Fleet Demo →</a>
      </article>
    </div>
  </section>
</main>

<footer class="site-footer">
  <div class="container footer-inner">
    <div class="footer-brand">
      <strong>open-vgpu</strong>
      <span>by <a class="inline-link" href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Nodus Compute</a> · Apache-2.0 Open-Source Core</span>
    </div>
    <div class="footer-links">
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Live Fleet Demo</a>
      <a href="https://research.nodus-compute.ai" target="_blank" rel="noreferrer">Research ↗</a>
      <a href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb" target="_blank" rel="noreferrer">Free Colab Demo</a>
      <a href="/telemetry">Telemetry &amp; Privacy</a>
      <a href="/llms-full.txt">llms-full.txt</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub ↗</a>
    </div>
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

  var PALETTE = ['#2f6e18', '#235784', '#945300', '#583e9e', '#0f6a63', '#9e3330'];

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
        lines.push('open-vgpu slice run --gpu 0 --mem ' + s.gib + 'g -- ' + s.cmd);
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
      badge.style.color = 'var(--violet)';
      badge.style.borderColor = '#c2b5e6';
      badge.style.background = '#f6f4fc';
    } else {
      badge.textContent = 'Fixed cap · ' + hw.memGib + ' GiB';
      badge.style.color = 'var(--accent)';
      badge.style.borderColor = '#b5d8a1';
      badge.style.background = 'var(--accent-soft)';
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
      byId('hbm-caption-left').textContent = 'Preview: Nodus Fabric pages memory past physical capacity when peaks do not overlap (paging trades speed for extra headroom).';
    } else {
      byId('hbm-caption-left').textContent = 'Each job sees only its assigned memory slice instead of the full card.';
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
