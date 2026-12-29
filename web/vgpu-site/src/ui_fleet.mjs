// GET /fleet & GET /telemetry — Live Fractional-GPU Fleet Console & Zero-PII Telemetry Documentation
// Pure zero-dependency ESM with strict DOM textContent rendering and zero external CDNs.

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

export function renderFleetHTML(nonce = "") {
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="description" content="open-vgpu Live GPU Fleet Console — Pool summary, per-GPU HBM silicon allocation, expandable slice drill-down, and 1-click K8s or CLI slice launcher.">
<title>Live GPU Fleet Console · open-vgpu | Nodus Compute</title>
<style>
:root {
  color-scheme: light;
  --bg: #fbfbf8;
  --paper: #ffffff;
  --bg-elev: #ffffff;
  --bg-well: #f2f4ef;
  --bg-hover: #edf1e8;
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
html { font-size: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 0.84375rem/1.55 var(--sans);
  -webkit-font-smoothing: antialiased;
  min-height: 100vh;
}
h1, h2, h3 {
  font-family: var(--serif);
  font-weight: 400;
  color: var(--ink);
  text-wrap: balance;
}
h1 em, h2 em {
  font-style: italic;
  color: var(--accent);
}
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); }
[hidden] { display: none !important; }
.container { max-width: 1280px; margin: 0 auto; padding: 0 24px 56px; }

/* Compact Single-Row Topbar (< 12% viewport height) */
.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  background: rgba(251, 251, 248, 0.94);
  border-bottom: 1px solid var(--line);
}
.topbar-inner {
  max-width: 1280px;
  margin: 0 auto;
  padding: 0 24px;
  min-height: 54px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.brand-group { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; min-width: 0; }
.brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.brand-wordmark {
  font: 400 1.32rem/1 var(--serif);
  letter-spacing: -0.04em;
  color: var(--ink);
}
.brand-route {
  color: var(--muted);
  font: 500 0.75rem/1 var(--mono);
}
.mode-badge {
  font: 500 0.66rem/1 var(--mono);
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid #d9b98b;
  background: #fcf6ec;
  color: var(--amber);
  white-space: nowrap;
  letter-spacing: 0.02em;
}
.mode-badge.live {
  border-color: #aed69a;
  background: var(--accent-soft);
  color: var(--accent);
}
.top-controls {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.nav-link {
  font-size: 0.78rem;
  color: var(--muted);
  padding: 5px 8px;
  border-radius: 5px;
}
.nav-link:hover { color: var(--ink); background: var(--bg-well); }
.freshness-txt {
  font: 500 0.7rem/1 var(--mono);
  color: var(--muted);
  padding: 0 4px;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 5px;
  border: 1px solid var(--line-bright);
  background: var(--paper);
  color: var(--ink);
  font-size: 0.75rem;
  font-weight: 500;
  transition: background 0.14s, border-color 0.14s, color 0.14s;
  white-space: nowrap;
}
.btn:hover { border-color: var(--ink); background: var(--bg-well); }
.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.btn-primary:hover { background: #245811; border-color: #245811; color: #ffffff; }

/* Editorial Fleet Header */
.fleet-header {
  padding: 24px 0 16px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--rule-ink);
  margin-bottom: 16px;
}
.eyebrow-kicker {
  display: inline-block;
  font: 600 0.68rem/1.1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.11em;
  color: var(--accent);
  border-left: 2px solid var(--accent);
  padding-left: 8px;
  margin-bottom: 7px;
}
.fleet-header h1 {
  margin: 0;
  font-size: clamp(1.65rem, 2.8vw, 2.25rem);
  line-height: 1.08;
  letter-spacing: -0.042em;
}
.fleet-sub {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 0.85rem;
  max-width: 68ch;
}

.alert-banner {
  margin-bottom: 14px;
  padding: 11px 14px;
  border-radius: 6px;
  background: #fef3f2;
  border: 1px solid #e3a29c;
  color: var(--rose);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

/* 5-Metric Executive KPI Strip */
.exec-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}
.metric-card {
  background: var(--paper);
  border: 1px solid var(--line);
  border-top: 2px solid var(--rule-ink);
  border-radius: 5px;
  padding: 12px 14px;
}
.metric-card.accent-top { border-top-color: var(--accent); }
.metric-lbl {
  font: 500 0.66rem/1.2 var(--mono);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.metric-val {
  font: 400 1.65rem/1.12 var(--serif);
  margin: 6px 0 3px;
  letter-spacing: -0.035em;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.metric-val.cyan { color: var(--accent); }
.metric-val.emerald { color: var(--emerald); }
.metric-val.amber { color: var(--amber); }
.metric-val.violet { color: var(--ink); }
.metric-sub { font-size: 0.72rem; color: var(--muted); }

/* SkyPilot Infra-Inspired Accelerator Pool Strip */
.pool-strip-wrap {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 10px 14px;
  margin-bottom: 12px;
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.pool-strip-label {
  font: 600 0.66rem/1.2 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  white-space: nowrap;
}
.pool-pills {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  flex: 1;
}
.pool-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 6px 11px;
  border-radius: 4px;
  background: var(--bg);
  border: 1px solid var(--line);
  font-size: 0.75rem;
}
.pool-model {
  font: 600 0.74rem/1 var(--mono);
  color: var(--ink);
}
.pool-counts {
  font: 500 0.7rem/1 var(--mono);
  color: var(--accent);
}
.pool-mini-track {
  width: 54px;
  height: 6px;
  border-radius: 999px;
  background: #e5e9e0;
  overflow: hidden;
}
.pool-mini-fill {
  height: 100%;
  background: var(--accent);
}
.pool-vram {
  font: 400 0.69rem/1 var(--mono);
  color: var(--muted);
}

/* Quiet Single-Line Capacity Advisor Bar */
.advisor-banner {
  margin-bottom: 18px;
  padding: 10px 14px;
  border-radius: 5px;
  background: #f5f9f2;
  border: 1px solid #c5dcb8;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.advisor-copy {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.advisor-title {
  font: 600 0.68rem/1.2 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--accent);
  white-space: nowrap;
}
.advisor-desc {
  font-size: 0.79rem;
  color: var(--ink-dim);
}

/* Console View Tabs + Filter Toolbar */
.console-bar {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 14px;
  border-bottom: 1px solid var(--line-bright);
  margin: 18px 0 14px;
  flex-wrap: wrap;
}
.tablist-scroller {
  display: flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
}
.tablist-scroller::-webkit-scrollbar { display: none; }
.view-tab {
  position: relative;
  flex: none;
  background: transparent;
  border: none;
  padding: 10px 14px 11px;
  font: 500 0.82rem/1.2 var(--sans);
  color: var(--muted);
  white-space: nowrap;
  transition: color 0.14s;
}
.view-tab:hover { color: var(--ink); }
.view-tab[aria-selected="true"] {
  color: var(--ink);
}
.view-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-block-end: 3px solid var(--accent);
}
.tab-count {
  font: 500 0.69rem/1 var(--mono);
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--bg-well);
  color: var(--ink-dim);
  margin-left: 6px;
}
.view-tab[aria-selected="true"] .tab-count {
  background: var(--accent-soft);
  color: var(--accent);
}

.filter-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 7px;
  flex-wrap: wrap;
}
.input-ctrl {
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-radius: 5px;
  padding: 6px 10px;
  font-size: 0.77rem;
  color: var(--ink);
  min-width: 215px;
}
.select-ctrl {
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-radius: 5px;
  padding: 6px 9px;
  font-size: 0.77rem;
  color: var(--ink);
}

/* Responsive Data Tables (Modern Web Guidance sticky context + container queries) */
.table-shell {
  background: var(--paper);
  border: 1px solid var(--line);
  border-top: 2px solid var(--rule-ink);
  border-radius: 5px;
  overflow: auto;
  max-inline-size: 100%;
  container-type: inline-size;
  margin-bottom: 24px;
}
table.ops-tbl {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 0.79rem;
}
.ops-tbl thead {
  position: sticky;
  inset-block-start: 0;
  z-index: 2;
}
.ops-tbl th, .ops-tbl td {
  padding: 10px 12px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  vertical-align: middle;
}
.ops-tbl thead th {
  background: #f3f5f0;
  font: 600 0.66rem/1.1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
  white-space: nowrap;
}
.gpu-main-row {
  cursor: pointer;
  transition: background 0.12s;
}
.gpu-main-row:hover { background: #f7f9f4; }
.gpu-main-row.is-expanded { background: #f4f8f0; }
.gpu-main-row.is-expanded td { border-bottom-color: #d6dfd0; }

.expand-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: var(--bg);
  font: 600 0.68rem/1 var(--mono);
  color: var(--ink-dim);
  margin-right: 8px;
  flex: none;
}
.gpu-main-row.is-expanded .expand-caret {
  background: var(--accent-soft);
  border-color: #aed69a;
  color: var(--accent);
}
.gpu-cell-primary {
  display: flex;
  align-items: center;
}
.gpu-title-stack {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.gpu-short-model {
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
}
.gpu-idx-sub {
  font: 400 0.68rem/1.2 var(--mono);
  color: var(--muted);
}
.node-cell-host {
  font: 500 0.75rem/1.25 var(--mono);
  color: var(--ink);
  white-space: nowrap;
}
.node-cell-sub {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: 600 0.65rem/1 var(--mono);
  padding: 4px 7px;
  border-radius: 999px;
  white-space: nowrap;
}
.status-pill.healthy {
  background: var(--accent-soft);
  border: 1px solid #b5d8a1;
  color: var(--accent);
}
.status-pill.idle {
  background: var(--bg-well);
  border: 1px solid var(--line);
  color: var(--muted);
}
.status-pill.quarantined {
  background: #fef3f2;
  border: 1px solid #e3a29c;
  color: var(--rose);
}
.mini-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

/* Compact Table Segmented Silicon Bar */
.tbl-vram-wrap {
  min-width: 240px;
  max-width: 340px;
}
.tbl-seg-bar {
  height: 18px;
  border-radius: 4px;
  background: #ebefe6;
  border: 1px solid #c7cec0;
  display: flex;
  overflow: hidden;
}
.tbl-seg-piece {
  height: 100%;
  border-right: 1px solid rgba(255, 255, 255, 0.85);
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 0.58rem/1 var(--mono);
  color: #ffffff;
  overflow: hidden;
  white-space: nowrap;
}
.tbl-vram-caption {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  font: 400 0.68rem/1.1 var(--mono);
  color: var(--muted);
}

.compute-cell-wrap {
  min-width: 125px;
}
.sm-track {
  height: 6px;
  border-radius: 999px;
  background: #e7ebe2;
  overflow: hidden;
  margin-bottom: 4px;
}
.sm-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--blue));
}
.compute-sub {
  font: 400 0.68rem/1.1 var(--mono);
  color: var(--muted);
  white-space: nowrap;
}

