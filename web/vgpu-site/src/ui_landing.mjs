// GET / — Production landing portal & Interactive Live Silicon Slicer for https://vgpu.nodus-compute.ai
// Pure zero-dependency ESM with zero external CDN assets for strict self-contained CSP.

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
<meta name="color-scheme" content="dark">
<meta name="description" content="open-vgpu by Nodus Compute — Sub-GPU virtualization, hard VRAM fencing, Kubernetes Device Plugin & DRA, and Nodus Fabric CUDA 12.8 Dual Green Contexts + 135.6% VMM ballooning.">
<title>open-vgpu · Sub-GPU Virtualization &amp; Fractional Memory Scheduling | Nodus Compute</title>
<style>
:root {
  color-scheme: dark;
  --bg: #07090e;
  --bg-elev: #0d1118;
  --bg-well: #111722;
  --bg-hover: #161e2c;
  --line: #1b2230;
  --line-bright: #2a354a;
  --ink: #eef2f8;
  --ink-dim: #cbd5e1;
  --muted: #8492a6;
  --cyan: #38bdf8;
  --blue: #3b82f6;
  --violet: #8b5cf6;
  --emerald: #10b981;
  --amber: #f59e0b;
  --rose: #ef4444;
  --sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; background: var(--bg); color: var(--ink); }
body {
  margin: 0;
  font: 14px/1.55 var(--sans);
  background-color: var(--bg);
  background-image:
    radial-gradient(ellipse 80% 45% at 50% -10%, rgba(56, 189, 248, 0.12), transparent 70%),
    radial-gradient(ellipse 55% 35% at 85% 18%, rgba(139, 92, 246, 0.09), transparent 65%),
    linear-gradient(to right, rgba(27, 34, 48, 0.32) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(27, 34, 48, 0.32) 1px, transparent 1px);
  background-size: 100% 100%, 100% 100%, 44px 44px, 44px 44px;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); }
.container { max-width: 1240px; margin: 0 auto; padding: 0 24px; }

