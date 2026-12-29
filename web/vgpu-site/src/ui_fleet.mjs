// GET /fleet & GET /telemetry — Live Fractional-GPU Fleet Console & Zero-PII Telemetry Documentation
// Pure zero-dependency ESM with strict DOM textContent rendering (zero innerHTML for fleet data) and zero external CDNs.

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
<meta name="description" content="open-vgpu Live Fractional-GPU Fleet Console — Real-time HBM slice topology, packing density, stranded VRAM advisor, and 1-click K8s/CLI slice launcher.">
<title>Live GPU Fleet Console · open-vgpu | Nodus Compute</title>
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
html, body { margin: 0; background: var(--bg); color: var(--ink); font: 13.5px/1.55 var(--sans); -webkit-font-smoothing: antialiased; }
body {
  background: var(--bg);
  min-height: 100vh;
}
h1, h2, h3 {
  font-family: var(--serif);
  font-weight: 400;
  color: var(--ink);
  text-wrap: balance;
}
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
a { color: inherit; text-decoration: none; }
button, input, select { font: inherit; color: inherit; }
button { cursor: pointer; }
code, pre { font-family: var(--mono); }
[hidden] { display: none !important; }
.container { max-width: 1260px; margin: 0 auto; padding: 0 24px; }

/* Topbar */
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
  max-width: 1260px;
  margin: 0 auto;
  padding: 0 24px;
  min-height: 60px;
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
  gap: 9px;
}
.brand-wordmark {
  font: 400 22px/1 var(--serif);
  letter-spacing: -0.04em;
  color: var(--ink);
}
.mode-badge {
  font: 500 10.5px/1 var(--mono);
  padding: 5px 9px;
  border-radius: 999px;
  border: 1px solid #d9b98b;
  background: #fcf6ec;
  color: var(--amber);
  white-space: nowrap;
}
.mode-badge.live {
  border-color: #aed69a;
  background: var(--accent-soft);
  color: var(--accent);
}
.top-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.freshness-txt {
  font: 500 11.5px/1 var(--mono);
  color: var(--muted);
  margin-right: 4px;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 11px;
  border-radius: 6px;
  border: 1px solid var(--line-bright);
  background: var(--paper);
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
  transition: all 0.15s;
  white-space: nowrap;
}
.btn:hover { border-color: var(--ink); background: var(--bg-well); }
.btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}
.btn-primary:hover { background: #245811; border-color: #245811; color: #ffffff; }

/* Fleet Header */
.fleet-header {
  padding: 26px 0 18px;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--rule-ink);
  margin-bottom: 20px;
}
.fleet-header h1 {
  margin: 0;
  font-size: clamp(25px, 3.2vw, 34px);
  letter-spacing: -0.03em;
}
.fleet-sub {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 13.5px;
}

.alert-banner {
  margin-bottom: 16px;
  padding: 12px 15px;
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

/* 5-Metric Executive Strip */
.exec-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 18px;
}
.metric-card {
  background: var(--paper);
  border: 1px solid #c9cfc2;
  border-radius: 6px;
  padding: 15px 16px;
}
.metric-lbl {
  font: 500 11px/1.2 var(--mono);
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.metric-val {
  font: 500 26px/1.2 var(--mono);
  margin: 8px 0 4px;
  letter-spacing: -0.03em;
  color: var(--ink);
}
.metric-val.cyan { color: var(--accent); }
.metric-val.emerald { color: var(--emerald); }
.metric-val.amber { color: var(--amber); }
.metric-val.violet { color: var(--violet); }
.metric-sub { font-size: 11.5px; color: var(--muted); }

/* Nodus Fabric Stranded-VRAM Advisor Banner */
.advisor-banner {
  margin-bottom: 22px;
  padding: 15px 18px;
  border-radius: 6px;
  background: #f6f4fc;
  border: 1px solid #c8bee6;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.advisor-title {
  font: 600 12px/1.3 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--violet);
  margin-bottom: 4px;
}
.advisor-desc {
  font-size: 13px;
  color: var(--ink-dim);
}