/* Inline Expanded Slice Drill-Down Row (SkyPilot ExpandedDetailsRow pattern) */
.gpu-detail-row td {
  background: #fafbf7;
  padding: 0;
  border-bottom: 1px solid var(--line-bright);
}
.detail-drawer {
  padding: 12px 16px 14px 42px;
}
.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 9px;
  flex-wrap: wrap;
}
.detail-meta-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font: 500 0.69rem/1.2 var(--mono);
  color: var(--muted);
}
.sub-slices-grid {
  width: 100%;
  border-collapse: collapse;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 4px;
  font-size: 0.75rem;
}
.sub-slices-grid th, .sub-slices-grid td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--line);
  text-align: left;
}
.sub-slices-grid th {
  background: #f4f6f1;
  font: 600 0.62rem/1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.sub-slices-grid tr:last-child td { border-bottom: none; }
.swatch-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-right: 7px;
  vertical-align: middle;
}

.chip {
  font: 500 0.66rem/1 var(--mono);
  padding: 3px 7px;
  border-radius: 4px;
  background: var(--bg-well);
  border: 1px solid var(--line);
  color: var(--ink-dim);
  white-space: nowrap;
}
.chip.fabric {
  border-color: #b7d3a8;
  background: var(--accent-soft);
  color: var(--accent);
}
.chip.denials {
  border-color: #b5d8a1;
  background: var(--accent-soft);
  color: var(--accent);
}

.btn-new-slice {
  background: var(--accent-soft);
  border: 1px solid #aed69a;
  color: var(--accent);
  border-radius: 4px;
  padding: 5px 9px;
  font-size: 0.71rem;
  font-weight: 550;
  white-space: nowrap;
}
.btn-new-slice:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

/* Tab 3: Node & GPU Silicon Topology Cards */
.nodes-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin-bottom: 28px;
}
.node-block {
  background: var(--paper);
  border: 1px solid var(--line);
  border-top: 2px solid var(--rule-ink);
  border-radius: 5px;
  padding: 16px;
}
.node-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 11px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 13px;
  flex-wrap: wrap;
}
.node-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
}
.status-dot.offline { background: var(--muted); }
.node-hostname {
  font: 600 0.84rem/1.2 var(--mono);
  color: var(--ink);
}
.gpu-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.gpu-card {
  background: #fafbf8;
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gpu-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.gpu-name {
  font-weight: 600;
  font-size: 0.82rem;
  color: var(--ink);
}
.gpu-meta {
  font: 400 0.68rem/1.4 var(--mono);
  color: var(--muted);
  margin-top: 2px;
}
.bar-label-row {
  display: flex;
  justify-content: space-between;
  font: 500 0.7rem/1 var(--mono);
  color: var(--ink-dim);
}
.seg-bar {
  height: 24px;
  border-radius: 4px;
  background: #ebefe6;
  border: 1px solid var(--line-bright);
  display: flex;
  overflow: hidden;
}
.seg-item {
  height: 100%;
  border-right: 1px solid rgba(255, 255, 255, 0.82);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 0.62rem/1 var(--mono);
  color: #ffffff;
  overflow: hidden;
  white-space: nowrap;
}
.seg-item:hover, .seg-item.selected {
  filter: brightness(1.08);
  box-shadow: inset 0 0 0 2px var(--ink);
}
.slice-inspector {
  background: #f2f4ef;
  border: 1px solid #cfd5c9;
  border-radius: 4px;
  padding: 8px 10px;
  font-size: 0.72rem;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.inspector-top {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--mono);
  font-weight: 600;
  color: var(--accent);
}
.inspector-meta {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 0.68rem;
}
.gpu-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 2px;
  flex-wrap: wrap;
}
.telemetry-pills {
  display: flex;
  gap: 7px;
  font: 500 0.68rem/1 var(--mono);
  color: var(--muted);
  flex-wrap: wrap;
}