/* Top Navigation */
.topbar {
  position: sticky;
  top: 0;
  z-index: 50;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  background: rgba(7, 9, 14, 0.84);
  border-bottom: 1px solid var(--line);
}
.topbar-inner {
  max-width: 1240px;
  margin: 0 auto;
  padding: 0 24px;
  min-height: 64px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-weight: 700;
  font-size: 16px;
  letter-spacing: -0.4px;
  white-space: nowrap;
}
.brand-mark {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: linear-gradient(145deg, #121926, #0a0e16);
  border: 1px solid var(--line-bright);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.06);
}
.pill-apache {
  font: 600 11px/1 var(--mono);
  padding: 4px 8px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.1);
  border: 1px solid rgba(56, 189, 248, 0.28);
  color: var(--cyan);
  letter-spacing: 0;
}
.nav-links {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
}
.nav-link {
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  transition: color 0.15s, background 0.15s;
  white-space: nowrap;
}
.nav-link:hover { color: var(--ink); background: rgba(255,255,255,0.04); }
.nav-link.fleet-cta {
  color: var(--ink);
  background: var(--bg-elev);
  border: 1px solid var(--line-bright);
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.nav-link.fleet-cta:hover { border-color: var(--cyan); }
.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--emerald);
  box-shadow: 0 0 8px var(--emerald);
}
.nav-link.gh-btn {
  color: #fef3c7;
  border: 1px solid rgba(245, 158, 11, 0.55);
  background: linear-gradient(180deg, rgba(245, 158, 11, 0.2) 0%, rgba(13, 17, 24, 0.88) 100%);
  font-weight: 650;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.nav-link.gh-btn:hover { border-color: var(--amber); background: rgba(245, 158, 11, 0.28); color: #ffffff; }
.btn-star {
  background: linear-gradient(180deg, #fbbf24 0%, #d97706 100%);
  border-color: #fbbf24;
  color: #140c00;
  font-weight: 700;
  box-shadow: 0 8px 24px rgba(245, 158, 11, 0.24);
}
.btn-star:hover { filter: brightness(1.07); border-color: #fde68a; color: #140c00; background: linear-gradient(180deg, #fcd34d 0%, #d97706 100%); }

/* Hero */
.hero { padding: 56px 0 36px; }
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(13, 17, 24, 0.9);
  border: 1px solid var(--line-bright);
  font-size: 12px;
  color: var(--ink-dim);
  margin-bottom: 20px;
}
.eyebrow code { color: var(--cyan); font-size: 11.5px; }
.hero h1 {
  margin: 0 0 18px;
  font-size: clamp(32px, 5vw, 54px);
  line-height: 1.08;
  letter-spacing: -1.8px;
  font-weight: 750;
  max-width: 920px;
  background: linear-gradient(180deg, #ffffff 0%, #c6d2e3 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.hero-sub {
  margin: 0 0 28px;
  max-width: 780px;
  font-size: 16.5px;
  line-height: 1.6;
  color: var(--muted);
}
.hero-sub strong { color: var(--ink-dim); font-weight: 600; }

/* Install Bar */
.install-box {
  background: var(--bg-elev);
  border: 1px solid var(--line-bright);
  border-radius: 14px;
  overflow: hidden;
  max-width: 880px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255,255,255,0.04);
}
.install-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 8px 10px;
  background: rgba(7, 9, 14, 0.55);
  border-bottom: 1px solid var(--line);
  overflow-x: auto;
}
.install-tab {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 550;
  color: var(--muted);
  white-space: nowrap;
  transition: all 0.15s;
}
.install-tab:hover { color: var(--ink); }
.install-tab.active {
  background: var(--bg-well);
  border-color: var(--line-bright);
  color: var(--cyan);
}
.install-cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
}
.cmd-prompt {
  color: var(--muted);
  user-select: none;
  font-family: var(--mono);
  margin-right: 8px;
}
.install-code {
  flex: 1;
  font-size: 13px;
  color: var(--ink);
  overflow-x: auto;
  white-space: nowrap;
  scrollbar-width: thin;
}
.copy-btn {
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  border-radius: 8px;
  padding: 8px 14px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  transition: all 0.15s;
}
.copy-btn:hover { border-color: var(--cyan); background: var(--bg-hover); }
.copy-btn.copied {
  border-color: rgba(16, 185, 129, 0.6);
  background: rgba(16, 185, 129, 0.14);
  color: var(--emerald);
}
.install-note {
  padding: 8px 16px 11px;
  border-top: 1px solid rgba(27, 34, 48, 0.6);
  font-size: 12px;
  color: var(--muted);
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.hero-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 20px;
  flex-wrap: wrap;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px;
  border-radius: 9px;
  font-size: 13.5px;
  font-weight: 600;
  border: 1px solid var(--line-bright);
  background: var(--bg-elev);
  color: var(--ink);
  transition: all 0.15s;
}
.btn:hover { border-color: var(--cyan); background: var(--bg-well); }
.btn-primary {
  background: linear-gradient(180deg, #38bdf8 0%, #0284c7 100%);
  border-color: #38bdf8;
  color: #041019;
}
.btn-primary:hover { filter: brightness(1.08); color: #041019; }

/* Proof Stats Strip */
.proof-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 30px 0 12px;
}
.proof-card {
  background: rgba(13, 17, 24, 0.82);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 14px 16px;
}
.proof-val {
  font: 700 22px/1.2 var(--mono);
  color: var(--ink);
  letter-spacing: -0.6px;
}
.proof-val.accent-cyan { color: var(--cyan); }
.proof-val.accent-violet { color: #a78bfa; }
.proof-val.accent-emerald { color: var(--emerald); }
.proof-lbl { font-size: 12px; color: var(--muted); margin-top: 3px; }

/* Section Layout */
section.block { padding: 38px 0; }
.section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}
.section-tag {
  font: 600 11px/1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 1px;
  color: var(--cyan);
  margin-bottom: 8px;
}
.section-head h2 {
  margin: 0;
  font-size: clamp(22px, 3vw, 30px);
  letter-spacing: -0.8px;
}
.section-head p { margin: 6px 0 0; color: var(--muted); max-width: 660px; }

/* Interactive Live Silicon Slicer */
.slicer-shell {
  background: var(--bg-elev);
  border: 1px solid var(--line-bright);
  border-radius: 16px;
  padding: 22px;
  box-shadow: 0 24px 64px rgba(0,0,0,0.5), inset 0 1px 0 rgba(255,255,255,0.04);
}
.slicer-controls-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.hw-group, .mode-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ctrl-pill {
  background: var(--bg-well);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 7px 11px;
  font-size: 12px;
  font-weight: 600;
  color: var(--muted);
  transition: all 0.15s;
}
.ctrl-pill:hover { color: var(--ink); border-color: var(--line-bright); }
.ctrl-pill.active {
  background: rgba(56, 189, 248, 0.13);
  border-color: var(--cyan);
  color: var(--ink);
}
.ctrl-pill.mode-fabric.active {
  background: rgba(139, 92, 246, 0.16);
  border-color: var(--violet);
  color: #ddd6fe;
}
.slicer-grid {
  display: grid;
  grid-template-columns: 1.18fr 0.82fr;
  gap: 20px;
  margin-top: 20px;
}
.silicon-panel {
  background: rgba(7, 9, 14, 0.6);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 18px;
}
.silicon-meta-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.silicon-title {
  font-weight: 650;
  font-size: 14px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.silicon-kpis {
  display: flex;
  gap: 12px;
  font: 600 12px/1 var(--mono);
  flex-wrap: wrap;
}
.kpi-chip {
  padding: 5px 9px;
  border-radius: 6px;
  background: var(--bg-well);
  border: 1px solid var(--line);
}
.hbm-bar-wrap {
  position: relative;
  margin: 10px 0 8px;
}
.hbm-bar {
  height: 40px;
  border-radius: 9px;
  background: #0a0e15;
  border: 1px solid var(--line-bright);
  display: flex;
  overflow: hidden;
  position: relative;
}
.hbm-seg {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 11px/1 var(--mono);
  color: #061018;
  border-right: 1px solid rgba(7, 9, 14, 0.65);
  transition: width 0.22s ease, filter 0.15s;
  overflow: hidden;
  white-space: nowrap;
  padding: 0 6px;
}
.hbm-seg.rogue-flash {
  animation: roguePulse 0.45s ease-in-out 3;
}
@keyframes roguePulse {
  0%, 100% { filter: brightness(1); }
  50% { filter: brightness(1.45); box-shadow: inset 0 0 0 2px #fff; }
}
.hbm-phys-marker {
  position: absolute;
  top: -5px;
  bottom: -5px;
  width: 2px;
  background: var(--amber);
  pointer-events: none;
  z-index: 4;
}
.hbm-phys-label {
  position: absolute;
  top: -19px;
  transform: translateX(-50%);
  font: 600 10px/1 var(--mono);
  color: var(--amber);
  white-space: nowrap;
}
.hbm-legend {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--muted);
  margin-bottom: 14px;
  flex-wrap: wrap;
  gap: 8px;
}

/* SM Partition Grid */
.sm-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 12px;
  color: var(--muted);
  margin: 12px 0 7px;
  gap: 8px;
  flex-wrap: wrap;
}
.sm-grid {
  display: grid;
  grid-template-columns: repeat(18, minmax(0, 1fr));
  gap: 4px;
  padding: 10px;
  border-radius: 9px;
  background: #080b11;
  border: 1px solid var(--line);
}
.sm-cell {
  height: 14px;
  border-radius: 3px;
  background: #161d2a;
  transition: background 0.2s;
}

/* Workload Slice Rows */
.slices-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin-top: 14px;
}
.slice-row {
  background: var(--bg-elev);
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 12px;
  display: grid;
  grid-template-columns: minmax(140px, 1.2fr) minmax(130px, 1.4fr) auto;
  align-items: center;
  gap: 10px;
}
.slice-row.rogue-target {
  border-color: var(--rose);
  box-shadow: 0 0 0 1px rgba(239, 68, 68, 0.35);
}
.slice-id-col {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.slice-swatch {
  width: 10px;
  height: 26px;
  border-radius: 4px;
  flex-shrink: 0;
}
.slice-name-txt {
  font-weight: 600;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.slice-role-txt {
  font-size: 11px;
  color: var(--muted);
}
.slice-slider-col {
  display: flex;
  align-items: center;
  gap: 8px;
}
.slice-slider-col input[type="range"] {
  width: 100%;
  accent-color: var(--cyan);
  cursor: pointer;
}
.slice-actions-col {
  display: flex;
  align-items: center;
  gap: 5px;
}
.gib-badge {
  font: 650 12px/1 var(--mono);
  min-width: 56px;
  text-align: right;
  color: var(--ink);
}
.mini-btn {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 1px solid var(--line-bright);
  background: var(--bg-well);
  color: var(--ink-dim);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font: 600 13px/1 var(--mono);
  padding: 0;
}
.mini-btn:hover { border-color: var(--cyan); color: var(--ink); }
.mini-btn.del:hover { border-color: var(--rose); color: var(--rose); }

.slicer-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 14px;
  flex-wrap: wrap;
}
.btn-oom {
  background: rgba(239, 68, 68, 0.12);
  border: 1px solid rgba(239, 68, 68, 0.45);
  color: #fca5a5;
  padding: 8px 13px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 650;
}
.btn-oom:hover { background: rgba(239, 68, 68, 0.22); border-color: var(--rose); color: #fff; }
.btn-add-slice {
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  color: var(--cyan);
  padding: 8px 13px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 650;
}
.btn-add-slice:hover { border-color: var(--cyan); background: var(--bg-hover); }

.oom-receipt {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  background: rgba(16, 185, 129, 0.08);
  border: 1px solid rgba(16, 185, 129, 0.38);
  font-size: 12.5px;
  line-height: 1.5;
  color: #d1fae5;
}
.oom-receipt[hidden] { display: none !important; }
.oom-receipt strong { color: var(--emerald); font-family: var(--mono); }

/* Live Config Output Panel */
.config-panel {
  background: #080b11;
  border: 1px solid var(--line);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.config-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 10px;
  background: rgba(13, 17, 24, 0.9);
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}
.cfg-tab-group { display: flex; gap: 4px; flex-wrap: wrap; }
.cfg-tab {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 5px 10px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--muted);
}
.cfg-tab:hover { color: var(--ink); }
.cfg-tab.active {
  background: var(--bg-well);
  border-color: var(--line-bright);
  color: var(--cyan);
}
.config-pre {
  margin: 0;
  padding: 14px 16px;
  font: 12px/1.55 var(--mono);
  color: #d8e2f0;
  overflow: auto;
  max-height: 430px;
  flex: 1;
  white-space: pre;
}

/* Pillars Grid */
.pillars-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.pillar-card {
  background: var(--bg-elev);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 20px 22px;
}
.pillar-card h3 {
  margin: 0 0 8px;
  font-size: 16.5px;
  letter-spacing: -0.3px;
  display: flex;
  align-items: center;
  gap: 9px;
}
.pillar-card p { margin: 0 0 12px; color: var(--muted); font-size: 13.5px; }
.pillar-metric {
  font: 600 12px/1.4 var(--mono);
  color: var(--cyan);
  padding: 7px 10px;
  border-radius: 8px;
  background: rgba(56, 189, 248, 0.07);
  border: 1px solid rgba(56, 189, 248, 0.2);
  display: inline-block;
}

/* Comparison Matrix Table */
.matrix-wrap {
  background: var(--bg-elev);
  border: 1px solid var(--line-bright);
  border-radius: 14px;
  overflow-x: auto;
}
table.matrix {
  width: 100%;
  border-collapse: collapse;
  min-width: 780px;
  font-size: 13px;
}
.matrix th, .matrix td {
  padding: 13px 16px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}
.matrix thead th {
  background: rgba(7, 9, 14, 0.75);
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.2px;
}
.matrix th.col-nodus, .matrix td.col-nodus {
  background: rgba(56, 189, 248, 0.055);
  border-left: 1px solid rgba(56, 189, 248, 0.24);
  border-right: 1px solid rgba(56, 189, 248, 0.24);
}
.matrix tbody tr:last-child td { border-bottom: none; }
.tag-yes { color: var(--emerald); font-weight: 650; }
.tag-warn { color: var(--amber); font-weight: 600; }
.tag-no { color: var(--muted); }

/* Editions Strip */
.editions-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.edition-card {
  background: var(--bg-elev);
  border: 1px solid var(--line);
  border-radius: 14px;
  padding: 20px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}
.edition-card.featured {
  border-color: rgba(139, 92, 246, 0.55);
  background: linear-gradient(180deg, rgba(139, 92, 246, 0.09) 0%, var(--bg-elev) 55%);
}
.edition-card h3 { margin: 6px 0 8px; font-size: 17px; }
.edition-price { font: 700 13px/1 var(--mono); color: var(--cyan); }
.edition-card.featured .edition-price { color: #c4b5fd; }
.edition-card ul {
  margin: 12px 0 16px;
  padding-left: 18px;
  color: var(--ink-dim);
  font-size: 13px;
}
.edition-card li { margin-bottom: 6px; }

/* Footer */
footer.site-footer {
  margin-top: 44px;
  border-top: 1px solid var(--line);
  padding: 28px 0 40px;
  color: var(--muted);
  font-size: 12.5px;
}
.footer-inner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.footer-links { display: flex; gap: 16px; flex-wrap: wrap; }
.footer-links a:hover { color: var(--ink); }

@media (max-width: 980px) {
  .slicer-grid { grid-template-columns: 1fr; }
  .proof-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .editions-grid { grid-template-columns: 1fr; }
  .pillars-grid { grid-template-columns: 1fr; }
  .nav-links .hide-md { display: none; }
}
@media (max-width: 680px) {
  .container, .topbar-inner { padding: 0 14px; }
  .topbar-inner { padding-top: 8px; padding-bottom: 8px; min-height: 56px; }
  .nav-links .hide-sm { display: none; }
  .hero { padding: 34px 0 24px; }
  .slicer-shell { padding: 14px; }
  .slice-row { grid-template-columns: 1fr; gap: 8px; }
  .proof-strip { grid-template-columns: 1fr 1fr; gap: 8px; }
  .sm-grid { grid-template-columns: repeat(12, minmax(0, 1fr)); }
  .install-cmd-row { flex-direction: column; align-items: stretch; }
  .copy-btn { width: 100%; text-align: center; }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <a href="/" class="brand" aria-label="open-vgpu home">
      <span class="brand-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 100 100" fill="none">
          <path d="M14 50H86" stroke="#eef2f8" stroke-width="8" stroke-linecap="round"/>
          <circle cx="50" cy="50" r="15" fill="#0d1118" stroke="#38bdf8" stroke-width="8"/>
        </svg>
      </span>
      <span>open-vgpu</span>
      <span class="pill-apache">Apache-2.0</span>
    </a>
    <nav class="nav-links" aria-label="Primary">
      <a class="nav-link hide-sm" href="#slicer">Slicer</a>
      <a class="nav-link hide-md" href="#why">Architecture</a>
      <a class="nav-link hide-sm" href="#compare">vs SkyPilot &amp; HAMi</a>
      <a class="nav-link" href="/guides">Migration Guides</a>
      <a class="nav-link hide-md" href="/telemetry">Telemetry</a>
      <a class="nav-link fleet-cta" href="/fleet"><span class="pulse-dot" aria-hidden="true"></span>Live Fleet Console</a>
      <a class="nav-link gh-btn" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">★ Star on GitHub</a>
    </nav>
  </div>
</header>

<main class="container">
  <section class="hero">
    <div class="eyebrow">
      <span>Silicon-verified on <strong>A100 · RTX 4090 · H100 · Blackwell</strong></span>
      <span>·</span>
      <code>libopenvgpu.so (+0.08% p50)</code>
    </div>
    <h1>Slice every GPU. Pack 4–8× more AI workloads on the hardware you already own.</h1>
    <p class="hero-sub">
      <strong>open-vgpu</strong> partitions any NVIDIA GPU into isolated, hard-fenced VRAM slices across PyTorch, vLLM, SGLang, Triton, and Kubernetes — with <strong>zero CUDA SDK headers</strong> and zero code changes. Unlock <strong>Nodus Fabric</strong> in one command for CUDA 12.8 Dual Green Contexts and <strong>135.6% CUDA VMM memory ballooning</strong>.
    </p>

    <div class="install-box" role="region" aria-label="Quick install commands">
      <div class="install-tabs" role="tablist">
        <button type="button" class="install-tab active" data-tab="curl" role="tab" aria-selected="true">Quick Install (curl)</button>
        <button type="button" class="install-tab" data-tab="pypi" role="tab" aria-selected="false">PyPI / uv</button>
        <button type="button" class="install-tab" data-tab="helm" role="tab" aria-selected="false">Kubernetes Helm (OCI)</button>
        <button type="button" class="install-tab" data-tab="cdi" role="tab" aria-selected="false">Docker CDI</button>
      </div>
      <div class="install-cmd-row">
        <code class="install-code"><span class="cmd-prompt">$</span><span id="install-cmd-text">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh</span></code>
        <button type="button" class="copy-btn" id="install-copy-btn">Copy command</button>
      </div>
      <div class="install-note">
        <span id="install-tab-caption">Builds zero-header C11 libopenvgpu.so (&lt;0.5s with stock gcc) and installs open-vgpu + vgpu CLI.</span>
        <a href="/telemetry" style="color:var(--cyan)">Zero-IP opt-out telemetry spec →</a>
      </div>
    </div>

    <div class="hero-actions">
      <a class="btn btn-star" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">★ Star nodus-compute/open-vgpu on GitHub</a>
      <a class="btn btn-primary" href="/fleet">Open Live Fleet Console (/fleet) →</a>
      <a class="btn" href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb" target="_blank" rel="noreferrer">▶ Free Colab GPU Demo</a>
      <a class="btn" href="/guides">Migration Guides (/guides)</a>
    </div>

    <div class="proof-strip" aria-label="Verified silicon metrics">
      <div class="proof-card">
        <div class="proof-val accent-cyan">+0.08%</div>
        <div class="proof-lbl">Kernel launch p50 overhead (2.380 µs vs 2.378 µs native, 32× faster lookup than HAMi)</div>
      </div>
      <div class="proof-card">
        <div class="proof-val accent-emerald">24 / 24</div>
        <div class="proof-lbl">CUDA alloc &amp; array APIs × 3 lookup doors + exact slice cuMemGetInfo &amp; NVML</div>
      </div>
      <div class="proof-card">
        <div class="proof-val accent-violet">135.6% HBM</div>
        <div class="proof-lbl">Verified 108 GiB multi-model peak on 80 GiB H100 via Nodus Fabric 2 MiB VMM ballooning</div>
      </div>
      <div class="proof-card">
        <div class="proof-val" id="live-community-stat">${stats.physical_gpus_7d > 0 ? escapeHtml(String(stats.physical_gpus_7d)) + " GPUs" : "93% Solo SM"}</div>
        <div class="proof-lbl" id="live-community-lbl">${stats.physical_gpus_7d > 0 ? escapeHtml(String(stats.active_slices_7d)) + " active community slices · " + escapeHtml(String(stats.human_installs_total)) + " clusters" : "H100 training throughput recovered during vLLM lulls (Dual Green Contexts)"}</div>
      </div>
    </div>
  </section>

  <!-- INTERACTIVE LIVE SILICON SLICER -->
  <section class="block" id="slicer" aria-labelledby="slicer-heading">
    <div class="section-head">
      <div>
        <div class="section-tag">Interactive Live Silicon Slicer</div>
        <h2 id="slicer-heading">Design fractional GPU slices &amp; simulate OOM fault containment</h2>
        <p>Switch silicon, toggle Nodus Fabric VMM ballooning, adjust workload GiB slices, and copy ready-to-run CLI or Kubernetes manifests.</p>
      </div>
    </div>

    <div class="slicer-shell">
      <div class="slicer-controls-top">
        <div class="hw-group" role="group" aria-label="Select GPU hardware">
          <button type="button" class="ctrl-pill hw-btn active" data-hw="h100">H100 80GB · 132 SMs</button>
          <button type="button" class="ctrl-pill hw-btn" data-hw="h200">H200 141GB · 132 SMs</button>
          <button type="button" class="ctrl-pill hw-btn" data-hw="a100">A100 80GB · 108 SMs</button>
          <button type="button" class="ctrl-pill hw-btn" data-hw="rtx4090">RTX 4090 24GB · 128 SMs</button>
        </div>
        <div class="mode-group" role="group" aria-label="Select virtualization engine">
          <button type="button" class="ctrl-pill mode-btn active" data-mode="core">open-vgpu Core (Apache-2.0 · Hard VRAM Fence)</button>
          <button type="button" class="ctrl-pill mode-btn mode-fabric" data-mode="fabric">Nodus Fabric (CUDA 12.8 Dual Green Contexts + 135.6% VMM Ballooning)</button>
        </div>
      </div>

      <div class="slicer-grid">
        <div class="silicon-panel">
          <div class="silicon-meta-bar">
            <div class="silicon-title">
              <span id="slicer-gpu-title">NVIDIA H100 80GB HBM3</span>
              <span class="pill-apache" id="slicer-engine-badge">Hard Fence · 100% Cap</span>
            </div>
            <div class="silicon-kpis">
              <span class="kpi-chip" id="slicer-vram-kpi">74 / 80 GiB</span>
              <span class="kpi-chip" id="slicer-pack-kpi">4.0× density</span>
              <span class="kpi-chip" style="color:var(--emerald)" id="slicer-save-kpi">Save $6.30/hr</span>
            </div>
          </div>

          <div class="hbm-bar-wrap">
            <div class="hbm-phys-label" id="hbm-phys-label" hidden>100% Physical HBM</div>
            <div class="hbm-phys-marker" id="hbm-phys-marker" hidden></div>
            <div class="hbm-bar" id="hbm-bar" aria-label="HBM memory allocation bar"></div>
          </div>
          <div class="hbm-legend">
            <span id="hbm-caption-left">cuMemGetInfo reports exact slice limit to each container (zero host VRAM leak).</span>
            <span id="hbm-caption-right">Free headroom: 6 GiB</span>
          </div>

          <div class="sm-header">
            <span id="sm-grid-title">Streaming Multiprocessor (SM) Partition Grid · 132 SMs</span>
            <span id="sm-grid-mode-note" style="color:var(--cyan)">Static concurrent SM sharing</span>
          </div>
          <div class="sm-grid" id="sm-grid" aria-label="SM partition visualization"></div>

          <div class="slices-list" id="slices-list"></div>

          <div class="slicer-toolbar">
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn-add-slice" id="add-slice-btn">+ Add Workload Slice</button>
              <button type="button" class="btn-oom" id="sim-oom-btn">⚡ Simulate Rogue OOM Spike</button>
            </div>
            <span style="font:600 11.5px/1 var(--mono);color:var(--muted)" id="denials-counter">Contained OOM denials: 0</span>
          </div>

          <div class="oom-receipt" id="oom-receipt" role="status" aria-live="polite" hidden></div>
        </div>

        <!-- Auto-generated Live Config Output -->
        <div class="config-panel">
          <div class="config-tabs">
            <div class="cfg-tab-group" role="tablist">
              <button type="button" class="cfg-tab active" data-cfg="cli">CLI (slice run)</button>
              <button type="button" class="cfg-tab" data-cfg="k8s">Kubernetes Pod YAML</button>
              <button type="button" class="cfg-tab" data-cfg="hami">HAMi Drop-in YAML</button>
            </div>
            <button type="button" class="copy-btn" id="cfg-copy-btn" style="padding:5px 11px;font-size:11.5px">Copy config</button>
          </div>
          <pre class="config-pre" id="cfg-output"></pre>
        </div>
      </div>
    </div>
  </section>

  <!-- WHY OPEN-VGPU ARCHITECTURE PILLARS -->
  <section class="block" id="why" aria-labelledby="why-heading">
    <div class="section-head">
      <div>
        <div class="section-tag">Systems Architecture</div>
        <h2 id="why-heading">Built at the CUDA driver boundary — not another wrapper script</h2>
        <p>Every allocation door, NVML query, and Kubernetes scheduling lifecycle edge case is engineered for deterministic production SLOs.</p>
      </div>
    </div>

    <div class="pillars-grid">
      <article class="pillar-card">
        <h3>1. Zero-CUDA-Header C11 Interposition (<code>libopenvgpu.so</code>)</h3>
        <p>~600 LOC clean-room C11 compiled in &lt;0.5s with stock <code>gcc</code>. Enforces exact per-GPU VRAM budgets across all 8 CUDA allocation APIs (including 2D/3D/mipmapped arrays &amp; async stream pools) and all 3 symbol lookup doors (<code>dlsym</code>, exported symbols, <code>cuGetProcAddress/_v2</code>).</p>
        <span class="pillar-metric">cuMemGetInfo returns exact slice cap · prevents vLLM &amp; SGLang startup OOMs</span>
      </article>
      <article class="pillar-card">
        <h3>2. Production Kubernetes Stack (Device Plugin + K8s 1.32+ DRA)</h3>
        <p>Single-GPU fault isolation ensures one unhealthy card never drops healthy sibling GPUs on an 8-GPU node. Ships with OCI Helm chart, atomic CDI v0.6.0 spec writer, MutatingAdmissionWebhook, and Kueue/Volcano all-or-nothing <code>ScheduleGang</code>.</p>
        <span class="pillar-metric">open-vgpu.nodus.ai/memory-mb · binpack / spread / NVLink / NUMA policies</span>
      </article>
      <article class="pillar-card">
        <h3>3. Nodus Fabric: Dual Green Contexts &amp; 135.6% VMM Ballooning</h3>
        <p>Co-locate latency-critical <code>vLLM</code>/<code>SGLang</code> serving with continuous RL/training. A 5 ns shared-memory beacon switches SMs (<code>32 ↔ 132 SMs</code>) during serving lulls, while <code>2 MiB</code> CUDA VMM physical page remapping packs 108 GiB onto an 80 GiB H100 with 0 OOMs.</p>
        <span class="pillar-metric">+71% training steps vs HAMi · 2.5× vision throughput vs NVIDIA MPS</span>
      </article>
      <article class="pillar-card">
        <h3>4. Instant Fractional Fleet Console — Zero Prometheus Required</h3>
        <p>Run <code>open-vgpu link</code> on any host or DaemonSet to stream live fractional slice telemetry, stranded VRAM diagnostics, and packing savings to <a href="/fleet" style="color:var(--cyan);text-decoration:underline">/fleet</a> using hash-only <code>#key=</code> capability URLs that never leak in HTTP referrers.</p>
        <span class="pillar-metric">SHA-256 hashed tokens · read-only view_key vs node write_token separation</span>
      </article>
    </div>
  </section>

  <!-- COMPETITOR ARCHITECTURE MATRIX -->
  <section class="block" id="compare" aria-labelledby="compare-heading">
    <div class="section-head">
      <div>
        <div class="section-tag">Architecture Comparison</div>
        <h2 id="compare-heading">open-vgpu + Nodus Fabric vs. SkyPilot, dstack, and HAMi + KAI</h2>
        <p>SkyPilot and dstack orchestrate whole VMs/containers across clouds — you can run <code>open-vgpu</code> inside them to pack 4–8× more workloads per node, or replace HAMi-core directly with zero pod YAML changes.</p>
      </div>
    </div>

    <div class="matrix-wrap">
      <table class="matrix">
        <thead>
          <tr>
            <th>Capability</th>
            <th class="col-nodus">open-vgpu + Nodus Fabric</th>
            <th>SkyPilot</th>
            <th>dstack</th>
            <th>HAMi + KAI Scheduler</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Primary Layer &amp; License</strong></td>
            <td class="col-nodus"><strong>Sub-GPU CUDA Virtualization + K8s DRA/Plugin</strong> (Apache-2.0 core + Fabric upgrade)</td>
            <td>Multi-cloud VM &amp; batch job launcher (Apache-2.0)</td>
            <td>Cloud GPU container &amp; fleet orchestrator (MPL-2.0)</td>
            <td>K8s webhook + CMake CUDA hook + scheduler (Apache-2.0)</td>
          </tr>
          <tr>
            <td><strong>Sub-GPU Hard VRAM Fence</strong></td>
            <td class="col-nodus"><span class="tag-yes">Yes · 24/24 CUDA doors</span><br><span class="muted" style="color:var(--muted)">Exact virtualized <code>cuMemGetInfo</code> &amp; NVML · ~600 LOC zero-header C11</span></td>
            <td><span class="tag-no">No sub-GPU VRAM fence</span><br><span style="color:var(--muted)">Relies on whole-GPU, MIG, or unmanaged MPS</span></td>
            <td><span class="tag-no">No sub-GPU VRAM fence</span><br><span style="color:var(--muted)">Whole-GPU or unmanaged container sharing</span></td>
            <td><span class="tag-warn">Partial (~22.7k LOC + CUDA SDK)</span><br><span style="color:var(--muted)">Leaks physical host VRAM in <code>cuMemGetInfo</code> and hits premature OOM on array doors</span></td>
          </tr>
          <tr>
            <td><strong>Kernel &amp; Symbol Overhead</strong></td>
            <td class="col-nodus"><span class="tag-yes">+0.08% launch · 0.088 µs lookup</span></td>
            <td><span class="tag-no">N/A (no CUDA interposition)</span></td>
            <td><span class="tag-no">N/A (no CUDA interposition)</span></td>
            <td><span class="tag-warn">+9.6% launch · 2.918 µs lookup (32× slower)</span></td>
          </tr>
          <tr>
            <td><strong>CUDA 12.8 Green Context SM Isolation</strong></td>
            <td class="col-nodus"><span class="tag-yes">Dual Green Contexts (32 ↔ 132 SMs)</span><br><span style="color:var(--muted)">5 ns shm beacon recovers 93% solo H100 speed in lulls (Nodus Fabric)</span></td>
            <td><span class="tag-no">None</span></td>
            <td><span class="tag-no">None</span></td>
            <td><span class="tag-warn">Coarse legacy token time-slicing</span></td>
          </tr>
          <tr>
            <td><strong>&gt;100% HBM VMM Memory Ballooning</strong></td>
            <td class="col-nodus"><span class="tag-yes">135.6% verified on H100 (0 OOMs)</span><br><span style="color:var(--muted)">2 MiB <code>cuMemMap</code> physical page swapping in ~26 ms / 2 GiB (Nodus Fabric)</span></td>
            <td><span class="tag-no">None (hard OOM at 100%)</span></td>
            <td><span class="tag-no">None (hard OOM at 100%)</span></td>
            <td><span class="tag-no">None (static cap OOM at 100%)</span></td>
          </tr>
          <tr>
            <td><strong>Zero-Prometheus Embedded Fleet UI</strong></td>
            <td class="col-nodus"><span class="tag-yes">1-command <code>open-vgpu link</code> + built-in <code>/ui</code></span><br><span style="color:var(--muted)">Live per-GPU silicon bar, stranded VRAM advisor &amp; Prometheus <code>/metrics</code></span></td>
            <td>Whole-node job dashboard (API server required)</td>
            <td>Server run dashboard (whole-GPU granularity)</td>
            <td><span class="tag-warn">Requires Prometheus + Grafana stack</span></td>
          </tr>
          <tr>
            <td><strong>Drop-in Migration / Interop</strong></td>
            <td class="col-nodus"><span class="tag-yes">Honors HAMi <code>CUDA_DEVICE_MEMORY_LIMIT</code></span> &amp; runs inside SkyPilot / dstack nodes</td>
            <td>Complementary cloud provisioner above <code>open-vgpu</code></td>
            <td>Complementary container runner above <code>open-vgpu</code></td>
            <td>1-line <code>LD_PRELOAD</code> swap to <code>libopenvgpu.so</code></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- OPEN-CORE EDITIONS -->
  <section class="block" aria-labelledby="editions-heading">
    <div class="section-head">
      <div>
        <div class="section-tag">Transparent Model A Open-Core</div>
        <h2 id="editions-heading">Apache-2.0 forever at the core. Elastic silicon when you scale.</h2>
      </div>
    </div>
    <div class="editions-grid">
      <div class="edition-card">
        <div>
          <span class="edition-price">APACHE-2.0 · FREE FOREVER · 100% OFFLINE</span>
          <h3>open-vgpu Core</h3>
          <ul>
            <li>Zero-CUDA-header C11 <code>libopenvgpu.so</code> hard VRAM fencing</li>
            <li>Drop-in HAMi <code>CUDA_DEVICE_MEMORY_LIMIT_0..15</code> compatibility</li>
            <li>Kubernetes Device Plugin, K8s 1.32+ DRA, MutatingWebhook &amp; Helm</li>
            <li>Hardware NVIDIA MIG manager, Rust CLI &amp; <code>open-vgpu link</code> console</li>
          </ul>
        </div>
        <a class="btn" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">Explore Apache-2.0 Repo ↗</a>
      </div>

      <div class="edition-card featured">
        <div>
          <span class="edition-price">FREE WITH IDLE-WINDOW SHARING</span>
          <h3>Nodus Fabric (Shared)</h3>
          <ul>
            <li>Unlock <strong>CUDA 12.8 Dual Green Contexts</strong> (<code>32 ↔ 132 SMs</code>)</li>
            <li>Unlock <strong>135.6% CUDA VMM 2 MiB HBM Ballooning</strong> (0 OOMs)</li>
            <li>Earn payouts on idle GPU windows (&lt;50 ms local owner reclaim)</li>
            <li>4-layer outbound-only mTLS + systemd eBPF <code>IPAddressDeny</code></li>
          </ul>
        </div>
        <a class="btn btn-primary" href="/fleet">Link GPUs &amp; Unlock Fabric →</a>
      </div>

      <div class="edition-card">
        <div>
          <span class="edition-price">PER-GPU / MONTH · 100% AIR-GAPPED</span>
          <h3>Nodus Fabric Enterprise</h3>
          <ul>
            <li>Full Dual Green Contexts &amp; VMM Ballooning with <strong>zero external sharing</strong></li>
            <li>Offline Ed25519 <code>nodus_lic_v1</code> license verification</li>
            <li>Verified HBM zeroization, <code>CC=ON</code> confidential receipts &amp; RBAC</li>
            <li>24/7 systems-engineering SLA for regulated fleets</li>
          </ul>
        </div>
        <a class="btn" href="mailto:enterprise@nodus-compute.ai">Contact enterprise@nodus-compute.ai</a>
      </div>
    </div>
  </section>
</main>

<footer class="site-footer">
  <div class="container footer-inner">
    <div>
      <strong style="color:var(--ink)">open-vgpu</strong> by Nodus Compute · Apache-2.0 Open-Source Core
    </div>
    <div class="footer-links">
      <a href="/guides">Migration Guides</a>
      <a href="/llms-full.txt">llms-full.txt</a>
      <a href="/fleet">Live Fleet Console</a>
      <a href="/telemetry">Telemetry &amp; Privacy</a>
      <a href="/install.sh">install.sh</a>
      <a href="https://research.nodus-compute.ai" target="_blank" rel="noreferrer">Silicon Research ↗</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub (nodus-compute/open-vgpu) ↗</a>
    </div>
  </div>
</footer>

<script${nonceAttr}>
(function () {
  var INITIAL_STATS = ${embeddedStatsJson};

  var INSTALL_COMMANDS = {
    curl: {
      cmd: 'curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh',
      note: 'Builds zero-header C11 libopenvgpu.so (<0.5s with stock gcc) and installs open-vgpu + vgpu CLI.'
    },
    pypi: {
      cmd: 'uv tool install open-vgpu && open-vgpu quickstart',
      note: 'Zero external Python dependencies (Python 3.10+), or run: pip install -U open-vgpu'
    },
    helm: {
      cmd: 'helm install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --version 0.4.0 -n kube-system --set slicesPerGPU=8 --set webhook.enabled=true',
      note: 'Stages libopenvgpu.so automatically onto GPU nodes via initContainer and exposes open-vgpu.ai/gpu.'
    },
    cdi: {
      cmd: 'open-vgpu cdi generate --output /etc/cdi/open-vgpu.yaml && docker run --rm --device open-vgpu.ai/gpu=0:12g pytorch/pytorch:latest nvidia-smi',
      note: 'Generates OCI CDI v0.6.0 specs compatible with Docker 25+, Podman, and containerd.'
    }
  };

  var HARDWARE = {
    h100: { id: 'h100', name: 'NVIDIA H100 80GB HBM3', memGib: 80, sms: 132, rateUsd: 2.10 },
    h200: { id: 'h200', name: 'NVIDIA H200 141GB HBM3e', memGib: 141, sms: 132, rateUsd: 2.80 },
    a100: { id: 'a100', name: 'NVIDIA A100-SXM4 80GB', memGib: 80, sms: 108, rateUsd: 1.35 },
    rtx4090: { id: 'rtx4090', name: 'NVIDIA GeForce RTX 4090 24GB', memGib: 24, sms: 128, rateUsd: 0.55 }
  };

  var PALETTE = ['#38bdf8', '#8b5cf6', '#10b981', '#f59e0b', '#f472b6', '#60a5fa', '#34d399', '#fb923c'];

  var EXTRA_WORKLOADS = [
    { name: 'SGLang DeepSeek-R1', role: 'Reasoning Serving · SLO', cmd: 'python3 -m sglang.launch_server --model deepseek-r1-distill', gib80: 18, gib24: 5 },
    { name: 'Triton BGE-Reranker', role: 'Embedding Microservice', cmd: 'tritonserver --model-repository=/models/bge', gib80: 8, gib24: 2 },
    { name: 'cuDNN Vision Batch', role: 'ResNet-50 Preprocess', cmd: 'python3 vision_worker.py --batch 128', gib80: 10, gib24: 3 },
    { name: 'CUDA Graph Eval', role: 'Deterministic Benchmark', cmd: 'python3 eval_graphs.py', gib80: 6, gib24: 2 }
  ];

  function defaultSlicesFor(hwId) {
    var small = hwId === 'rtx4090';
    return [
      { id: 's1', name: 'vLLM Qwen3-32B', role: 'Priority LLM Serving', gib: small ? 10 : 36, cmd: 'vllm serve Qwen/Qwen3-32B --port 8000' },
      { id: 's2', name: 'GRPO RL Rollout', role: 'Elastic RL Training', gib: small ? 6 : 20, cmd: 'python3 grpo_rollout.py --steps 5000' },
      { id: 's3', name: 'Whisper-v3 Voice', role: 'Realtime Audio ASR', gib: small ? 4 : 10, cmd: 'python3 whisper_stream.py --port 8081' },
      { id: 's4', name: 'PyTorch Dev Sandbox', role: 'Interactive Notebook', gib: small ? 3 : 8, cmd: 'jupyter lab --no-browser --port 8888' }
    ];
  }

  var state = {
    installTab: 'curl',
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

  // Setup Install Tabs
  var installTabs = document.querySelectorAll('.install-tab');
  for (var i = 0; i < installTabs.length; i++) {
    installTabs[i].addEventListener('click', function () {
      var tab = this.getAttribute('data-tab');
      if (!INSTALL_COMMANDS[tab]) return;
      state.installTab = tab;
      for (var j = 0; j < installTabs.length; j++) {
        var active = installTabs[j].getAttribute('data-tab') === tab;
        installTabs[j].classList.toggle('active', active);
        installTabs[j].setAttribute('aria-selected', active ? 'true' : 'false');
      }
      byId('install-cmd-text').textContent = INSTALL_COMMANDS[tab].cmd;
      byId('install-tab-caption').textContent = INSTALL_COMMANDS[tab].note;
    });
  }

  byId('install-copy-btn').addEventListener('click', function () {
    copyText(INSTALL_COMMANDS[state.installTab].cmd, this, 'Copy command');
  });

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
      lines.push('# Target GPU: ' + hw.name + ' (' + state.slices.length + ' isolated slices, ' + totalGib + ' GiB total)');
      if (state.mode === 'fabric') {
        lines.push('# Enable Nodus Fabric Dual Green Contexts (32 <-> ' + hw.sms + ' SMs) + 135.6% CUDA VMM Ballooning:');
        lines.push('open-vgpu share on --token nodus_et_YOUR_ACCOUNT_TOKEN');
        lines.push('');
      }
      for (var c = 0; c < state.slices.length; c++) {
        var s = state.slices[c];
        lines.push('# Slice ' + (c + 1) + ': ' + s.name + ' (' + s.gib + ' GiB hard cap)');
        lines.push('open-vgpu slice run --gpu 0 --mem ' + s.gib + 'g -- ' + s.cmd);
      }
      lines.push('');
      lines.push('# Stream live fractional slice telemetry to https://vgpu.nodus-compute.ai/fleet:');
      lines.push('open-vgpu link --name ' + hw.id + '-cluster');
      return lines.join('\\n');
    }

    if (state.cfgTab === 'k8s') {
      lines.push('# Kubernetes fractional GPU pods (' + hw.name + ')');
      for (var k = 0; k < state.slices.length; k++) {
        var sk = state.slices[k];
        var memMb = sk.gib * 1024;
        var compPct = Math.max(5, Math.min(100, Math.round((sk.gib / Math.max(1, totalGib)) * 100)));
        if (k > 0) lines.push('---');
        lines.push('apiVersion: v1');
        lines.push('kind: Pod');
        lines.push('metadata:');
        lines.push('  name: ' + slugify(sk.name));
        lines.push('  annotations:');
        lines.push('    open-vgpu.nodus.ai/memory-mb: "' + memMb + '"');
        lines.push('    open-vgpu.nodus.ai/compute-pct: "' + compPct + '"');
        lines.push('    open-vgpu.nodus.ai/policy: "' + (state.mode === 'fabric' ? 'green-context-vmm' : 'binpack') + '"');
        lines.push('spec:');
        lines.push('  restartPolicy: Never');
        lines.push('  containers:');
        lines.push('    - name: worker');
        lines.push('      image: nvcr.io/nvidia/pytorch:25.01-py3');
        lines.push('      command: ["sh", "-c", "' + sk.cmd + '"]');
        lines.push('      resources:');
        lines.push('        limits:');
        lines.push('          open-vgpu.ai/gpu: "1"');
      }
      return lines.join('\\n');
    }

    // HAMi Drop-in Migration YAML
    lines.push('# Zero-manifest-rewrite drop-in replacement for HAMi-core (libvgpu.so -> libopenvgpu.so)');
    lines.push('# Returns exact slice VRAM in cuMemGetInfo & NVML so vLLM / SGLang never OOM on startup');
    for (var h = 0; h < state.slices.length; h++) {
      var sh = state.slices[h];
      lines.push('');
      lines.push('# ' + sh.name + ' (' + sh.gib + ' GiB)');
      lines.push('LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so \\\\');
      lines.push('  CUDA_DEVICE_MEMORY_LIMIT=' + sh.gib + 'g \\\\');
      lines.push('  ' + sh.cmd);
    }
    return lines.join('\\n');
  }

  function renderSlicer() {
    var hw = HARDWARE[state.hw];
    var ceiling = getCeilingGib();
    var totalGib = 0;
    for (var i = 0; i < state.slices.length; i++) totalGib += state.slices[i].gib;

    byId('slicer-gpu-title').textContent = hw.name;
    var badge = byId('slicer-engine-badge');
    if (state.mode === 'fabric') {
      badge.textContent = 'Nodus Fabric · 135.6% VMM (' + ceiling + ' GiB)';
      badge.style.color = '#ddd6fe';
      badge.style.borderColor = 'rgba(139,92,246,0.5)';
      badge.style.background = 'rgba(139,92,246,0.16)';
    } else {
      badge.textContent = 'Hard Fence · 100% Cap (' + hw.memGib + ' GiB)';
      badge.style.color = 'var(--cyan)';
      badge.style.borderColor = 'rgba(56,189,248,0.28)';
      badge.style.background = 'rgba(56,189,248,0.1)';
    }

    var count = state.slices.length;
    var density = count > 0 ? Math.max(1, count).toFixed(1) + '× density' : '0× density';
    var savedHr = Math.max(0, count - 1) * hw.rateUsd;

    byId('slicer-vram-kpi').textContent = totalGib + ' / ' + ceiling + ' GiB';
    byId('slicer-pack-kpi').textContent = density;
    byId('slicer-save-kpi').textContent = 'Save $' + savedHr.toFixed(2) + '/hr';

    // Physical 100% marker when in Nodus Fabric 135.6% VMM mode
    var physMarker = byId('hbm-phys-marker');
    var physLabel = byId('hbm-phys-label');
    if (state.mode === 'fabric') {
      var pctPhys = ((hw.memGib / ceiling) * 100).toFixed(2) + '%';
      physMarker.style.left = pctPhys;
      physLabel.style.left = pctPhys;
      physMarker.hidden = false;
      physLabel.hidden = false;
    } else {
      physMarker.hidden = true;
      physLabel.hidden = true;
    }

    // Render HBM segmented bar
    var bar = byId('hbm-bar');
    while (bar.firstChild) bar.removeChild(bar.firstChild);
    for (var sIdx = 0; sIdx < state.slices.length; sIdx++) {
      var sl = state.slices[sIdx];
      var seg = document.createElement('div');
      seg.className = 'hbm-seg' + (state.rogueSliceId === sl.id ? ' rogue-flash' : '');
      var widthPct = Math.max(2, (sl.gib / ceiling) * 100);
      seg.style.width = widthPct.toFixed(2) + '%';
      seg.style.background = PALETTE[sIdx % PALETTE.length];
      seg.title = sl.name + ': ' + sl.gib + ' GiB';
      seg.textContent = widthPct >= 9 ? (sl.gib + 'G') : '';
      bar.appendChild(seg);
    }

    var freeGib = Math.max(0, ceiling - totalGib);
    if (state.mode === 'fabric' && totalGib > hw.memGib) {
      byId('hbm-caption-left').textContent = 'VMM Ballooning active: ' + (totalGib - hw.memGib) + ' GiB paged cleanly via 2 MiB cuMemMap (~26 ms / 2 GiB, 0 OOMs).';
    } else {
      byId('hbm-caption-left').textContent = 'cuMemGetInfo reports exact slice limit to each container (zero host VRAM leak).';
    }
    byId('hbm-caption-right').textContent = 'Available headroom: ' + freeGib + ' GiB';

    // Render SM Grid (36 cells representing hw.sms SMs)
    byId('sm-grid-title').textContent = 'Streaming Multiprocessor (SM) Partition Grid · ' + hw.sms + ' SMs';
    var smNote = byId('sm-grid-mode-note');
    if (state.mode === 'fabric') {
      smNote.textContent = 'Dual Green Contexts: 32 <-> ' + hw.sms + ' SMs elastic lull reclaim (5 ns shm beacon)';
      smNote.style.color = '#c4b5fd';
    } else {
      smNote.textContent = 'Hard VRAM isolation · concurrent SM execution';
      smNote.style.color = 'var(--cyan)';
    }

    var smGrid = byId('sm-grid');
    while (smGrid.firstChild) smGrid.removeChild(smGrid.firstChild);
    var totalCells = 36;
    var cellAssignments = [];
    for (var cIdx = 0; cIdx < state.slices.length; cIdx++) {
      var cellsForSlice = Math.max(1, Math.round((state.slices[cIdx].gib / ceiling) * totalCells));
      for (var n = 0; n < cellsForSlice && cellAssignments.length < totalCells; n++) {
        cellAssignments.push(PALETTE[cIdx % PALETTE.length]);
      }
    }
    for (var cell = 0; cell < totalCells; cell++) {
      var div = document.createElement('div');
      div.className = 'sm-cell';
      if (cell < cellAssignments.length) {
        div.style.background = cellAssignments[cell];
      }
      smGrid.appendChild(div);
    }

    // Render Slice Rows
    var list = byId('slices-list');
    while (list.firstChild) list.removeChild(list.firstChild);

    state.slices.forEach(function (slice, idx) {
      var row = document.createElement('div');
      row.className = 'slice-row' + (state.rogueSliceId === slice.id ? ' rogue-target' : '');

      var idCol = document.createElement('div');
      idCol.className = 'slice-id-col';
      var swatch = document.createElement('span');
      swatch.className = 'slice-swatch';
      swatch.style.background = PALETTE[idx % PALETTE.length];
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
      idCol.appendChild(swatch);
      idCol.appendChild(textWrap);

      var sliderCol = document.createElement('div');
      sliderCol.className = 'slice-slider-col';
      var range = document.createElement('input');
      range.type = 'range';
      range.min = '1';
      range.max = String(Math.max(4, ceiling - Math.max(0, state.slices.length - 1)));
      range.value = String(slice.gib);
      range.setAttribute('aria-label', slice.name + ' GiB allocation');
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

      var actCol = document.createElement('div');
      actCol.className = 'slice-actions-col';
      var gibBadge = document.createElement('span');
      gibBadge.className = 'gib-badge';
      gibBadge.textContent = slice.gib + ' GiB';

      var minusBtn = document.createElement('button');
      minusBtn.type = 'button';
      minusBtn.className = 'mini-btn';
      minusBtn.textContent = '-';
      minusBtn.setAttribute('aria-label', 'Decrease ' + slice.name + ' GiB');
      minusBtn.addEventListener('click', function () {
        if (slice.gib > 1) {
          slice.gib -= 1;
          renderSlicer();
        }
      });

      var plusBtn = document.createElement('button');
      plusBtn.type = 'button';
      plusBtn.className = 'mini-btn';
      plusBtn.textContent = '+';
      plusBtn.setAttribute('aria-label', 'Increase ' + slice.name + ' GiB');
      plusBtn.addEventListener('click', function () {
        var others = 0;
        for (var m = 0; m < state.slices.length; m++) {
          if (state.slices[m].id !== slice.id) others += state.slices[m].gib;
        }
        if (others + slice.gib + 1 <= getCeilingGib()) {
          slice.gib += 1;
          renderSlicer();
        }
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn del';
      delBtn.textContent = '×';
      delBtn.setAttribute('aria-label', 'Remove ' + slice.name);
      delBtn.addEventListener('click', function () {
        if (state.slices.length <= 1) return;
        state.slices = state.slices.filter(function (x) { return x.id !== slice.id; });
        renderSlicer();
      });

      actCol.appendChild(gibBadge);
      actCol.appendChild(minusBtn);
      actCol.appendChild(plusBtn);
      actCol.appendChild(delBtn);

      row.appendChild(idCol);
      row.appendChild(sliderCol);
      row.appendChild(actCol);
      list.appendChild(row);
    });

    byId('cfg-output').textContent = buildConfigText();
  }

  // Hardware buttons
  var hwBtns = document.querySelectorAll('.hw-btn');
  for (var h = 0; h < hwBtns.length; h++) {
    hwBtns[h].addEventListener('click', function () {
      var nextHw = this.getAttribute('data-hw');
      if (!HARDWARE[nextHw]) return;
      var prevSmall = state.hw === 'rtx4090';
      var nextSmall = nextHw === 'rtx4090';
      state.hw = nextHw;
      for (var j = 0; j < hwBtns.length; j++) {
        hwBtns[j].classList.toggle('active', hwBtns[j].getAttribute('data-hw') === nextHw);
      }
      if (prevSmall !== nextSmall) {
        state.slices = defaultSlicesFor(nextHw);
      } else {
        clampSlicesToCeiling();
      }
      byId('oom-receipt').hidden = true;
      state.rogueSliceId = null;
      renderSlicer();
    });
  }

  // Engine mode buttons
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

  // Config tab buttons
  var cfgBtns = document.querySelectorAll('.cfg-tab');
  for (var c = 0; c < cfgBtns.length; c++) {
    cfgBtns[c].addEventListener('click', function () {
      state.cfgTab = this.getAttribute('data-cfg') || 'cli';
      for (var j = 0; j < cfgBtns.length; j++) {
        cfgBtns[j].classList.toggle('active', cfgBtns[j].getAttribute('data-cfg') === state.cfgTab);
      }
      byId('cfg-output').textContent = buildConfigText();
    });
  }

  byId('cfg-copy-btn').addEventListener('click', function () {
    copyText(byId('cfg-output').textContent, this, 'Copy config');
  });

  // Add Workload Slice
  byId('add-slice-btn').addEventListener('click', function () {
    if (state.slices.length >= 8) return;
    var ceiling = getCeilingGib();
    var used = 0;
    for (var i = 0; i < state.slices.length; i++) used += state.slices[i].gib;
    var free = ceiling - used;
    if (free < 1) {
      // Reclaim 2 GiB from largest slice if needed so button always feels responsive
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
      role: tmpl.role,
      gib: Math.max(1, Math.min(free, targetGib)),
      cmd: tmpl.cmd
    });
    renderSlicer();
  });

  // Simulate Rogue OOM Spike
  byId('sim-oom-btn').addEventListener('click', function () {
    if (state.slices.length === 0) return;
    var rogue = state.slices[state.slices.length - 1];
    var neighbors = [];
    for (var i = 0; i < state.slices.length - 1; i++) neighbors.push(state.slices[i].name);
    state.oomCount += 1;
    state.rogueSliceId = rogue.id;
    byId('denials-counter').textContent = 'Contained OOM denials: ' + state.oomCount;

    var receipt = byId('oom-receipt');
    while (receipt.firstChild) receipt.removeChild(receipt.firstChild);
    var strong = document.createElement('strong');
    strong.textContent = '[FAULT CONTAINED <0.1ms] ';
    receipt.appendChild(strong);
    var msg = 'libopenvgpu.so intercepted rogue +48 GiB cuMemAllocAsync inside "' + rogue.name +
      '" (capped at ' + rogue.gib + ' GiB) in 0.088 µs and returned CUDA_ERROR_OUT_OF_MEMORY strictly to that container. ' +
      (neighbors.length > 0
        ? 'Neighbor workloads (' + neighbors.join(', ') + ') maintained 99.9% SLO with 0 crashes.'
        : 'Host GPU remained 100% healthy with 0 driver resets.');
    receipt.appendChild(document.createTextNode(msg));
    receipt.hidden = false;

    renderSlicer();
    setTimeout(function () {
      state.rogueSliceId = null;
      renderSlicer();
    }, 1600);
  });

  // Hydrate live public telemetry quietly if non-zero stats exist
  if (!INITIAL_STATS.physical_gpus_7d) {
    fetch('/api/v1/telemetry/public').then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (d) {
      if (d && d.ok && d.physical_gpus_7d > 0) {
        byId('live-community-stat').textContent = d.physical_gpus_7d + ' GPUs';
        byId('live-community-lbl').textContent =
          d.active_slices_7d + ' active community slices · ' + d.human_installs_total + ' clusters';
      }
    }).catch(function () {});
  }

  renderSlicer();
})();
</script>
</body>
</html>`;
}