/* Filter Toolbar */
.filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 22px 0 14px;
  flex-wrap: wrap;
}
.filter-bar h2 {
  margin: 0;
  font-size: 22px;
  letter-spacing: -0.02em;
}
.filter-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.input-ctrl {
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-radius: 6px;
  padding: 7px 11px;
  font-size: 12.5px;
  color: var(--ink);
  min-width: 210px;
}
.select-ctrl {
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12.5px;
  color: var(--ink);
}

/* Node & GPU Cards */
.nodes-stack {
  display: flex;
  flex-direction: column;
  gap: 18px;
  margin-bottom: 32px;
}
.node-block {
  background: var(--paper);
  border: 1px solid #c9cfc2;
  border-top: 2px solid var(--rule-ink);
  border-radius: 6px;
  padding: 18px;
}
.node-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 14px;
  flex-wrap: wrap;
}
.node-title-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
}
.status-dot.offline {
  background: var(--muted);
}
.node-hostname {
  font: 600 14px/1.2 var(--mono);
  color: var(--ink);
}
.chip {
  font: 500 11px/1 var(--mono);
  padding: 4px 8px;
  border-radius: 4px;
  background: var(--bg-well);
  border: 1px solid var(--line);
  color: var(--ink-dim);
}
.chip.fabric {
  border-color: #c8bee6;
  background: #f6f4fc;
  color: var(--violet);
}
.chip.denials {
  border-color: #b5d8a1;
  background: var(--accent-soft);
  color: var(--accent);
}

.gpu-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.gpu-card {
  background: #fafbf8;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 15px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.gpu-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.gpu-name {
  font-weight: 600;
  font-size: 13.5px;
  color: var(--ink);
}
.gpu-meta {
  font: 400 11px/1.4 var(--mono);
  color: var(--muted);
  margin-top: 2px;
}
.health-badge {
  font: 600 10px/1 var(--mono);
  padding: 4px 7px;
  border-radius: 4px;
  background: var(--accent-soft);
  border: 1px solid #b5d8a1;
  color: var(--accent);
  white-space: nowrap;
}
.health-badge.quarantined {
  background: #fef3f2;
  border-color: #e3a29c;
  color: var(--rose);
}

.bar-label-row {
  display: flex;
  justify-content: space-between;
  font: 500 11.5px/1 var(--mono);
  color: var(--ink-dim);
}
.seg-bar {
  height: 28px;
  border-radius: 5px;
  background: #edf0e9;
  border: 1px solid var(--line-bright);
  display: flex;
  overflow: hidden;
}
.seg-item {
  height: 100%;
  border-right: 1px solid rgba(255, 255, 255, 0.8);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 10px/1 var(--mono);
  color: #ffffff;
  overflow: hidden;
  white-space: nowrap;
  transition: filter 0.15s;
}
.seg-item:hover, .seg-item.selected {
  filter: brightness(1.08);
  box-shadow: inset 0 0 0 2px var(--ink);
}
.sm-mini-bar {
  height: 7px;
  border-radius: 999px;
  background: #edf0e9;
  border: 1px solid var(--line);
  overflow: hidden;
  position: relative;
}
.sm-mini-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--accent), var(--blue));
}

.slice-inspector {
  background: #f2f4ef;
  border: 1px solid #cfd5c9;
  border-radius: 5px;
  padding: 9px 11px;
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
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
  font-size: 11px;
}

.gpu-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
  flex-wrap: wrap;
}
.telemetry-pills {
  display: flex;
  gap: 8px;
  font: 500 11px/1 var(--mono);
  color: var(--muted);
  flex-wrap: wrap;
}
.btn-new-slice {
  background: var(--accent-soft);
  border: 1px solid #aed69a;
  color: var(--accent);
  border-radius: 5px;
  padding: 5px 10px;
  font-size: 11.5px;
  font-weight: 550;
}
.btn-new-slice:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

/* Active Slices Table */
.table-shell {
  background: var(--paper);
  border-top: 1px solid var(--rule-ink);
  border-bottom: 1px solid var(--line-bright);
  overflow-x: auto;
  margin-bottom: 48px;
}
table.slices-tbl {
  width: 100%;
  border-collapse: collapse;
  min-width: 760px;
  font-size: 12.5px;
}
.slices-tbl th, .slices-tbl td {
  padding: 11px 14px;
  text-align: left;
  border-bottom: 1px solid var(--line);
}
.slices-tbl thead th {
  background: #f4f6f1;
  font: 600 11px/1 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}