/* Modals */
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  background: rgba(22, 25, 22, 0.42);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.modal-card {
  width: 100%;
  max-width: 600px;
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-top: 2px solid var(--rule-ink);
  border-radius: 7px;
  padding: 22px;
  box-shadow: 0 24px 64px rgba(22, 25, 22, 0.16);
  max-height: 92vh;
  overflow-y: auto;
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.modal-head h3 { margin: 0; font-size: 1.35rem; letter-spacing: -0.025em; }
.close-btn {
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  border-radius: 5px;
  width: 28px;
  height: 28px;
  font-size: 1rem;
  color: var(--muted);
}
.close-btn:hover { color: var(--ink); border-color: var(--ink); }
.code-well {
  background: #f5f6f2;
  border: 1px solid #cdd3c7;
  border-radius: 5px;
  padding: 11px 13px;
  font: 0.74rem/1.55 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  white-space: pre;
  margin: 7px 0 13px;
}

@container (width < 700px) {
  .detail-drawer { padding-left: 14px; }
  .tbl-vram-wrap { min-width: 180px; }
}

@media (max-width: 1024px) {
  .gpu-grid { grid-template-columns: 1fr; }
  .freshness-txt { display: none; }
}
@media (max-width: 860px) {
  .exec-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .container, .topbar-inner { padding-inline: 14px; }
  .exec-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .metric-val { font-size: 1.35rem; }
  .input-ctrl { min-width: 0; width: 100%; }
  .filter-inputs { width: 100%; }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand-group">
      <a href="/" class="brand">
        <svg width="24" height="15" viewBox="6 30 88 40" fill="none" aria-hidden="true">
          <path d="M12 50H88" stroke="#161916" stroke-width="5.5" stroke-linecap="round"/>
          <circle cx="50" cy="50" r="12" fill="#fbfbf8" stroke="#2f6e18" stroke-width="5.5"/>
        </svg>
        <span class="brand-wordmark">open-vgpu</span>
        <span class="brand-route">/ fleet</span>
      </a>
      <span class="mode-badge" id="cluster-mode-badge">DEMO CLUSTER · 3 Nodes · 8 GPUs · 23 Fractional Slices</span>
    </div>

    <div class="top-controls">
      <a class="nav-link" href="/#slicer">Slicer</a>
      <a class="nav-link" href="/guides">Guides</a>
      <a class="nav-link" href="/telemetry">Privacy</a>
      <span class="freshness-txt" id="freshness-indicator">Demo preview</span>
      <button type="button" class="btn" id="toggle-poll-btn" hidden>Pause (5s)</button>
      <button type="button" class="btn" id="refresh-now-btn">Refresh</button>
      <button type="button" class="btn btn-primary" id="open-link-modal-btn">Link Cluster (open-vgpu link)</button>
    </div>
  </div>
</header>

<main class="container">
  <div class="fleet-header">
    <div>
      <div class="eyebrow-kicker">Cluster Control Plane</div>
      <h1 id="fleet-title">Reference GPU Fleet</h1>
      <p class="fleet-sub" id="fleet-subtitle">Click any GPU row to inspect running slices inline, or launch a memory-fenced workload with 1 click.</p>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button type="button" class="btn" id="disconnect-key-btn" hidden>Exit to Demo Cluster</button>
    </div>
  </div>

  <div class="alert-banner" id="error-banner" role="alert" hidden>
    <span id="error-banner-text"></span>
    <div style="display:flex;gap:8px">
      <button type="button" class="btn" id="retry-key-btn">Enter Fleet Key</button>
      <button type="button" class="btn" id="fallback-demo-btn">Load Demo Cluster</button>
    </div>
  </div>

  <!-- 5-Metric Executive Strip -->
  <section class="exec-strip" aria-label="Executive GPU fleet metrics">
    <div class="metric-card">
      <div class="metric-lbl">Physical GPUs</div>
      <div class="metric-val" id="m-gpus">—</div>
      <div class="metric-sub" id="m-gpus-sub">—</div>
    </div>
    <div class="metric-card accent-top">
      <div class="metric-lbl">Active Fractional Slices</div>
      <div class="metric-val cyan" id="m-slices">—</div>
      <div class="metric-sub" id="m-slices-sub">—</div>
    </div>
    <div class="metric-card">
      <div class="metric-lbl">Packing Density</div>
      <div class="metric-val violet" id="m-density">—</div>
      <div class="metric-sub" id="m-density-sub">Workloads per active GPU</div>
    </div>
    <div class="metric-card">
      <div class="metric-lbl">Est. Savings</div>
      <div class="metric-val emerald" id="m-savings">—</div>
      <div class="metric-sub" id="m-savings-sub">—</div>
    </div>
    <div class="metric-card">
      <div class="metric-lbl">Stranded Allocatable VRAM</div>
      <div class="metric-val amber" id="m-stranded">—</div>
      <div class="metric-sub" id="m-stranded-sub">Free HBM on sliced GPUs</div>
    </div>
  </section>

  <!-- SkyPilot Infra-Style Accelerator Pool Breakdown -->
  <section class="pool-strip-wrap" aria-label="Accelerator pools by GPU model">
    <span class="pool-strip-label">GPU Pools</span>
    <div class="pool-pills" id="gpu-pool-strip"></div>
  </section>

  <!-- Quiet Capacity & Elasticity Advisor -->
  <section class="advisor-banner" id="fabric-advisor" hidden>
    <div class="advisor-copy">
      <span class="advisor-title" id="advisor-title">Elastic Capacity Advisor</span>
      <span class="advisor-desc" id="advisor-desc"></span>
    </div>
    <button type="button" class="btn" id="advisor-action-btn">Enable Nodus Fabric</button>
  </section>

  <!-- Unified View Tabs & Filter Controls -->
  <div class="console-bar">
    <div class="tablist-scroller" role="tablist" aria-label="Fleet views">
      <button type="button" role="tab" class="view-tab" id="tab-gpus" aria-selected="true">
        GPUs &amp; Nodes <span class="tab-count" id="tab-count-gpus">8</span>
      </button>
      <button type="button" role="tab" class="view-tab" id="tab-workloads" aria-selected="false">
        Workloads &amp; Slices <span class="tab-count" id="tab-count-slices">23</span>
      </button>
      <button type="button" role="tab" class="view-tab" id="tab-topology" aria-selected="false">
        Silicon Cards <span class="tab-count" id="tab-count-nodes">3</span>
      </button>
    </div>

    <div class="filter-inputs">
      <input type="search" class="input-ctrl" id="fleet-search" placeholder="Filter GPU, node, pod, or workload…" autocomplete="off" aria-label="Filter GPUs, nodes, or workloads">
      <select class="select-ctrl" id="node-filter" aria-label="Filter GPU pressure or availability">
        <option value="all">All GPUs</option>
        <option value="online">Online Nodes</option>
        <option value="pressure">High Pressure (&gt;80%)</option>
        <option value="free">Free Capacity (&ge;4 GiB)</option>
      </select>
      <select class="select-ctrl" id="table-node-filter" aria-label="Filter by host node">
        <option value="all">All Nodes</option>
      </select>
    </div>
  </div>

  <!-- Tab Panel 1: Operational GPU Table with Inline Slice Drill-Down (Default) -->
  <section role="tabpanel" id="panel-gpus" aria-labelledby="tab-gpus">
    <div class="table-shell" tabindex="0" role="region" aria-label="Physical GPUs and inline fractional slices">
      <table class="ops-tbl">
        <thead>
          <tr>
            <th>GPU / Accelerator</th>
            <th>Node &amp; Runtime</th>
            <th>Status</th>
            <th>Slices</th>
            <th>VRAM Allocation (Silicon Bar)</th>
            <th>Compute &amp; Thermals</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody id="gpus-tbody"></tbody>
      </table>
    </div>
  </section>

  <!-- Tab Panel 2: All Active Workloads & Slices Table -->
  <section role="tabpanel" id="panel-workloads" aria-labelledby="tab-workloads" hidden>
    <div class="table-shell" tabindex="0" role="region" aria-label="Active fractional slices and workloads">
      <table class="ops-tbl">
        <thead>
          <tr>
            <th>Workload / Slice</th>
            <th>Owner / Pod</th>
            <th>Node &amp; GPU</th>
            <th>VRAM Cap / Live Used</th>
            <th>SM Share</th>
            <th>Policy</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody id="slices-tbody"></tbody>
      </table>
    </div>
  </section>

  <!-- Tab Panel 3: Visual Node & Silicon Topology Cards -->
  <section role="tabpanel" id="panel-topology" aria-labelledby="tab-topology" hidden>
    <div class="nodes-stack" id="nodes-container"></div>
  </section>
</main>

<!-- Connect / Link Cluster Modal -->
<div class="modal-backdrop" id="connect-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="connect-modal-title">
    <div class="modal-head">
      <h3 id="connect-modal-title">Link Your GPUs to the Fleet Console</h3>
      <button type="button" class="close-btn" id="close-connect-modal" aria-label="Close modal">×</button>
    </div>
    <p style="margin:0 0 10px;color:var(--muted);font-size:0.8rem">
      Run one command on any Linux GPU host or Kubernetes node. Your read-only <code>ovgpu_vk_...</code> view key stays in your browser URL fragment (<code>#key=...</code>) and never touches HTTP referrers.
    </p>
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:0.74rem;color:var(--ink-dim)">1. Host CLI or Daemon Link</strong>
      <button type="button" class="btn" id="copy-link-cmd-btn" style="padding:4px 9px;font-size:0.7rem">Copy</button>
    </div>
    <pre class="code-well" id="link-cli-snippet">pip install -U open-vgpu && open-vgpu link --name prod-cluster</pre>

    <strong style="font-size:0.74rem;color:var(--ink-dim)">2. Or Paste an Existing View Key (<code>ovgpu_vk_...</code>)</strong>
    <form id="connect-key-form" style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
      <input type="password" class="input-ctrl" id="fleet-key-input" style="flex:1" placeholder="ovgpu_vk_..." autocomplete="off" required>
      <button type="submit" class="btn btn-primary">Connect Fleet</button>
    </form>
    <p style="margin:12px 0 0;font-size:0.72rem;color:var(--muted)">
      Need elastic SM switching and memory ballooning above 100% physical VRAM? Run <code>open-vgpu share on --token nodus_et_YOUR_TOKEN</code>.
    </p>
  </div>
</div>

<!-- + New Slice on GPU Launcher Modal -->
<div class="modal-backdrop" id="launcher-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="launcher-title">
    <div class="modal-head">
      <h3 id="launcher-title">Launch Fractional Slice on GPU</h3>
      <button type="button" class="close-btn" id="close-launcher-modal" aria-label="Close launcher">×</button>
    </div>
    <p style="margin:0 0 12px;color:var(--muted);font-size:0.78rem" id="launcher-gpu-context"></p>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap">
      <label for="launcher-mem-slider" style="font-size:0.78rem;font-weight:600">VRAM Fence:</label>
      <input type="range" id="launcher-mem-slider" min="1024" max="24576" step="1024" value="8192" style="flex:1;accent-color:var(--cyan)">
      <span id="launcher-mem-label" style="font:600 0.8rem/1 var(--mono);color:var(--cyan)">8192 MiB (8.0 GiB)</span>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:0.74rem;color:var(--ink-dim)">CLI Command</strong>
      <button type="button" class="btn" id="copy-launcher-cli" style="padding:4px 9px;font-size:0.7rem">Copy CLI</button>
    </div>
    <pre class="code-well" id="launcher-cli-code"></pre>

    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:0.74rem;color:var(--ink-dim)">Kubernetes Pod Manifest</strong>
      <button type="button" class="btn" id="copy-launcher-k8s" style="padding:4px 9px;font-size:0.7rem">Copy YAML</button>
    </div>
    <pre class="code-well" id="launcher-k8s-code"></pre>
  </div>
</div>

<script${nonceAttr}>
(function () {
  var PALETTE = ['#2f6e18', '#235784', '#945300', '#583e9e', '#0f6a63', '#9e3330', '#3d5a73', '#6b4f2a'];

  function makeDemoState() {
    var nowSec = Math.floor(Date.now() / 1000);
    return {
      ok: true,
      is_demo: true,
      fleet_id: 'flt_demo0000nodusvgpu',
      name: 'Reference GPU Fleet',
      updated_at: nowSec,
      summary: {
        nodes_total: 3,
        nodes_online: 3,
        physical_gpus: 8,
        healthy_gpus: 8,
        active_slices: 23,
        packing_ratio: 3.83,
        total_vram_mb: 540672,
        allocatable_vram_mb: 540672,
        reserved_vram_mb: 331776,
        used_vram_mb: 284160,
        free_vram_mb: 208896,
        stranded_vram_mb: 102400,
        contained_denials: 5,
        estimated_hourly_savings_usd: 28.05
      },
      nodes: [
        {
          node_id: 'node-hopper-01',
          hostname: 'hopper-prod-01.us-west',
          surface: 'daemon',
          version: '0.4.0',
          tier: 'fabric_shared',
          updated_at: nowSec - 2,
          age_seconds: 2,
          online: true,
          denials: 3,
          gpus: [
            {
              index: 0,
              uuid: 'GPU-9a41f0c2-11b8-4e01',
              name: 'NVIDIA H100 80GB HBM3',
              total_mb: 81920,
              allocatable_mb: 81920,
              reserved_mb: 69632,
              used_mb: 63200,
              free_mb: 12288,
              compute_reserved_pct: 88,
              utilization_pct: 84,
              temperature_c: 64,
              power_w: 540,
              numa_node: 0,
              healthy: true,
              slices: [
                { slice_id: 'slc_h0_1', name: 'vllm-qwen3-32b', owner: 'serving/qwen3-prod-0', reserved_mb: 28672, used_mb: 26900, compute_pct: 35, policy: 'green-context-pri', state: 'running' },
                { slice_id: 'slc_h0_2', name: 'grpo-actor-0', owner: 'rl-train/grpo-worker-0', reserved_mb: 16384, used_mb: 14800, compute_pct: 22, policy: 'green-context-lull', state: 'running' },
                { slice_id: 'slc_h0_3', name: 'whisper-v3-asr', owner: 'voice/asr-realtime-2', reserved_mb: 10240, used_mb: 8900, compute_pct: 12, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h0_4', name: 'bge-reranker', owner: 'search/rerank-api-4', reserved_mb: 8192, used_mb: 7400, compute_pct: 11, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h0_5', name: 'eval-harness', owner: 'research/mmlu-runner', reserved_mb: 6144, used_mb: 5200, compute_pct: 8, policy: 'hard_cap', state: 'running' }
              ]
            },
            {
              index: 1,
              uuid: 'GPU-9a41f0c2-11b8-4e02',
              name: 'NVIDIA H100 80GB HBM3',
              total_mb: 81920,
              allocatable_mb: 81920,
              reserved_mb: 69632,
              used_mb: 61400,
              free_mb: 12288,
              compute_reserved_pct: 85,
              utilization_pct: 79,
              temperature_c: 62,
              power_w: 515,
              numa_node: 0,
              healthy: true,
              slices: [
                { slice_id: 'slc_h1_1', name: 'sglang-deepseek-r1', owner: 'serving/deepseek-r1-0', reserved_mb: 32768, used_mb: 30100, compute_pct: 40, policy: 'green-context-pri', state: 'running' },
                { slice_id: 'slc_h1_2', name: 'lora-finetune-a', owner: 'train/lora-job-19', reserved_mb: 16384, used_mb: 14200, compute_pct: 20, policy: 'vmm-balloon', state: 'running' },
                { slice_id: 'slc_h1_3', name: 'vision-resnet-worker', owner: 'media/vision-batch-1', reserved_mb: 12288, used_mb: 10800, compute_pct: 15, policy: 'green-context-lull', state: 'running' },
                { slice_id: 'slc_h1_4', name: 'notebook-research-1', owner: 'dev/alice-jupyter', reserved_mb: 8192, used_mb: 6300, compute_pct: 10, policy: 'hard_cap', state: 'running' }
              ]
            },
            {
              index: 2,
              uuid: 'GPU-9a41f0c2-11b8-4e03',
              name: 'NVIDIA H100 80GB HBM3',
              total_mb: 81920,
              allocatable_mb: 81920,
              reserved_mb: 57344,
              used_mb: 48200,
              free_mb: 24576,
              compute_reserved_pct: 72,
              utilization_pct: 68,
              temperature_c: 58,
              power_w: 470,
              numa_node: 1,
              healthy: true,
              slices: [
                { slice_id: 'slc_h2_1', name: 'vllm-llama3-8b', owner: 'serving/llama3-fast-1', reserved_mb: 20480, used_mb: 18400, compute_pct: 26, policy: 'green-context-pri', state: 'running' },
                { slice_id: 'slc_h2_2', name: 'reward-model-srv', owner: 'rl-train/rm-judge-0', reserved_mb: 16384, used_mb: 13900, compute_pct: 20, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h2_3', name: 'triton-ocr-pipe', owner: 'ingest/pdf-ocr-7', reserved_mb: 12288, used_mb: 10100, compute_pct: 16, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h2_4', name: 'dev-sandbox-02', owner: 'dev/bob-cursor-ssh', reserved_mb: 8192, used_mb: 5800, compute_pct: 10, policy: 'hard_cap', state: 'running' }
              ]
            },
            {
              index: 3,
              uuid: 'GPU-9a41f0c2-11b8-4e04',
              name: 'NVIDIA H100 80GB HBM3',
              total_mb: 81920,
              allocatable_mb: 81920,
              reserved_mb: 0,
              used_mb: 0,
              free_mb: 81920,
              compute_reserved_pct: 0,
              utilization_pct: 0,
              temperature_c: 37,
              power_w: 72,
              numa_node: 1,
              healthy: true,
              slices: []
            }
          ]
        },
        {
          node_id: 'node-ampere-k8s-04',
          hostname: 'k8s-ampere-worker-04',
          surface: 'k8s_plugin',
          version: '0.4.0',
          tier: 'oss',
          updated_at: nowSec - 4,
          age_seconds: 4,
          online: true,
          denials: 2,
          gpus: [
            {
              index: 0,
              uuid: 'GPU-4c19a800-80gb-a100-0',
              name: 'NVIDIA A100-SXM4-80GB',
              total_mb: 81920,
              allocatable_mb: 81920,
              reserved_mb: 61440,
              used_mb: 51900,
              free_mb: 20480,
              compute_reserved_pct: 78,
              utilization_pct: 74,
              temperature_c: 59,
              power_w: 310,
              numa_node: 0,
              healthy: true,
              slices: [
                { slice_id: 'slc_a0_1', name: 'prod-embed-0', owner: 'k8s:search/pod-embed-7f9d', reserved_mb: 24576, used_mb: 21400, compute_pct: 32, policy: 'binpack', state: 'running' },
                { slice_id: 'slc_a0_2', name: 'batch-etl-gpu', owner: 'k8s:data/cudf-worker-2', reserved_mb: 20480, used_mb: 16800, compute_pct: 26, policy: 'binpack', state: 'running' },
                { slice_id: 'slc_a0_3', name: 'rag-indexer', owner: 'k8s:search/qdrant-gpu-1', reserved_mb: 16384, used_mb: 13700, compute_pct: 20, policy: 'binpack', state: 'running' }
              ]
            },
            {
              index: 1,
              uuid: 'GPU-4c19a800-80gb-a100-1',
              name: 'NVIDIA A100-SXM4-80GB',
              total_mb: 81920,
              allocatable_mb: 81920,
              reserved_mb: 53248,
              used_mb: 42800,
              free_mb: 28672,
              compute_reserved_pct: 66,
              utilization_pct: 61,
              temperature_c: 55,
              power_w: 285,
              numa_node: 0,
              healthy: true,
              slices: [
                { slice_id: 'slc_a1_1', name: 'codegen-7b', owner: 'k8s:ide/autocomplete-0', reserved_mb: 24576, used_mb: 20600, compute_pct: 30, policy: 'binpack', state: 'running' },
                { slice_id: 'slc_a1_2', name: 'ci-cuda-runner', owner: 'k8s:ci/pytest-gpu-88', reserved_mb: 16384, used_mb: 12400, compute_pct: 20, policy: 'spread', state: 'running' },
                { slice_id: 'slc_a1_3', name: 'synth-data-gen', owner: 'k8s:ml/distill-gen-3', reserved_mb: 12288, used_mb: 9800, compute_pct: 16, policy: 'binpack', state: 'running' }
              ]
            }
          ]
        },
        {
          node_id: 'node-ada-edge-02',
          hostname: 'edge-ada-infer-02',
          surface: 'cli',
          version: '0.4.0',
          tier: 'oss',
          updated_at: nowSec - 5,
          age_seconds: 5,
          online: true,
          denials: 0,
          gpus: [
            {
              index: 0,
              uuid: 'GPU-ada4090-0001',
              name: 'NVIDIA GeForce RTX 4090',
              total_mb: 24576,
              allocatable_mb: 24576,
              reserved_mb: 20480,
              used_mb: 16660,
              free_mb: 4096,
              compute_reserved_pct: 84,
              utilization_pct: 77,
              temperature_c: 66,
              power_w: 335,
              numa_node: 0,
              healthy: true,
              slices: [
                { slice_id: 'slc_r0_1', name: 'tts-kokoro-rt', owner: 'voice/tts-worker-0', reserved_mb: 6144, used_mb: 5100, compute_pct: 25, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_r0_2', name: 'yolo-v11-stream', owner: 'vision/cam-ingest-1', reserved_mb: 6144, used_mb: 4960, compute_pct: 25, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_r0_3', name: 'clip-tagger', owner: 'vision/asset-index', reserved_mb: 4096, used_mb: 3400, compute_pct: 17, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_r0_4', name: 'sqlite-vec-embed', owner: 'local/rag-daemon', reserved_mb: 4096, used_mb: 3200, compute_pct: 17, policy: 'hard_cap', state: 'running' }
              ]
            },
            {
              index: 1,
              uuid: 'GPU-ada4090-0002',
              name: 'NVIDIA GeForce RTX 4090',
              total_mb: 24576,
              allocatable_mb: 24576,
              reserved_mb: 0,
              used_mb: 0,
              free_mb: 24576,
              compute_reserved_pct: 0,
              utilization_pct: 0,
              temperature_c: 39,
              power_w: 26,
              numa_node: 0,
              healthy: true,
              slices: []
            }
          ]
        }
      ]
    };
  }

  var SESSION_STORAGE_KEY = 'ovgpu_fleet_view_key';
  var fleetKey = '';
  var fleetData = null;
  var pollingEnabled = true;
  var pollTimer = null;
  var tickTimer = null;
  var lastFetchedMs = 0;
  var pinnedSlices = {};
  var expandedGpus = { 'node-hopper-01:0': true };
  var activeView = 'gpus';
  var launcherTarget = null;

  function byId(id) { return document.getElementById(id); }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function shortGpuLabel(rawName) {
    var s = String(rawName || 'NVIDIA GPU').replace(/^NVIDIA\\s+/i, '').replace(/^GeForce\\s+/i, '');
    s = s.replace(/-SXM4-/i, ' ').replace(/\\s+HBM3$/i, '');
    return s;
  }

  function readStoredKey() {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage && typeof sessionStorage.getItem === 'function') {
        return String(sessionStorage.getItem(SESSION_STORAGE_KEY) || '').trim();
      }
    } catch (e) {}
    return '';
  }

  function writeStoredKey(val) {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) {
        if (val && typeof sessionStorage.setItem === 'function') {
          sessionStorage.setItem(SESSION_STORAGE_KEY, val);
        } else if (!val && typeof sessionStorage.removeItem === 'function') {
          sessionStorage.removeItem(SESSION_STORAGE_KEY);
        }
      }
    } catch (e) {}
  }

  function scrubLocationHash() {
    var cleanUrl = (window.location.pathname || '/fleet') + (window.location.search || '');
    if (typeof history !== 'undefined' && history && typeof history.replaceState === 'function') {
      history.replaceState(null, '', cleanUrl);
    }
  }

  function parseHashKey() {
    var raw = window.location.hash ? window.location.hash.slice(1) : '';
    if (!raw) return '';
    if (raw.indexOf('key=') === 0) {
      try {
        return decodeURIComponent(raw.slice(4)).trim();
      } catch (e) {
        return raw.slice(4).trim();
      }
    }
    var params = new URLSearchParams(raw);
    var k = params.get('key');
    if (k) return k.trim();
    if (raw.indexOf('ovgpu_') === 0) return raw.trim();
    return '';
  }

  function consumeFleetKey(explicitKey) {
    var candidate = explicitKey !== undefined ? String(explicitKey || '').trim() : '';
    var hashKey = parseHashKey();
    if (hashKey) {
      scrubLocationHash();
      candidate = hashKey;
    }
    if (candidate) {
      if (candidate.indexOf('ovgpu_wt_') === 0) {
        writeStoredKey('');
        return { key: '', rejectedWriteToken: true };
      }
      writeStoredKey(candidate);
      return { key: candidate, rejectedWriteToken: false };
    }
    var stored = readStoredKey();
    if (stored.indexOf('ovgpu_wt_') === 0) {
      writeStoredKey('');
      return { key: '', rejectedWriteToken: true };
    }
    return { key: stored, rejectedWriteToken: false };
  }

  function formatGibFromMb(mb) {
    return (Number(mb || 0) / 1024).toFixed(1) + ' GiB';
  }

  function copyWithFeedback(text, btn, orig) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
    btn.textContent = 'Copied ✓';
    setTimeout(function () { btn.textContent = orig; }, 1400);
  }

  function setViewTab(viewName) {
    activeView = viewName;
    var views = ['gpus', 'workloads', 'topology'];
    for (var i = 0; i < views.length; i++) {
      var v = views[i];
      var tabEl = byId('tab-' + v);
      var panelEl = byId('panel-' + v);
      var isSel = v === viewName;
      tabEl.setAttribute('aria-selected', isSel ? 'true' : 'false');
      panelEl.hidden = !isSel;
      if (isSel && typeof tabEl.scrollIntoView === 'function') {
        tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
  }

  function updateFreshnessLabel() {
    var ind = byId('freshness-indicator');
    if (!fleetKey) {
      ind.textContent = 'Demo preview';
      return;
    }
    if (!lastFetchedMs) {
      ind.textContent = 'Connecting…';
      return;
    }
    var sec = Math.max(0, Math.floor((Date.now() - lastFetchedMs) / 1000));
    ind.textContent = 'Synced ' + sec + 's ago' + (pollingEnabled ? ' · Live 5s' : ' · Paused');
  }

  function openLauncher(node, gpu) {
    var freeMb = Math.max(1024, Number(gpu.free_mb || Math.max(0, (gpu.allocatable_mb || gpu.total_mb || 8192) - (gpu.reserved_mb || 0))));
    var defaultMb = Math.min(freeMb, Math.max(1024, Math.floor(freeMb / 2 / 1024) * 1024 || 1024));
    launcherTarget = { node: node, gpu: gpu, freeMb: freeMb };
    byId('launcher-gpu-context').textContent =
      'Node: ' + node.hostname + ' · GPU ' + gpu.index + ' (' + gpu.name + ') · Free allocatable VRAM: ' +
      gpu.free_mb + ' MiB (' + formatGibFromMb(gpu.free_mb) + ')';
    var slider = byId('launcher-mem-slider');
    slider.min = '512';
    slider.max = String(Math.max(1024, freeMb));
    slider.step = '512';
    slider.value = String(defaultMb);
    updateLauncherCode();
    byId('launcher-modal').hidden = false;
  }

  function updateLauncherCode() {
    if (!launcherTarget) return;
    var memMb = parseInt(byId('launcher-mem-slider').value, 10) || 2048;
    byId('launcher-mem-label').textContent = memMb + ' MiB (' + (memMb / 1024).toFixed(1) + ' GiB)';

    var gpuIdx = launcherTarget.gpu.index;
    var host = String(launcherTarget.node.hostname || 'gpu-node').replace(/[^a-zA-Z0-9.-]/g, '_');

    var cli = [
      '# Run isolated ' + memMb + ' MiB workload on ' + host + ' (GPU ' + gpuIdx + ')',
      'open-vgpu slice run --gpu ' + gpuIdx + ' --mem ' + memMb + 'm -- python3 train_or_serve.py'
    ].join('\\n');

    var k8s = [
      'apiVersion: v1',
      'kind: Pod',
      'metadata:',
      '  name: slice-gpu' + gpuIdx + '-' + memMb + 'm',
      '  annotations:',
      '    open-vgpu.nodus.ai/memory-mb: "' + memMb + '"',
      '    open-vgpu.nodus.ai/policy: "binpack"',
      'spec:',
      '  nodeSelector:',
      '    kubernetes.io/hostname: "' + host + '"',
      '  restartPolicy: Never',
      '  containers:',
      '    - name: worker',
      '      image: nvcr.io/nvidia/pytorch:25.01-py3',
      '      command: ["python3", "-c", "import torch; print(torch.cuda.mem_get_info())"]',
      '      resources:',
      '        limits:',
      '          open-vgpu.ai/gpu: "1"'
    ].join('\\n');

    byId('launcher-cli-code').textContent = cli;
    byId('launcher-k8s-code').textContent = k8s;
  }

  function renderInspector(box, slice, gpu) {
    clearChildren(box);
    if (!slice) {
      var hint = el('div', 'inspector-meta', gpu.slices && gpu.slices.length > 0
        ? 'Hover or click any colored HBM segment above to inspect owner, live VRAM, and policy.'
        : '0 active slices on this GPU — 100% allocatable HBM open for scheduling.');
      box.appendChild(hint);
      return;
    }
    var top = el('div', 'inspector-top');
    var sName = slice.name || slice.slice_id || slice.id || 'slice';
    var sId = slice.slice_id || slice.id || '';
    top.appendChild(el('span', '', sName + (sId && sId !== sName ? ' (' + sId + ')' : '')));
    var resMb = Number(slice.mem_limit_mb ?? slice.reserved_mb ?? slice.memory_mb ?? 0);
    var usedMb = Number(slice.mem_used_mb ?? slice.used_mb ?? resMb);
    top.appendChild(el('span', '', resMb + ' MiB cap · ' + usedMb + ' MiB used'));

    var meta = el('div', 'inspector-meta');
    var comp = Number(slice.compute_pct ?? 0);
    var owner = slice.owner || slice.pod || 'local';
    var policy = slice.policy || 'hard_cap';
    meta.textContent = 'Owner: ' + owner + ' · SM share: ' + comp + '% · Policy: ' + policy;

    box.appendChild(top);
    box.appendChild(meta);
  }

  function renderPoolStrip(nodes) {
    var poolContainer = byId('gpu-pool-strip');
    clearChildren(poolContainer);
    var poolOrder = [];
    var pools = {};

    for (var i = 0; i < nodes.length; i++) {
      var gList = Array.isArray(nodes[i].gpus) ? nodes[i].gpus : [];
      for (var j = 0; j < gList.length; j++) {
        var g = gList[j];
        var label = shortGpuLabel(g.name);
        if (!pools[label]) {
          pools[label] = { total: 0, active: 0, allocMb: 0, resMb: 0, slices: 0 };
          poolOrder.push(label);
        }
        var p = pools[label];
        var sls = Array.isArray(g.slices) ? g.slices : [];
        p.total += 1;
        if (sls.length > 0 || Number(g.reserved_mb || 0) > 0) p.active += 1;
        p.allocMb += Math.max(0, Number(g.allocatable_mb || g.total_mb || 0));
        p.resMb += Math.max(0, Number(g.reserved_mb || 0));
        p.slices += sls.length;
      }
    }

    if (poolOrder.length === 0) {
      poolContainer.appendChild(el('span', 'pool-vram', 'No accelerators reported yet'));
      return;
    }

    for (var k = 0; k < poolOrder.length; k++) {
      var model = poolOrder[k];
      var info = pools[model];
      var pill = el('div', 'pool-pill');
      pill.appendChild(el('span', 'pool-model', model));
      pill.appendChild(el('span', 'pool-counts', info.active + '/' + info.total + ' active · ' + info.slices + ' slices'));

      var track = el('div', 'pool-mini-track');
      var fill = el('div', 'pool-mini-fill');
      var pct = info.allocMb > 0 ? Math.min(100, Math.round((info.resMb / info.allocMb) * 100)) : 0;
      fill.style.width = pct + '%';
      track.appendChild(fill);
      pill.appendChild(track);

      pill.appendChild(el('span', 'pool-vram', Math.round(info.resMb / 1024) + '/' + Math.round(info.allocMb / 1024) + ' GiB'));
      poolContainer.appendChild(pill);
    }
  }

  function renderGpuOperationalRow(gpusTbody, node, gpu) {
    var gpuKey = String(node.node_id) + ':' + String(gpu.index);
    var slices = Array.isArray(gpu.slices) ? gpu.slices : [];
    var allocMb = Math.max(1, Number(gpu.allocatable_mb || gpu.total_mb || 1));
    var resMb = Number(gpu.reserved_mb || 0);
    var freeMb = Number(gpu.free_mb ?? Math.max(0, allocMb - resMb));
    var isExpanded = Boolean(expandedGpus[gpuKey]);

    var tr = el('tr', 'gpu-main-row' + (isExpanded ? ' is-expanded' : ''));

    // Col 1: GPU / Accelerator
    var tdGpu = el('td', '');
    var primaryWrap = el('div', 'gpu-cell-primary');
    var caret = el('span', 'expand-caret', isExpanded ? '▾' : '▸');
    var titleStack = el('div', 'gpu-title-stack');
    titleStack.appendChild(el('span', 'gpu-short-model', shortGpuLabel(gpu.name)));
    titleStack.appendChild(el('span', 'gpu-idx-sub', 'GPU ' + gpu.index + ' · NUMA ' + Number(gpu.numa_node ?? 0)));
    primaryWrap.appendChild(caret);
    primaryWrap.appendChild(titleStack);
    tdGpu.appendChild(primaryWrap);

    // Col 2: Node & Runtime
    var tdNode = el('td', '');
    tdNode.appendChild(el('div', 'node-cell-host', node.hostname || node.node_id));
    var nodeSub = el('div', 'node-cell-sub');
    nodeSub.appendChild(el('span', 'chip', node.surface || 'daemon'));
    var isFabric = String(node.tier || '').indexOf('fabric') === 0;
    if (isFabric) nodeSub.appendChild(el('span', 'chip fabric', 'Fabric'));
    tdNode.appendChild(nodeSub);

    // Col 3: Status
    var tdStatus = el('td', '');
    var healthy = gpu.healthy !== false;
    var statusCls = !healthy ? 'quarantined' : (slices.length === 0 ? 'idle' : 'healthy');
    var statusTxt = !healthy ? 'QUARANTINED' : (slices.length === 0 ? 'IDLE' : 'ACTIVE');
    var stPill = el('span', 'status-pill ' + statusCls);
    stPill.appendChild(el('span', 'mini-dot'));
    stPill.appendChild(el('span', '', statusTxt));
    tdStatus.appendChild(stPill);

    // Col 4: Slices count
    var tdCount = el('td', '');
    var cntTxt = slices.length === 0 ? '0 slices' : (slices.length + (slices.length === 1 ? ' slice' : ' slices'));
    var cntSpan = el('span', '', cntTxt);
    cntSpan.style.fontFamily = 'var(--mono)';
    cntSpan.style.fontWeight = slices.length > 0 ? '600' : '400';
    cntSpan.style.color = slices.length > 0 ? 'var(--ink)' : 'var(--muted)';
    tdCount.appendChild(cntSpan);

    // Col 5: Segmented Silicon Bar
    var tdVram = el('td', '');
    var vramWrap = el('div', 'tbl-vram-wrap');
    var segBar = el('div', 'tbl-seg-bar');
    slices.forEach(function (sl, sIdx) {
      var slMem = Math.max(0, Number(sl.mem_limit_mb ?? sl.reserved_mb ?? sl.memory_mb ?? 0));
      var pct = Math.max(3, Math.min(100, (slMem / allocMb) * 100));
      var piece = el('div', 'tbl-seg-piece');
      piece.style.width = pct.toFixed(2) + '%';
      piece.style.background = PALETTE[sIdx % PALETTE.length];
      piece.title = (sl.name || sl.slice_id || 'slice') + ' · ' + formatGibFromMb(slMem) + ' (' + (sl.owner || 'local') + ')';
      if (pct >= 15) piece.textContent = Math.round(slMem / 1024) + 'G';
      segBar.appendChild(piece);
    });
    vramWrap.appendChild(segBar);
    var capRow = el('div', 'tbl-vram-caption');
    capRow.appendChild(el('span', '', formatGibFromMb(resMb) + ' / ' + formatGibFromMb(allocMb)));
    capRow.appendChild(el('span', '', formatGibFromMb(freeMb) + ' free'));
    vramWrap.appendChild(capRow);
    tdVram.appendChild(vramWrap);

    // Col 6: Compute & Thermals
    var tdComp = el('td', '');
    var compWrap = el('div', 'compute-cell-wrap');
    var smTrack = el('div', 'sm-track');
    var smFill = el('div', 'sm-fill');
    var utilPct = Number(gpu.utilization_pct || 0);
    smFill.style.width = Math.min(100, Math.max(utilPct, Number(gpu.compute_reserved_pct || 0))) + '%';
    smTrack.appendChild(smFill);
    compWrap.appendChild(smTrack);
    compWrap.appendChild(el('div', 'compute-sub', utilPct + '% SM · ' + Number(gpu.temperature_c || 0) + '°C · ' + Number(gpu.power_w || 0) + 'W'));
    tdComp.appendChild(compWrap);

    // Col 7: Action
    var tdAct = el('td', '');
    var launchBtn = el('button', 'btn-new-slice', '+ New Slice on GPU');
    launchBtn.type = 'button';
    launchBtn.addEventListener('click', function (ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      openLauncher(node, gpu);
    });
    tdAct.appendChild(launchBtn);

    tr.appendChild(tdGpu);
    tr.appendChild(tdNode);
    tr.appendChild(tdStatus);
    tr.appendChild(tdCount);
    tr.appendChild(tdVram);
    tr.appendChild(tdComp);
    tr.appendChild(tdAct);

    tr.addEventListener('click', function () {
      expandedGpus[gpuKey] = !expandedGpus[gpuKey];
      renderFleet();
    });

    gpusTbody.appendChild(tr);

    // Inline Expanded Slice Drill-Down Row
    if (isExpanded) {
      var detailTr = el('tr', 'gpu-detail-row');
      var detailTd = el('td', '');
      detailTd.colSpan = 7;

      var drawer = el('div', 'detail-drawer');
      var dHead = el('div', 'detail-head');
      var metaStrip = el('div', 'detail-meta-strip');
      metaStrip.appendChild(el('span', '', String(gpu.uuid || 'GPU-' + gpu.index)));
      metaStrip.appendChild(el('span', '', '·'));
      metaStrip.appendChild(el('span', '', 'Live HBM used ' + formatGibFromMb(gpu.used_mb || 0)));
      metaStrip.appendChild(el('span', '', '·'));
      metaStrip.appendChild(el('span', '', Number(node.denials || 0) + ' OOM denials contained on host'));
      dHead.appendChild(metaStrip);
      drawer.appendChild(dHead);

      if (slices.length === 0) {
        var idleBox = el('div', 'inspector-meta', 'No active slices on this GPU. Click "+ New Slice on GPU" to schedule a workload.');
        drawer.appendChild(idleBox);
      } else {
        var subTbl = el('table', 'sub-slices-grid');
        var subHead = el('thead', '');
        var subHeadRow = el('tr', '');
        var cols = ['Workload / Slice', 'Owner / Namespace', 'VRAM Fence / Used', 'SM Share', 'Isolation Policy', 'State'];
        for (var c = 0; c < cols.length; c++) subHeadRow.appendChild(el('th', '', cols[c]));
        subHead.appendChild(subHeadRow);
        subTbl.appendChild(subHead);

        var subBody = el('tbody', '');
        slices.forEach(function (sl, sIdx) {
          var sTr = el('tr', '');
          var slCap = Number(sl.mem_limit_mb ?? sl.reserved_mb ?? sl.memory_mb ?? 0);
          var slUsed = Number(sl.mem_used_mb ?? sl.used_mb ?? slCap);

          var cName = el('td', '');
          var sw = el('span', 'swatch-dot');
          sw.style.background = PALETTE[sIdx % PALETTE.length];
          cName.appendChild(sw);
          var nm = el('strong', '', sl.name || sl.slice_id || sl.id || 'slice');
          nm.style.fontFamily = 'var(--mono)';
          cName.appendChild(nm);

          var cOwn = el('td', '', sl.owner || sl.pod || 'local');
          cOwn.style.fontFamily = 'var(--mono)';
          cOwn.style.color = 'var(--muted)';

          var cMem = el('td', '', formatGibFromMb(slCap) + ' cap · ' + formatGibFromMb(slUsed) + ' live');
          cMem.style.fontFamily = 'var(--mono)';

          var cSm = el('td', '', Number(sl.compute_pct ?? 0) + '%');
          cSm.style.fontFamily = 'var(--mono)';

          var cPol = el('td', '');
          cPol.appendChild(el('span', 'chip', sl.policy || 'hard_cap'));

          var cSt = el('td', '');
          var st = el('span', '', sl.state || sl.status || 'running');
          st.style.fontFamily = 'var(--mono)';
          st.style.fontWeight = '600';
          st.style.color = 'var(--emerald)';
          cSt.appendChild(st);

          sTr.appendChild(cName);
          sTr.appendChild(cOwn);
          sTr.appendChild(cMem);
          sTr.appendChild(cSm);
          sTr.appendChild(cPol);
          sTr.appendChild(cSt);
          subBody.appendChild(sTr);
        });
        subTbl.appendChild(subBody);
        drawer.appendChild(subTbl);
      }

      detailTd.appendChild(drawer);
      detailTr.appendChild(detailTd);
      gpusTbody.appendChild(detailTr);
    }
  }

  function renderFleet() {
    if (!fleetData || !fleetData.summary) return;
    var sum = fleetData.summary;
    var isDemo = Boolean(fleetData.is_demo);

    // Header & Mode Badge
    var badge = byId('cluster-mode-badge');
    if (isDemo) {
      badge.className = 'mode-badge';
      badge.textContent = 'DEMO CLUSTER · ' + sum.nodes_total + ' Nodes · ' + sum.physical_gpus + ' GPUs · ' + sum.active_slices + ' Fractional Slices';
      byId('toggle-poll-btn').hidden = true;
      byId('disconnect-key-btn').hidden = true;
    } else {
      badge.className = 'mode-badge live';
      badge.textContent = 'LIVE FLEET · ' + sum.nodes_online + '/' + sum.nodes_total + ' Nodes Online · ' + sum.physical_gpus + ' GPUs';
      byId('toggle-poll-btn').hidden = false;
      byId('disconnect-key-btn').hidden = false;
    }

    byId('fleet-title').textContent = fleetData.name || 'My GPU Fleet';

    // 5-Metric Executive Strip
    byId('m-gpus').textContent = String(sum.physical_gpus);
    byId('m-gpus-sub').textContent = sum.healthy_gpus + ' healthy · ' + sum.nodes_online + '/' + sum.nodes_total + ' nodes online';

    byId('m-slices').textContent = String(sum.active_slices);
    byId('m-slices-sub').textContent = sum.contained_denials + ' OOM spikes contained (0 crashes)';

    byId('m-density').textContent = Number(sum.packing_ratio || 0).toFixed(2) + '×';
    byId('m-density-sub').textContent = (sum.reserved_vram_mb / 1024).toFixed(0) + ' / ' + (sum.allocatable_vram_mb / 1024).toFixed(0) + ' GiB reserved';

    var hr = Number(sum.estimated_hourly_savings_usd || 0);
    var yr = Math.round(hr * 24 * 365);
    byId('m-savings').textContent = '$' + hr.toFixed(2) + '/hr';
    byId('m-savings-sub').textContent = '~$' + yr.toLocaleString('en-US') + '/yr vs whole-GPU scheduling';

    byId('m-stranded').textContent = formatGibFromMb(sum.stranded_vram_mb);
    byId('m-stranded-sub').textContent = 'Open capacity on active GPUs';

    var nodes = Array.isArray(fleetData.nodes) ? fleetData.nodes : [];
    renderPoolStrip(nodes);

    // Quiet Capacity Advisor Banner
    var highPressureGpus = 0;
    for (var nIdx = 0; nIdx < nodes.length; nIdx++) {
      var gList = Array.isArray(nodes[nIdx].gpus) ? nodes[nIdx].gpus : [];
      for (var gIdx = 0; gIdx < gList.length; gIdx++) {
        var g = gList[gIdx];
        var alloc = Math.max(1, Number(g.allocatable_mb || g.total_mb || 1));
        if (Number(g.reserved_mb || 0) / alloc > 0.8) highPressureGpus += 1;
      }
    }
    var advisor = byId('fabric-advisor');
    if (sum.stranded_vram_mb > 0 || highPressureGpus > 0) {
      advisor.hidden = false;
      byId('advisor-desc').textContent =
        formatGibFromMb(sum.stranded_vram_mb) + ' open VRAM across active GPUs and ' +
        highPressureGpus + ' GPUs above 80% load. Nodus Fabric reclaims idle compute lulls and balloons peak memory.';
    } else {
      advisor.hidden = true;
    }

    // Populate Host Node Filter preserving selection
    var tblSelect = byId('table-node-filter');
    var prevTblNode = tblSelect.value || 'all';
    clearChildren(tblSelect);
    tblSelect.appendChild(el('option', '', 'All Nodes'));
    tblSelect.firstChild.value = 'all';
    for (var tn = 0; tn < nodes.length; tn++) {
      var opt = el('option', '', nodes[tn].hostname || nodes[tn].node_id);
      opt.value = nodes[tn].node_id;
      tblSelect.appendChild(opt);
    }
    tblSelect.value = prevTblNode;
    if (!tblSelect.value) tblSelect.value = 'all';

    var query = (byId('fleet-search').value || '').trim().toLowerCase();
    var modeFilter = byId('node-filter').value || 'all';
    var selectedNodeId = tblSelect.value || 'all';

    var gpusTbody = byId('gpus-tbody');
    clearChildren(gpusTbody);
    var nodesContainer = byId('nodes-container');
    clearChildren(nodesContainer);

    var allSliceRows = [];
    var matchedGpuCount = 0;
    var matchedNodeCount = 0;

    nodes.forEach(function (node) {
      if (modeFilter === 'online' && !node.online) return;
      if (selectedNodeId !== 'all' && node.node_id !== selectedNodeId) return;
      var gpus = Array.isArray(node.gpus) ? node.gpus : [];

      var matchingGpus = gpus.filter(function (gpu) {
        var alloc = Math.max(1, Number(gpu.allocatable_mb || gpu.total_mb || 1));
        var ratio = Number(gpu.reserved_mb || 0) / alloc;
        var freeMb = Number(gpu.free_mb ?? Math.max(0, alloc - Number(gpu.reserved_mb || 0)));
        if (modeFilter === 'pressure' && ratio <= 0.8) return false;
        if (modeFilter === 'free' && freeMb < 4096) return false;

        if (!query) return true;
        var hay = (
          String(node.hostname || '') + ' ' +
          String(node.node_id || '') + ' ' +
          String(gpu.name || '') + ' ' +
          String(gpu.uuid || '')
        ).toLowerCase();
        if (hay.indexOf(query) !== -1) return true;
        var sls = Array.isArray(gpu.slices) ? gpu.slices : [];
        for (var i = 0; i < sls.length; i++) {
          var sHay = (String(sls[i].name || '') + ' ' + String(sls[i].owner || '') + ' ' + String(sls[i].slice_id || '')).toLowerCase();
          if (sHay.indexOf(query) !== -1) return true;
        }
        return false;
      });

      // Collect slices for Workloads table
      gpus.forEach(function (gpu) {
        var sls = Array.isArray(gpu.slices) ? gpu.slices : [];
        sls.forEach(function (sl, sIdx) {
          if (query) {
            var matchStr = (
              String(sl.name || '') + ' ' +
              String(sl.slice_id || '') + ' ' +
              String(sl.owner || '') + ' ' +
              String(node.hostname || '') + ' ' +
              String(gpu.name || '')
            ).toLowerCase();
            if (matchStr.indexOf(query) === -1) return;
          }
          allSliceRows.push({ node: node, gpu: gpu, slice: sl, color: PALETTE[sIdx % PALETTE.length] });
        });
      });

      if (matchingGpus.length === 0) return;
      matchedNodeCount += 1;

      // Render rows into Tab 1 Operational GPU Table
      matchingGpus.forEach(function (gpu) {
        matchedGpuCount += 1;
        renderGpuOperationalRow(gpusTbody, node, gpu);
      });

      // Render visual cards into Tab 3 Silicon Topology Cards
      var nodeBlock = el('section', 'node-block');
      var nodeHead = el('div', 'node-head');
      var titleRow = el('div', 'node-title-row');

      var dot = el('span', 'status-dot' + (node.online ? '' : ' offline'));
      titleRow.appendChild(dot);
      titleRow.appendChild(el('span', 'node-hostname', node.hostname || node.node_id));
      titleRow.appendChild(el('span', 'chip', (node.online ? 'ONLINE · ' : 'STALE · ') + Number(node.age_seconds || 0) + 's ago'));
      titleRow.appendChild(el('span', 'chip', node.surface || 'daemon'));
      var isFabric = String(node.tier || '').indexOf('fabric') === 0;
      titleRow.appendChild(el('span', 'chip' + (isFabric ? ' fabric' : ''), isFabric ? 'Nodus Fabric' : 'Apache-2.0 Core'));

      var rightChips = el('div', 'node-title-row');
      rightChips.appendChild(el('span', 'chip denials', Number(node.denials || 0) + ' OOM denials contained'));

      nodeHead.appendChild(titleRow);
      nodeHead.appendChild(rightChips);
      nodeBlock.appendChild(nodeHead);

      var gpuGrid = el('div', 'gpu-grid');
      matchingGpus.forEach(function (gpu) {
        var card = el('div', 'gpu-card');
        var gpuKey = String(node.node_id) + ':' + String(gpu.index);
        var slices = Array.isArray(gpu.slices) ? gpu.slices : [];
        var allocMb = Math.max(1, Number(gpu.allocatable_mb || gpu.total_mb || 1));
        var resMb = Number(gpu.reserved_mb || 0);
        var freeMb = Number(gpu.free_mb ?? Math.max(0, allocMb - resMb));

        var top = el('div', 'gpu-top');
        var leftInfo = el('div', '');
        leftInfo.appendChild(el('div', 'gpu-name', 'GPU ' + gpu.index + ' · ' + shortGpuLabel(gpu.name)));
        var shortUuid = String(gpu.uuid || 'GPU-' + gpu.index).slice(0, 24);
        leftInfo.appendChild(el('div', 'gpu-meta', shortUuid + ' · NUMA ' + Number(gpu.numa_node ?? 0) + ' · ' + slices.length + ' slice(s)'));

        var healthy = gpu.healthy !== false;
        var hPill = el('span', 'status-pill ' + (healthy ? (slices.length > 0 ? 'healthy' : 'idle') : 'quarantined'), healthy ? (slices.length > 0 ? 'ACTIVE' : 'IDLE') : 'QUARANTINED');
        top.appendChild(leftInfo);
        top.appendChild(hPill);
        card.appendChild(top);

        var hbmLbl = el('div', 'bar-label-row');
        hbmLbl.appendChild(el('span', '', 'HBM (' + Math.round((resMb / allocMb) * 100) + '%)'));
        hbmLbl.appendChild(el('span', '', formatGibFromMb(resMb) + ' / ' + formatGibFromMb(allocMb) + ' (' + formatGibFromMb(freeMb) + ' free)'));
        card.appendChild(hbmLbl);

        var segBar = el('div', 'seg-bar');
        var inspectorBox = el('div', 'slice-inspector');
        var pinnedId = pinnedSlices[gpuKey] || (slices[0] ? (slices[0].slice_id || slices[0].id || '0') : null);
        var initialSlice = null;

        slices.forEach(function (sl, sIdx) {
          var sId = sl.slice_id || sl.id || String(sIdx);
          if (sId === pinnedId) initialSlice = sl;
          var slMem = Math.max(0, Number(sl.mem_limit_mb ?? sl.reserved_mb ?? sl.memory_mb ?? 0));
          var pct = Math.max(2.5, Math.min(100, (slMem / allocMb) * 100));
          var seg = el('div', 'seg-item' + (sId === pinnedId ? ' selected' : ''));
          seg.style.width = pct.toFixed(2) + '%';
          seg.style.background = PALETTE[sIdx % PALETTE.length];
          seg.title = (sl.name || sId) + ' (' + slMem + ' MiB)';
          if (pct >= 12) seg.textContent = (slMem / 1024).toFixed(0) + 'G';

          seg.addEventListener('mouseenter', function () {
            renderInspector(inspectorBox, sl, gpu);
          });
          seg.addEventListener('click', function () {
            pinnedSlices[gpuKey] = sId;
            var siblings = segBar.querySelectorAll('.seg-item');
            for (var k = 0; k < siblings.length; k++) siblings[k].classList.remove('selected');
            seg.classList.add('selected');
            renderInspector(inspectorBox, sl, gpu);
          });
          segBar.appendChild(seg);
        });

        card.appendChild(segBar);
        renderInspector(inspectorBox, initialSlice || slices[0] || null, gpu);
        card.appendChild(inspectorBox);

        var foot = el('div', 'gpu-footer');
        var pills = el('div', 'telemetry-pills');
        pills.appendChild(el('span', '', Number(gpu.utilization_pct || 0) + '% SM'));
        pills.appendChild(el('span', '', '·'));
        pills.appendChild(el('span', '', Number(gpu.temperature_c || 0) + '°C'));
        pills.appendChild(el('span', '', '·'));
        pills.appendChild(el('span', '', Number(gpu.power_w || 0) + 'W'));

        var launchBtn = el('button', 'btn-new-slice', '+ New Slice on GPU');
        launchBtn.type = 'button';
        launchBtn.addEventListener('click', function () {
          openLauncher(node, gpu);
        });

        foot.appendChild(pills);
        foot.appendChild(launchBtn);
        card.appendChild(foot);
        gpuGrid.appendChild(card);
      });

      nodeBlock.appendChild(gpuGrid);
      nodesContainer.appendChild(nodeBlock);
    });

    // Update live tab badges
    byId('tab-count-gpus').textContent = String(matchedGpuCount);
    byId('tab-count-slices').textContent = String(allSliceRows.length);
    byId('tab-count-nodes').textContent = String(matchedNodeCount);

    if (!gpusTbody.firstChild) {
      var trNoGpu = el('tr', '');
      var tdNoGpu = el('td', '', 'No GPUs match the current filter.');
      tdNoGpu.colSpan = 7;
      tdNoGpu.style.color = 'var(--muted)';
      trNoGpu.appendChild(tdNoGpu);
      gpusTbody.appendChild(trNoGpu);
    }

    if (!nodesContainer.firstChild) {
      var emptyCard = el('div', 'node-block', 'No GPU nodes matched your current filter.');
      emptyCard.style.color = 'var(--muted)';
      emptyCard.style.textAlign = 'center';
      nodesContainer.appendChild(emptyCard);
    }

    // Render Tab 2 Workloads & Slices Table
    var tbody = byId('slices-tbody');
    clearChildren(tbody);
    if (allSliceRows.length === 0) {
      var trEmpty = el('tr', '');
      var tdEmpty = el('td', '', 'No active fractional slices match the current filter.');
      tdEmpty.colSpan = 7;
      tdEmpty.style.color = 'var(--muted)';
      trEmpty.appendChild(tdEmpty);
      tbody.appendChild(trEmpty);
    } else {
      allSliceRows.forEach(function (item) {
        var tr = el('tr', '');
        var sl = item.slice;
        var res = Number(sl.mem_limit_mb ?? sl.reserved_mb ?? sl.memory_mb ?? 0);
        var used = Number(sl.mem_used_mb ?? sl.used_mb ?? res);

        var tdName = el('td', '');
        var sw = el('span', 'swatch-dot');
        sw.style.background = item.color;
        tdName.appendChild(sw);
        var strongName = el('strong', '', sl.name || sl.slice_id || sl.id || 'slice');
        strongName.style.fontFamily = 'var(--mono)';
        tdName.appendChild(strongName);

        var tdOwner = el('td', '', sl.owner || sl.pod || 'local');
        tdOwner.style.fontFamily = 'var(--mono)';
        tdOwner.style.color = 'var(--ink-dim)';

        var tdNode = el('td', '', (item.node.hostname || item.node.node_id) + ' · GPU ' + item.gpu.index + ' (' + shortGpuLabel(item.gpu.name) + ')');
        tdNode.style.fontFamily = 'var(--mono)';
        tdNode.style.fontSize = '0.73rem';

        var tdMem = el('td', '', formatGibFromMb(res) + ' cap · ' + formatGibFromMb(used) + ' live');
        tdMem.style.fontFamily = 'var(--mono)';

        var tdComp = el('td', '', Number(sl.compute_pct ?? 0) + '%');
        tdComp.style.fontFamily = 'var(--mono)';

        var tdPol = el('td', '');
        tdPol.appendChild(el('span', 'chip', sl.policy || 'hard_cap'));

        var tdState = el('td', '');
        var stSpan = el('span', '', sl.state || sl.status || 'running');
        stSpan.style.color = 'var(--emerald)';
        stSpan.style.fontFamily = 'var(--mono)';
        stSpan.style.fontWeight = '600';
        tdState.appendChild(stSpan);

        tr.appendChild(tdName);
        tr.appendChild(tdOwner);
        tr.appendChild(tdNode);
        tr.appendChild(tdMem);
        tr.appendChild(tdComp);
        tr.appendChild(tdPol);
        tr.appendChild(tdState);
        tbody.appendChild(tr);
      });
    }
  }

  function fetchLiveFleet() {
    if (!fleetKey) return;
    fetch('/api/v1/fleet/state', {
      headers: { Authorization: 'Bearer ' + fleetKey }
    }).then(function (r) {
      return r.json().then(function (body) {
        return { ok: r.ok, status: r.status, body: body };
      });
    }).then(function (res) {
      if (!res.ok || !res.body || !res.body.ok) {
        byId('error-banner-text').textContent =
          res.status === 401
            ? 'Fleet key rejected (401 Unauthorized). Check your ovgpu_vk_... view key or run "open-vgpu link" again.'
            : res.status === 403
              ? 'Write tokens (ovgpu_wt_...) are forbidden in browser sessions (403). Use your read-only ovgpu_vk_... view key.'
              : 'Failed to load fleet state (HTTP ' + res.status + ').';
        byId('error-banner').hidden = false;
        if (!fleetData) {
          fleetData = makeDemoState();
          renderFleet();
        }
        return;
      }
      byId('error-banner').hidden = true;
      fleetData = res.body;
      lastFetchedMs = Date.now();
      updateFreshnessLabel();
      renderFleet();
    }).catch(function () {
      byId('error-banner-text').textContent = 'Network error polling /api/v1/fleet/state. Retrying automatically…';
      byId('error-banner').hidden = false;
    });
  }

  function startOrResetMode(explicitKey) {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    var resolved = consumeFleetKey(explicitKey);
    fleetKey = resolved.key;
    if (resolved.rejectedWriteToken) {
      byId('error-banner-text').textContent =
        'Write tokens (ovgpu_wt_...) are rejected in browser sessions. Paste your read-only ovgpu_vk_... view key instead.';
      byId('error-banner').hidden = false;
      fleetData = makeDemoState();
      updateFreshnessLabel();
      renderFleet();
      return;
    }
    if (fleetKey) {
      lastFetchedMs = 0;
      updateFreshnessLabel();
      fetchLiveFleet();
      pollTimer = setInterval(function () {
        if (pollingEnabled && fleetKey) fetchLiveFleet();
      }, 5000);
    } else {
      byId('error-banner').hidden = true;
      fleetData = makeDemoState();
      updateFreshnessLabel();
      renderFleet();
    }
  }

  // View Switcher Tabs
  byId('tab-gpus').addEventListener('click', function () { setViewTab('gpus'); });
  byId('tab-workloads').addEventListener('click', function () { setViewTab('workloads'); });
  byId('tab-topology').addEventListener('click', function () { setViewTab('topology'); });

  // Event Listeners
  window.addEventListener('hashchange', function () {
    startOrResetMode();
  });

  byId('fleet-search').addEventListener('input', renderFleet);
  byId('node-filter').addEventListener('change', renderFleet);
  byId('table-node-filter').addEventListener('change', renderFleet);

  byId('toggle-poll-btn').addEventListener('click', function () {
    pollingEnabled = !pollingEnabled;
    this.textContent = pollingEnabled ? 'Pause (5s)' : 'Resume (5s)';
    updateFreshnessLabel();
  });

  byId('refresh-now-btn').addEventListener('click', function () {
    if (fleetKey) {
      fetchLiveFleet();
    } else {
      fleetData = makeDemoState();
      renderFleet();
    }
  });

  byId('disconnect-key-btn').addEventListener('click', function () {
    writeStoredKey('');
    fleetKey = '';
    scrubLocationHash();
    startOrResetMode();
  });

  byId('fallback-demo-btn').addEventListener('click', function () {
    writeStoredKey('');
    fleetKey = '';
    scrubLocationHash();
    startOrResetMode();
  });

  byId('open-link-modal-btn').addEventListener('click', function () {
    byId('connect-modal').hidden = false;
  });
  byId('advisor-action-btn').addEventListener('click', function () {
    byId('connect-modal').hidden = false;
  });
  byId('retry-key-btn').addEventListener('click', function () {
    byId('connect-modal').hidden = false;
  });
  byId('close-connect-modal').addEventListener('click', function () {
    byId('connect-modal').hidden = true;
  });

  byId('copy-link-cmd-btn').addEventListener('click', function () {
    copyWithFeedback(byId('link-cli-snippet').textContent, this, 'Copy');
  });

  byId('connect-key-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var val = (byId('fleet-key-input').value || '').trim();
    if (!val) return;
    var hashIdx = val.indexOf('#key=');
    if (hashIdx !== -1) val = val.slice(hashIdx + 5).trim();
    try {
      val = decodeURIComponent(val).trim();
    } catch (e) {}
    byId('fleet-key-input').value = '';
    byId('connect-modal').hidden = true;
    scrubLocationHash();
    startOrResetMode(val);
  });

  // Launcher modal listeners
  byId('close-launcher-modal').addEventListener('click', function () {
    byId('launcher-modal').hidden = true;
  });
  byId('launcher-mem-slider').addEventListener('input', updateLauncherCode);
  byId('copy-launcher-cli').addEventListener('click', function () {
    copyWithFeedback(byId('launcher-cli-code').textContent, this, 'Copy CLI');
  });
  byId('copy-launcher-k8s').addEventListener('click', function () {
    copyWithFeedback(byId('launcher-k8s-code').textContent, this, 'Copy YAML');
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') {
      byId('connect-modal').hidden = true;
      byId('launcher-modal').hidden = true;
    }
  });
  byId('connect-modal').addEventListener('click', function (ev) {
    if (ev.target === this) this.hidden = true;
  });
  byId('launcher-modal').addEventListener('click', function (ev) {
    if (ev.target === this) this.hidden = true;
  });

  tickTimer = setInterval(updateFreshnessLabel, 1000);
  startOrResetMode();
})();
</script>
</body>
</html>`;
}

export function renderTelemetryDocsHTML(publicStats = {}, nonce = "") {
  const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : "";
  const stats = {
    human_installs_total: safeInt(publicStats.human_installs_total, 0),
    active_installs_7d: safeInt(publicStats.active_installs_7d, 0),
    active_installs_30d: safeInt(publicStats.active_installs_30d, 0),
    physical_gpus_7d: safeInt(publicStats.physical_gpus_7d, 0),
    active_slices_7d: safeInt(publicStats.active_slices_7d, 0),
    install_sh_downloads: safeInt(publicStats.install_sh_downloads, 0),
    fleets_registered: safeInt(publicStats.fleets_registered, 0),
  };

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="description" content="open-vgpu Anonymous Telemetry & Zero-PII Privacy Specification — No IP storage, CI isolation, and 1-variable opt-out.">
<title>Telemetry &amp; Zero-PII Privacy · open-vgpu | Nodus Compute</title>
<style>
:root {
  color-scheme: light;
  --bg: #fbfbf8;
  --paper: #ffffff;
  --bg-elev: #ffffff;
  --bg-well: #f2f4ef;
  --line: #dfe3da;
  --line-bright: #91998a;
  --rule-ink: #161916;
  --ink: #161916;
  --ink-dim: #2f352e;
  --muted: #555c52;
  --accent: #2f6e18;
  --accent-soft: #eff8e9;
  --cyan: #2f6e18;
  --emerald: #1f6b41;
  --rose: #b42318;
  --serif: "Source Serif 4", "Iowan Old Style", "Palatino Linotype", Palatino, Charter, Georgia, serif;
  --sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
* { box-sizing: border-box; }
::selection { background: #dff6cc; color: var(--ink); }
html { font-size: 100%; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 0.9rem/1.64 var(--sans);
  -webkit-font-smoothing: antialiased;
}
h1, h2 {
  font-family: var(--serif);
  font-weight: 400;
  color: var(--ink);
  text-wrap: balance;
}
h1 em, h2 em {
  font-style: italic;
  color: var(--accent);
}
p, li { text-wrap: pretty; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
a { color: inherit; text-decoration: none; }
code, pre { font-family: var(--mono); }
p code, li code {
  font-size: 0.88em;
  background: var(--bg-well);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 1px 5px;
}
.container { max-width: 1040px; margin: 0 auto; padding: 0 24px 56px; }
.topbar {
  border-bottom: 1px solid var(--line);
  background: rgba(251, 251, 248, 0.94);
}
.topbar-inner {
  max-width: 1040px;
  margin: 0 auto;
  padding: 0 24px;
  min-height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
}
.brand-wordmark {
  font: 400 1.35rem/1 var(--serif);
  letter-spacing: -0.04em;
  color: var(--ink);
}
.nav-row { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; font-size: 0.82rem; color: var(--muted); }
.nav-row a:hover { color: var(--accent); }
.hero { padding: 38px 0 24px; border-bottom: 1px solid var(--rule-ink); }
.eyebrow-kicker {
  display: inline-block;
  font: 600 0.68rem/1.1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.11em;
  color: var(--accent);
  border-left: 2px solid var(--accent);
  padding-left: 8px;
  margin-bottom: 10px;
}
.hero h1 { margin: 0 0 10px; font-size: clamp(1.9rem, 4vw, 2.65rem); line-height: 1.08; letter-spacing: -0.042em; }
.hero p { margin: 0; color: var(--muted); max-width: 66ch; font-size: 0.94rem; }
.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 22px 0 26px;
}
.stat-box {
  background: var(--paper);
  border: 1px solid var(--line);
  border-top: 2px solid var(--rule-ink);
  border-radius: 5px;
  padding: 14px 16px;
}
.stat-num { font: 400 1.7rem/1.15 var(--serif); color: var(--accent); font-variant-numeric: tabular-nums; }
.stat-lbl { font-size: 0.74rem; color: var(--muted); margin-top: 4px; }
.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-bottom: 18px;
}
.card {
  background: var(--paper);
  border: 1px solid var(--line);
  border-top: 2px solid var(--rule-ink);
  border-radius: 5px;
  padding: 20px;
}
.card h2 { margin: 0 0 8px; font-size: 1.38rem; letter-spacing: -0.03em; }
.card ul { margin: 8px 0 0; padding-left: 18px; color: var(--muted); font-size: 0.85rem; }
.card li { margin-bottom: 7px; }
.card li strong { color: var(--ink); font-weight: 550; }
details.schema-drawer {
  margin-top: 10px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--bg);
}
details.schema-drawer summary {
  padding: 9px 12px;
  font: 500 0.75rem/1.2 var(--mono);
  color: var(--ink-dim);
  cursor: pointer;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
details.schema-drawer summary::-webkit-details-marker { display: none; }
details.schema-drawer summary::after {
  content: "+ View JSON";
  color: var(--accent);
}
details.schema-drawer[open] summary::after {
  content: "− Hide";
}
pre.schema {
  background: #f5f6f2;
  border: 1px solid #cdd3c7;
  border-radius: 5px;
  padding: 13px;
  font: 0.74rem/1.55 var(--mono);
  overflow-x: auto;
  margin: 10px 0 0;
  color: var(--ink);
}
details.schema-drawer pre.schema {
  margin: 0;
  border: none;
  border-top: 1px solid var(--line);
  border-radius: 0 0 5px 5px;
}
@media (max-width: 820px) {
  .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .two-col { grid-template-columns: 1fr; }
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <a href="/" class="brand">
      <svg width="24" height="15" viewBox="6 30 88 40" fill="none" aria-hidden="true">
        <path d="M12 50H88" stroke="#161916" stroke-width="5.5" stroke-linecap="round"/>
        <circle cx="50" cy="50" r="12" fill="#fbfbf8" stroke="#2f6e18" stroke-width="5.5"/>
      </svg>
      <span class="brand-wordmark">open-vgpu</span>
      <span style="color:var(--muted);font:500 0.75rem/1 var(--mono)">/ telemetry</span>
    </a>
    <nav class="nav-row">
      <a href="/">Home &amp; Slicer</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet" style="color:var(--accent);font-weight:500">Live Fleet Console</a>
      <a href="/api/v1/telemetry/public">Public JSON API</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Nodus Compute ↗</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub ↗</a>
    </nav>
  </div>
</header>

<main class="container">
  <section class="hero">
    <div class="eyebrow-kicker">Privacy Specification</div>
    <h1>Transparent, <em>Zero-IP</em> Telemetry.</h1>
    <p>
      <code>open-vgpu</code> runs 100% offline in air-gapped clusters. When internet access is present, anonymous hardware counts help us prioritize GPU and driver support, with zero IP logging and 1-line opt-out.
    </p>
  </section>

  <section class="stats-grid" aria-label="Public non-CI community aggregates">
    <div class="stat-box">
      <div class="stat-num" id="t-installs">${escapeHtml(String(stats.human_installs_total))}</div>
      <div class="stat-lbl">Human Clusters (CI excluded)</div>
    </div>
    <div class="stat-box">
      <div class="stat-num" id="t-gpus">${escapeHtml(String(stats.physical_gpus_7d))}</div>
      <div class="stat-lbl">Active Physical GPUs (7d)</div>
    </div>
    <div class="stat-box">
      <div class="stat-num" id="t-slices">${escapeHtml(String(stats.active_slices_7d))}</div>
      <div class="stat-lbl">Active Fractional Slices (7d)</div>
    </div>
    <div class="stat-box">
      <div class="stat-num" id="t-downloads">${escapeHtml(String(stats.install_sh_downloads))}</div>
      <div class="stat-lbl">Installer Runs · ${escapeHtml(String(stats.fleets_registered))} Fleets</div>
    </div>
  </section>

  <div class="two-col">
    <section class="card">
      <h2>What is collected</h2>
      <p style="margin:0;color:var(--muted);font-size:0.84rem">A non-blocking background ping with anonymous GPU count, model name, and CLI version.</p>
      <details class="schema-drawer">
        <summary>Schema (open_vgpu.telemetry.v1)</summary>
        <pre class="schema">{
  "schema": "open_vgpu.telemetry.v1",
  "install_id": "a1b2c3d4e5f60718",
  "version": "0.4.0",
  "surface": "cli | k8s_plugin | daemon | ui | fleet_link",
  "command": "slice.run",
  "os": "linux",
  "arch": "x86_64",
  "gpu_count": 4,
  "gpu_models": ["NVIDIA H100 80GB HBM3"],
  "total_vram_mib": 327680,
  "active_slices": 9,
  "tier": "oss | fabric_shared",
  "ci": false
}</pre>
      </details>
    </section>

    <section class="card">
      <h2>What is never collected</h2>
      <ul>
        <li><strong>Zero Client IP Addresses:</strong> Raw client IPs are discarded at the Worker edge and never stored.</li>
        <li><strong>Zero Hostnames or Paths:</strong> Pings never include hostnames, usernames, container names, or file paths.</li>
        <li><strong>Zero Workload Data:</strong> Model weights, prompts, environment variables, and tokens never leave your machine.</li>
        <li><strong>Strict CI Isolation:</strong> Automated CI runs (<code>ci: true</code>) are separated from human cluster counts.</li>
        <li><strong>Fail-Silent Offline Mode:</strong> Air-gapped nodes never block or slow down startup.</li>
      </ul>
    </section>
  </div>

  <section class="card">
    <h2>Instant <em>1-Line</em> Opt-Out</h2>
    <p style="margin:0;color:var(--muted);font-size:0.84rem">Disable telemetry permanently on any host, container, or Helm chart:</p>
    <pre class="schema">export OPEN_VGPU_NO_TELEMETRY=1
# or standard DO_NOT_TRACK:
export DO_NOT_TRACK=1</pre>
  </section>
</main>
<script${nonceAttr}>
(function () {
  function byId(id) { return document.getElementById(id); }
  fetch('/api/v1/telemetry/public').then(function (r) {
    return r.ok ? r.json() : null;
  }).then(function (d) {
    if (!d || !d.ok) return;
    if (byId('t-installs')) byId('t-installs').textContent = String(d.human_installs_total || 0);
    if (byId('t-gpus')) byId('t-gpus').textContent = String(d.physical_gpus_7d || 0);
    if (byId('t-slices')) byId('t-slices').textContent = String(d.active_slices_7d || 0);
    if (byId('t-downloads')) byId('t-downloads').textContent = String(d.install_sh_downloads || 0);
  }).catch(function () {});
})();
</script>
</body>
</html>`;
}