.slices-tbl tbody tr:hover { background: #f8f9f6; }
.slices-tbl tbody tr:last-child td { border-bottom: none; }

/* Modals / Drawers */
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
  max-width: 620px;
  background: var(--paper);
  border: 1px solid var(--line-bright);
  border-top: 2px solid var(--rule-ink);
  border-radius: 8px;
  padding: 24px;
  box-shadow: 0 24px 64px rgba(22, 25, 22, 0.16);
  max-height: 92vh;
  overflow-y: auto;
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.modal-head h3 { margin: 0; font-size: 22px; }
.close-btn {
  background: var(--bg-well);
  border: 1px solid var(--line-bright);
  border-radius: 5px;
  width: 30px;
  height: 30px;
  font-size: 16px;
  color: var(--muted);
}
.close-btn:hover { color: var(--ink); border-color: var(--ink); }
.code-well {
  background: #f5f6f2;
  border: 1px solid #cdd3c7;
  border-radius: 6px;
  padding: 12px 14px;
  font: 12px/1.55 var(--mono);
  color: var(--ink);
  overflow-x: auto;
  white-space: pre;
  margin: 8px 0 14px;
}

@media (max-width: 1024px) {
  .gpu-grid { grid-template-columns: 1fr; }
  .freshness-txt { display: none; }
}
@media (max-width: 860px) {
  .exec-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .container, .topbar-inner { padding: 0 14px; }
  .exec-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
  .metric-val { font-size: 21px; }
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
        <svg width="26" height="16" viewBox="6 30 88 40" fill="none" aria-hidden="true">
          <path d="M12 50H88" stroke="#161916" stroke-width="5.5" stroke-linecap="round"/>
          <circle cx="50" cy="50" r="12" fill="#fbfbf8" stroke="#2f6e18" stroke-width="5.5"/>
        </svg>
        <span class="brand-wordmark">open-vgpu</span>
        <span style="color:var(--muted);font:500 12px/1 var(--mono)">/ fleet</span>
      </a>
      <span class="mode-badge" id="cluster-mode-badge">DEMO CLUSTER · 3 Nodes · 8 GPUs · 23 Fractional Slices</span>
    </div>

    <div class="top-controls">
      <a class="btn" href="/#slicer">Try the Slicer</a>
      <a class="btn" href="/guides">Migration Guides</a>
      <span class="freshness-txt" id="freshness-indicator">Demo preview</span>
      <button type="button" class="btn" id="toggle-poll-btn" hidden>Pause (5s)</button>
      <button type="button" class="btn" id="refresh-now-btn">Refresh</button>
      <button type="button" class="btn btn-primary" id="open-link-modal-btn">Link Your GPUs (open-vgpu link)</button>
      <a class="btn" href="/telemetry">Privacy</a>
    </div>
  </div>
</header>

<main class="container">
  <div class="fleet-header">
    <div>
      <h1 id="fleet-title">Interactive Demo GPU Fleet</h1>
      <p class="fleet-sub" id="fleet-subtitle">Click or hover any HBM silicon segment to inspect live slice reservations, or click "+ New Slice on GPU" to generate manifests.</p>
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
    <div class="metric-card">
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

  <!-- Nodus Fabric Stranded-VRAM Advisor Banner -->
  <section class="advisor-banner" id="fabric-advisor" hidden>
    <div>
      <div class="advisor-title" id="advisor-title">Nodus Fabric Stranded-VRAM &amp; SM Elasticity Advisor</div>
      <div class="advisor-desc" id="advisor-desc"></div>
    </div>
    <button type="button" class="btn" id="advisor-action-btn" style="border-color:#b7a8e0;color:var(--violet)">Unlock Nodus Fabric (open-vgpu share on)</button>
  </section>

  <!-- Node & GPU Cards Section -->
  <div class="filter-bar">
    <h2>Nodes &amp; Segmented Silicon Topology</h2>
    <div class="filter-inputs">
      <input type="search" class="input-ctrl" id="fleet-search" placeholder="Filter node, GPU, pod, or slice…" autocomplete="off" aria-label="Filter nodes, GPUs, or slices">
      <select class="select-ctrl" id="node-filter" aria-label="Filter node state">
        <option value="all">All Nodes &amp; GPUs</option>
        <option value="online">Online Nodes Only</option>
        <option value="pressure">High VRAM Pressure (&gt;80%)</option>
        <option value="free">Has Free VRAM (&ge;4 GiB)</option>
      </select>
    </div>
  </div>

  <div class="nodes-stack" id="nodes-container"></div>

  <!-- Active Slices & Workloads Table -->
  <div class="filter-bar">
    <h2>Active Fractional Slices &amp; Workloads</h2>
    <div class="filter-inputs">
      <select class="select-ctrl" id="table-node-filter" aria-label="Filter workloads by node">
        <option value="all">All Nodes</option>
      </select>
    </div>
  </div>

  <div class="table-shell">
    <table class="slices-tbl">
      <thead>
        <tr>
          <th>Slice / Workload</th>
          <th>Owner / Pod</th>
          <th>Node &amp; GPU</th>
          <th>Reserved / Live Used VRAM</th>
          <th>SM Compute</th>
          <th>Policy</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody id="slices-tbody"></tbody>
    </table>
  </div>
</main>

<!-- Connect / Link Your GPUs Modal -->
<div class="modal-backdrop" id="connect-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="connect-modal-title">
    <div class="modal-head">
      <h3 id="connect-modal-title">Link Your GPUs to the Live Fleet Console</h3>
      <button type="button" class="close-btn" id="close-connect-modal" aria-label="Close modal">×</button>
    </div>
    <p style="margin:0 0 10px;color:var(--muted);font-size:13px">
      Run one command on any Linux GPU host or Kubernetes node. Your read-only <code>ovgpu_vk_...</code> view key stays exclusively in your browser's URL fragment (<code>#key=...</code>) and is never sent in query parameters or HTTP referrers.
    </p>
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:12px;color:var(--ink-dim)">1. Host CLI or Daemon Link</strong>
      <button type="button" class="btn" id="copy-link-cmd-btn" style="padding:4px 9px;font-size:11px">Copy</button>
    </div>
    <pre class="code-well" id="link-cli-snippet">pip install -U open-vgpu && open-vgpu link --name prod-cluster</pre>

    <strong style="font-size:12px;color:var(--ink-dim)">2. Or Paste an Existing Fleet View Key (<code>ovgpu_vk_...</code>)</strong>
    <form id="connect-key-form" style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
      <input type="password" class="input-ctrl" id="fleet-key-input" style="flex:1" placeholder="ovgpu_vk_..." autocomplete="off" required>
      <button type="submit" class="btn btn-primary">Connect Fleet</button>
    </form>
    <p style="margin:12px 0 0;font-size:11.5px;color:var(--muted)">
      Want elastic CUDA 12.8 Dual Green Contexts + 135.6% VMM ballooning? Run <code>open-vgpu share on --token nodus_et_YOUR_TOKEN</code>.
    </p>
  </div>
</div>

<!-- + New Slice on GPU Launcher Drawer / Modal -->
<div class="modal-backdrop" id="launcher-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="launcher-title">
    <div class="modal-head">
      <h3 id="launcher-title">Launch Fractional Slice on GPU</h3>
      <button type="button" class="close-btn" id="close-launcher-modal" aria-label="Close launcher">×</button>
    </div>
    <p style="margin:0 0 12px;color:var(--muted);font-size:12.5px" id="launcher-gpu-context"></p>
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap">
      <label for="launcher-mem-slider" style="font-size:12.5px;font-weight:600">Slice VRAM Fence:</label>
      <input type="range" id="launcher-mem-slider" min="1024" max="24576" step="1024" value="8192" style="flex:1;accent-color:var(--cyan)">
      <span id="launcher-mem-label" style="font:700 13px/1 var(--mono);color:var(--cyan)">8192 MiB (8.0 GiB)</span>
    </div>
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:12px;color:var(--ink-dim)">CLI Command</strong>
      <button type="button" class="btn" id="copy-launcher-cli" style="padding:4px 9px;font-size:11px">Copy CLI</button>
    </div>
    <pre class="code-well" id="launcher-cli-code"></pre>

    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:12px;color:var(--ink-dim)">Kubernetes Pod Manifest</strong>
      <button type="button" class="btn" id="copy-launcher-k8s" style="padding:4px 9px;font-size:11px">Copy YAML</button>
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
      name: 'Interactive Demo Cluster (Nodus Reference Topology)',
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

  function updateFreshnessLabel() {
    var ind = byId('freshness-indicator');
    if (!fleetKey) {
      ind.textContent = 'Demo preview (no #key set)';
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
    var gibStr = (memMb / 1024).toFixed(memMb % 1024 === 0 ? 0 : 1);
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
        ? 'Hover or click any colored HBM slice segment above to inspect owner, live VRAM, and policy.'
        : '0 active slices on this GPU — 100% allocatable HBM open for fractional scheduling.');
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

  function renderFleet() {
    if (!fleetData || !fleetData.summary) return;
    var sum = fleetData.summary;
    var isDemo = Boolean(fleetData.is_demo);

    // Header & Badges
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
    byId('m-slices-sub').textContent = sum.contained_denials + ' contained OOM denials (0 crashes)';

    byId('m-density').textContent = Number(sum.packing_ratio || 0).toFixed(2) + '×';
    byId('m-density-sub').textContent = (sum.reserved_vram_mb / 1024).toFixed(0) + ' / ' + (sum.allocatable_vram_mb / 1024).toFixed(0) + ' GiB reserved';

    var hr = Number(sum.estimated_hourly_savings_usd || 0);
    var yr = Math.round(hr * 24 * 365);
    byId('m-savings').textContent = '$' + hr.toFixed(2) + '/hr';
    byId('m-savings-sub').textContent = '~$' + yr.toLocaleString('en-US') + '/yr vs whole-GPU scheduling';

    byId('m-stranded').textContent = formatGibFromMb(sum.stranded_vram_mb);
    byId('m-stranded-sub').textContent = sum.stranded_vram_mb + ' MiB free on already-sliced GPUs';

    // Stranded-VRAM / High-Pressure Advisor Banner
    var highPressureGpus = 0;
    var nodes = Array.isArray(fleetData.nodes) ? fleetData.nodes : [];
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
        formatGibFromMb(sum.stranded_vram_mb) + ' stranded HBM detected across sliced GPUs and ' +
        highPressureGpus + ' GPU(s) running above 80% VRAM pressure. Enable Nodus Fabric for CUDA 12.8 Dual Green Context lull recovery and 135.6% VMM 2 MiB HBM ballooning.';
    } else {
      advisor.hidden = true;
    }

    // Populate Table Node Filter preserving selection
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

    // Render Nodes & GPU Silicon Cards strictly with DOM textContent
    var nodesContainer = byId('nodes-container');
    clearChildren(nodesContainer);
    var allSliceRows = [];

    nodes.forEach(function (node) {
      if (modeFilter === 'online' && !node.online) return;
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

      // Collect slices for table
      gpus.forEach(function (gpu) {
        var sls = Array.isArray(gpu.slices) ? gpu.slices : [];
        sls.forEach(function (sl) {
          if (selectedNodeId !== 'all' && node.node_id !== selectedNodeId) return;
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
          allSliceRows.push({ node: node, gpu: gpu, slice: sl });
        });
      });

      if (matchingGpus.length === 0) return;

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
      titleRow.appendChild(el('span', 'chip', 'v' + (node.version || '0.4.0')));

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

        // Top row
        var top = el('div', 'gpu-top');
        var leftInfo = el('div', '');
        leftInfo.appendChild(el('div', 'gpu-name', 'GPU ' + gpu.index + ' · ' + (gpu.name || 'NVIDIA GPU')));
        var shortUuid = String(gpu.uuid || 'GPU-' + gpu.index).slice(0, 24);
        leftInfo.appendChild(el('div', 'gpu-meta', shortUuid + ' · NUMA ' + Number(gpu.numa_node ?? 0) + ' · ' + slices.length + ' slice(s)'));

        var healthy = gpu.healthy !== false;
        var hBadge = el('span', 'health-badge' + (healthy ? '' : ' quarantined'), healthy ? 'HEALTHY' : 'QUARANTINED');
        top.appendChild(leftInfo);
        top.appendChild(hBadge);
        card.appendChild(top);

        // HBM Segmented Silicon Bar
        var hbmLbl = el('div', 'bar-label-row');
        hbmLbl.appendChild(el('span', '', 'HBM Allocation (' + Math.round((resMb / allocMb) * 100) + '%)'));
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
          if (pct >= 11) seg.textContent = (slMem / 1024).toFixed(0) + 'G';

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

        // SM Compute Bar
        var smLbl = el('div', 'bar-label-row');
        smLbl.appendChild(el('span', '', 'SM Compute Activity'));
        smLbl.appendChild(el('span', '', Number(gpu.compute_reserved_pct || 0) + '% reserved · ' + Number(gpu.utilization_pct || 0) + '% live util'));
        card.appendChild(smLbl);

        var smBar = el('div', 'sm-mini-bar');
        var smFill = el('div', 'sm-mini-fill');
        smFill.style.width = Math.min(100, Math.max(Number(gpu.utilization_pct || 0), Number(gpu.compute_reserved_pct || 0))) + '%';
        smBar.appendChild(smFill);
        card.appendChild(smBar);

        // Footer with Temp/Power & + New Slice on GPU launcher
        var foot = el('div', 'gpu-footer');
        var pills = el('div', 'telemetry-pills');
        pills.appendChild(el('span', '', Number(gpu.temperature_c || 0) + '°C'));
        pills.appendChild(el('span', '', '·'));
        pills.appendChild(el('span', '', Number(gpu.power_w || 0) + 'W'));
        pills.appendChild(el('span', '', '·'));
        pills.appendChild(el('span', '', 'Used ' + formatGibFromMb(gpu.used_mb || 0)));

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

    if (!nodesContainer.firstChild) {
      var emptyCard = el('div', 'node-block', 'No GPU nodes matched your current filter.');
      emptyCard.style.color = 'var(--muted)';
      emptyCard.style.textAlign = 'center';
      nodesContainer.appendChild(emptyCard);
    }

    // Render Active Slices Table strictly via DOM textContent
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
        var strongName = el('strong', '', sl.name || sl.slice_id || sl.id || 'slice');
        strongName.style.fontFamily = 'var(--mono)';
        tdName.appendChild(strongName);

        var tdOwner = el('td', '', sl.owner || sl.pod || 'local');
        tdOwner.style.fontFamily = 'var(--mono)';
        tdOwner.style.color = 'var(--ink-dim)';

        var tdNode = el('td', '', (item.node.hostname || item.node.node_id) + ' · GPU ' + item.gpu.index);
        var tdMem = el('td', '', res + ' MiB / ' + used + ' MiB (' + (res / 1024).toFixed(1) + ' GiB)');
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
    // Allow pasting full dashboard URL or raw key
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

  // Close modals on Escape or backdrop click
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
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 14.5px/1.64 var(--sans);
  -webkit-font-smoothing: antialiased;
}
h1, h2 {
  font-family: var(--serif);
  font-weight: 400;
  color: var(--ink);
  text-wrap: balance;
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
  background: rgba(251, 251, 248, 0.92);
}
.topbar-inner {
  max-width: 1040px;
  margin: 0 auto;
  padding: 0 24px;
  min-height: 62px;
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
  font: 400 22px/1 var(--serif);
  letter-spacing: -0.04em;
  color: var(--ink);
}
.nav-row { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; font-size: 13.5px; color: var(--muted); }
.nav-row a:hover { color: var(--accent); }
.hero { padding: 42px 0 26px; border-bottom: 1px solid var(--rule-ink); }
.hero h1 { margin: 0 0 12px; font-size: clamp(28px, 4vw, 40px); letter-spacing: -0.03em; }
.hero p { margin: 0; color: var(--ink-dim); max-width: 74ch; font-size: 15.5px; }
.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 26px 0 30px;
}
.stat-box {
  background: var(--paper);
  border: 1px solid #c9cfc2;
  border-radius: 6px;
  padding: 15px 16px;
}
.stat-num { font: 500 24px/1.2 var(--mono); color: var(--accent); }
.stat-lbl { font-size: 12px; color: var(--muted); margin-top: 4px; }
.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-bottom: 22px;
}
.card {
  background: var(--paper);
  border: 1px solid #c9cfc2;
  border-top: 2px solid var(--rule-ink);
  border-radius: 6px;
  padding: 22px;
}
.card h2 { margin: 0 0 10px; font-size: 22px; letter-spacing: -0.02em; }
.card ul { margin: 8px 0 0; padding-left: 18px; color: var(--ink-dim); font-size: 14px; }
.card li { margin-bottom: 8px; }
pre.schema {
  background: #f5f6f2;
  border: 1px solid #cdd3c7;
  border-radius: 6px;
  padding: 14px;
  font: 12px/1.55 var(--mono);
  overflow-x: auto;
  margin: 10px 0 0;
  color: var(--ink);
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
      <svg width="26" height="16" viewBox="6 30 88 40" fill="none" aria-hidden="true">
        <path d="M12 50H88" stroke="#161916" stroke-width="5.5" stroke-linecap="round"/>
        <circle cx="50" cy="50" r="12" fill="#fbfbf8" stroke="#2f6e18" stroke-width="5.5"/>
      </svg>
      <span class="brand-wordmark">open-vgpu</span>
      <span style="color:var(--muted);font:500 12px/1 var(--mono)">/ telemetry</span>
    </a>
    <nav class="nav-row">
      <a href="/">Home &amp; Slicer</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet" style="color:var(--accent);font-weight:500">Live Fleet Demo</a>
      <a href="/api/v1/telemetry/public">Public JSON API</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Nodus Compute ↗</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub ↗</a>
    </nav>
  </div>
</header>

<main class="container">
  <section class="hero">
    <h1>Transparent, Zero-IP Community Telemetry</h1>
    <p>
      <code>open-vgpu</code> is Apache-2.0 open-source infrastructure built to run 100% offline in air-gapped clusters. When internet egress is available, minimal anonymous hardware counts help prioritize NVIDIA silicon &amp; Kubernetes driver qualification — with zero client IP storage and 1-variable opt-out.
    </p>
  </section>

  <section class="stats-grid" aria-label="Public non-CI community aggregates">
    <div class="stat-box">
      <div class="stat-num" id="t-installs">${escapeHtml(String(stats.human_installs_total))}</div>
      <div class="stat-lbl">Human Clusters / Installs (CI excluded)</div>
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
      <div class="stat-lbl">Hosted install.sh Downloads · ${escapeHtml(String(stats.fleets_registered))} Fleets</div>
    </div>
  </section>

  <div class="two-col">
    <section class="card">
      <h2 style="color:var(--emerald)">What is collected (open_vgpu.telemetry.v1)</h2>
      <p style="margin:0;color:var(--muted);font-size:13px">Non-blocking background ping containing strictly hardware &amp; version shape:</p>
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
    </section>

    <section class="card">
      <h2 style="color:var(--rose)">What is NEVER collected or stored</h2>
      <ul>
        <li><strong>Zero Client IP Addresses:</strong> Raw client IPs (<code>CF-Connecting-IP</code> / <code>X-Forwarded-For</code>) are discarded at the Worker edge and never written to SQLite.</li>
        <li><strong>Zero Hostnames or Paths:</strong> Telemetry pings never transmit hostnames, usernames, container names, CLI arguments, or file paths.</li>
        <li><strong>Zero Workload or Model Data:</strong> Model weights, prompts, environment variables, and tokens never leave your machine.</li>
        <li><strong>Strict CI Isolation:</strong> Automated CI runs (<code>ci: true</code>) are segregated at ingestion so public community GPU metrics reflect real human clusters.</li>
        <li><strong>Fail-Silent Offline Operation:</strong> Air-gapped nodes never block, retry, or degrade workload startup if edge telemetry is unreachable.</li>
      </ul>
    </section>
  </div>

  <section class="card">
    <h2>Instant 1-Line Opt-Out</h2>
    <p style="margin:0;color:var(--muted);font-size:13.5px">Disable anonymous telemetry permanently on any CLI host, container, or Kubernetes Helm release:</p>
    <pre class="schema"># CLI / Daemon / Container environment (honors standard DO_NOT_TRACK=1):
export OPEN_VGPU_NO_TELEMETRY=1
# or:
export DO_NOT_TRACK=1

# Kubernetes Helm deployment:
helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \\
  --namespace kube-system \\
  --set telemetry.enabled=false</pre>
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
