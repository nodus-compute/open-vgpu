"""Local read-only fractional-GPU silicon console & daemon dashboard.

Supports two zero-dependency modes automatically:
  1. Standalone `open-vgpu ui` (`/v1/local-fleet`, `open_vgpu.fleet.node.v1`): renders segmented
     fractional-GPU silicon bars, active slice ledger, packing density, and `$/hr` savings with
     zero token prompt required on local loopback.
  2. Host authority daemon `open-vgpu serve` (`/v1/status`, `nodus.datacenter.v1`): authenticates
     with `Bearer <local_token>` kept strictly in page memory.
"""

HTML = r'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>open-vgpu · Fractional-GPU Silicon Console</title>
<style>
:root{color-scheme:light;--bg:#f6f8fb;--surface:#ffffff;--subtle:#f1f4f9;--ink:#141c28;--muted:#637083;--line:#dfe5ee;--accent:#2f5cf8;--good:#137f66;--good-bg:#e7f6f1;--warn:#946518;--warn-bg:#fff5e3;--danger:#b13737;--shadow:0 2px 10px rgba(20,36,61,.04);--seg-0:#2f5cf8;--seg-1:#0d9488;--seg-2:#7c3aed;--seg-3:#ea580c;--seg-4:#db2777;--seg-5:#0284c7}
@media(prefers-color-scheme:dark){:root:not([data-theme="light"]){color-scheme:dark;--bg:#0d1117;--surface:#151b23;--subtle:#1f2733;--ink:#e6edf5;--muted:#93a0b4;--line:#2a3442;--accent:#7997ff;--good:#6ee7b7;--good-bg:#14352b;--warn:#fbbf24;--warn-bg:#382d18;--danger:#f87171;--shadow:none;--seg-0:#5b82ff;--seg-1:#2dd4bf;--seg-2:#a78bfa;--seg-3:#fb923c;--seg-4:#f472b6;--seg-5:#38bdf8}}
:root[data-theme="dark"]{color-scheme:dark;--bg:#0d1117;--surface:#151b23;--subtle:#1f2733;--ink:#e6edf5;--muted:#93a0b4;--line:#2a3442;--accent:#7997ff;--good:#6ee7b7;--good-bg:#14352b;--warn:#fbbf24;--warn-bg:#382d18;--danger:#f87171;--shadow:none;--seg-0:#5b82ff;--seg-1:#2dd4bf;--seg-2:#a78bfa;--seg-3:#fb923c;--seg-4:#f472b6;--seg-5:#38bdf8}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}button,input,select{font:inherit}button,a,input,select,summary{-webkit-tap-highlight-color:transparent}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible,a:focus-visible{outline:3px solid var(--accent);outline-offset:3px}button,input,select{border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);min-height:40px;padding:9px 13px}button{font-weight:550}button:hover:not(:disabled){background:var(--subtle)}button.primary{background:var(--ink);color:var(--surface);border-color:var(--ink)}button.primary:hover:not(:disabled){opacity:.88}.muted{color:var(--muted)}[hidden]{display:none!important}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}h1,h2,h3,p{margin:0}h1{font-size:30px;line-height:1.2;letter-spacing:-.9px;font-weight:650}h2{font-size:18px;letter-spacing:-.35px;font-weight:650}h3{font-size:15px;font-weight:600;line-height:1.4}code{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}
.topbar{height:70px;border-bottom:1px solid var(--line);background:var(--surface)}.topbar-inner{max-width:1240px;height:100%;margin:auto;padding:0 36px;display:flex;align-items:center;justify-content:space-between;gap:16px}.brand{display:flex;align-items:center;gap:10px;font-size:18px;font-weight:700;letter-spacing:-.5px}.brand-mark{width:26px;height:26px;color:var(--ink)}.separator{height:18px;width:1px;background:var(--line);margin:0 6px}.brand-subtitle{font-size:13px;font-weight:450;letter-spacing:0;color:var(--muted)}.top-actions{display:flex;align-items:center;gap:14px}.text-button{border:0;background:none;min-height:34px;padding:6px 8px;color:var(--muted);font-size:12px}.connection{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--muted)}.connection:before{content:"";width:7px;height:7px;border-radius:50%;background:var(--muted)}.connection[data-state="connected"]:before{background:var(--good)}
main{max-width:1240px;margin:0 auto;padding:38px 36px 32px}.page-heading{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:26px}.page-heading p{margin-top:8px;color:var(--muted);max-width:700px}.refresh-icon{margin-right:7px;vertical-align:-2px}.card{background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow)}
.unlock-card{padding:24px;margin-bottom:24px}.unlock-intro{display:flex;align-items:center;gap:10px;margin-bottom:16px}.unlock-intro span{display:grid;place-items:center;width:34px;height:34px;background:var(--subtle);border-radius:8px}.token-row{display:flex;gap:10px;max-width:620px}.token-row input{flex:1;min-width:0}.unlock-card label{display:block;font-size:12px;font-weight:550;margin-bottom:6px}.unlock-card p{margin-top:9px;font-size:12px;color:var(--muted)}
#summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-bottom:22px}.metric{padding:20px 22px}.metric-label{font-size:12px;font-weight:550;color:var(--muted)}.metric strong{display:block;font-size:30px;line-height:1.2;font-weight:650;letter-spacing:-.8px;margin-top:10px;font-variant-numeric:tabular-nums}.metric-note{display:block;font-size:11px;margin-top:7px;color:var(--muted)}
.status-row{display:flex;justify-content:space-between;align-items:center;gap:14px;font-size:12px;color:var(--muted);margin-bottom:24px}.status-row #status{flex:1}.status-row #freshness{font-variant-numeric:tabular-nums;text-align:right}
.section-heading{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:16px}.filters{display:flex;gap:10px}.filters input{width:220px}.filters input,.filters select{font-size:12px;min-height:36px;padding:7px 11px}
.resource-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}.gpu-card{padding:22px;min-width:0}.gpu-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:18px}.gpu-title{display:flex;gap:12px;min-width:0}.gpu-icon{width:36px;height:36px;border:1px solid var(--line);border-radius:8px;display:grid;place-items:center;flex-shrink:0;color:var(--muted)}.gpu-title code{display:block;color:var(--muted);font-size:11px;margin-top:4px}
.badge{display:inline-flex;align-items:center;gap:5px;border-radius:5px;background:var(--subtle);color:var(--muted);padding:3px 8px;font-size:10px;font-weight:600;white-space:nowrap}.badge[data-tone="good"]{color:var(--good);background:var(--good-bg)}.badge[data-tone="warn"]{color:var(--warn);background:var(--warn-bg)}
.gpu-metrics{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-bottom:16px}.measure-heading{display:flex;align-items:baseline;justify-content:space-between;gap:7px;margin-bottom:8px}.measure-label{font-size:11px;color:var(--muted)}.measure-value{font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}.measure-value.small{font-size:12px}.bar{height:6px;background:var(--subtle);border-radius:6px;overflow:hidden}.bar-fill{height:100%;background:var(--accent);border-radius:6px;width:0}.measure-note{font-size:10px;color:var(--muted);margin-top:6px}
.silicon-wrap{margin-bottom:16px}.silicon-header{display:flex;justify-content:space-between;align-items:baseline;font-size:11px;color:var(--muted);margin-bottom:7px}.silicon-bar{display:flex;height:22px;width:100%;background:var(--subtle);border:1px solid var(--line);border-radius:7px;overflow:hidden;gap:2px;padding:2px}.silicon-seg{height:100%;border-radius:4px;min-width:6px;transition:width .2s ease}.silicon-free{flex:1;height:100%;border-radius:4px;background:transparent}.silicon-legend{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}.legend-pill{display:inline-flex;align-items:center;gap:6px;font-size:11px;padding:3px 8px;border-radius:6px;background:var(--subtle);border:1px solid var(--line)}.legend-dot{width:8px;height:8px;border-radius:2px;flex-shrink:0}
.chips{display:flex;flex-wrap:wrap;gap:6px}.chip{background:var(--subtle);border:1px solid var(--line);border-radius:5px;padding:3px 7px;color:var(--muted);font-size:10px;font-variant-numeric:tabular-nums}
.partitions{border-top:1px solid var(--line);margin-top:16px;padding-top:14px}.partition-heading{font-size:11px;font-weight:550;color:var(--muted);margin-bottom:10px}.partition{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;padding:10px 0;border-top:1px solid var(--line)}.partition:first-of-type{border-top:0}.partition-name{font-size:12px;font-weight:550}.partition code{display:block;color:var(--muted);font-size:10px;margin-top:2px}.partition-memory{grid-column:1/-1;display:flex;align-items:center;gap:10px;font-size:10px;color:var(--muted)}.partition-memory .bar{flex:1;max-width:150px}
.device-details{font-size:11px;color:var(--muted);margin-top:14px}.device-details summary{cursor:pointer;display:list-item;width:fit-content}.detail-list{margin:10px 0 0;display:grid;grid-template-columns:95px minmax(0,1fr);gap:6px 12px}.detail-list dt{color:var(--muted)}.detail-list dd{margin:0;overflow-wrap:anywhere;color:var(--ink)}
.empty{grid-column:1/-1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:44px 24px;min-height:210px;color:var(--muted);border:1px dashed var(--line);border-radius:12px}.empty svg{margin-bottom:12px;color:var(--muted)}.empty h3{color:var(--ink);margin-bottom:6px}.empty p{max-width:460px;font-size:12px}
.bottom-grid{display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:18px;margin-top:24px}.allocation-card{padding:22px;min-width:0}.allocation-card>summary{cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:15px;list-style:none}.allocation-card>summary::-webkit-details-marker{display:none}.allocation-card>summary:after{content:"+";font-size:20px;font-weight:400;color:var(--muted)}.allocation-card[open]>summary:after{content:"−"}.allocation-subtitle{color:var(--muted);font-size:12px;margin-top:4px}.table-wrap{overflow-x:auto;margin-top:18px}table{width:100%;min-width:580px;border-collapse:collapse;font-size:11px}th{text-align:left;color:var(--muted);font-weight:550;padding:0 12px 10px 0}td{border-top:1px solid var(--line);padding:11px 12px 11px 0;vertical-align:top;overflow-wrap:anywhere;max-width:220px}
.participation-card{padding:22px}.participation-title{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.participation-card h2{font-size:14px}.participation-card p{font-size:12px;color:var(--muted);line-height:1.6}.participation-card a{display:inline-block;font-size:12px;font-weight:550;margin-top:12px}
.notices{margin-top:18px;font-size:12px;color:var(--muted)}.notices summary{cursor:pointer}.notices pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin-top:10px}#error:not(:empty){padding:13px 16px;margin:0 0 22px;border:1px solid var(--danger);border-radius:8px;color:var(--danger);font-size:12px;white-space:pre-wrap}
footer{display:flex;justify-content:space-between;gap:20px;border-top:1px solid var(--line);padding-top:20px;margin-top:32px;color:var(--muted);font-size:11px}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
@media(min-width:1100px){.gpu-card:only-child{max-width:740px}}
@media(max-width:850px){main{padding:28px 20px}.topbar-inner{padding:0 20px}.bottom-grid{grid-template-columns:1fr}.resource-grid{grid-template-columns:1fr}.gpu-card:only-child{max-width:none}#summary{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){.brand-subtitle,.separator{display:none}h1{font-size:24px}.token-row{flex-direction:column}footer{display:block}footer span{display:block;margin-bottom:6px}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important}}
</style></head><body>
<div class="topbar"><div class="topbar-inner"><div class="brand"><svg class="brand-mark" viewBox="0 0 28 28" fill="none" aria-hidden="true"><rect width="28" height="28" rx="7" fill="currentColor"/><path d="M8 20V8l12 12V8" stroke="var(--surface)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>open-vgpu</span><span class="separator"></span><span class="brand-subtitle" id="edition-badge">Open Source Core (Apache-2.0)</span></div><div class="top-actions"><label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);cursor:pointer"><input id="auto-refresh" type="checkbox" style="min-height:auto;width:auto;padding:0"> Auto-refresh (5s)</label><button id="theme-toggle" class="text-button" type="button" title="Switch light / dark theme">Theme</button><span id="connection" class="connection">Probing…</span><button id="lock" class="text-button" type="button" hidden>Lock view</button></div></div></div>
<main><header class="page-heading"><div><h1>Fractional-GPU Silicon Console</h1><p>Inspect live fractional VRAM slices, packing density, and consolidation savings, or sync your fleet to <a href="https://vgpu.nodus-compute.ai" target="_blank" rel="noreferrer">vgpu.nodus-compute.ai</a>.</p></div><button id="refresh" type="button" disabled aria-busy="false"><svg class="refresh-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1"/></svg><span id="refresh-label">Refresh inventory</span></button></header>
<section id="login" class="card unlock-card" aria-labelledby="login-title" hidden><div class="unlock-intro"><span aria-hidden="true">↳</span><div><h3 id="login-title">Connect to your local daemon</h3><div class="muted" style="font-size:12px">No Nodus account needed.</div></div></div><form id="token-form"><label for="token">Local API token</label><div class="token-row"><input id="token" type="password" autocomplete="off" required aria-describedby="token-help" placeholder="Enter your local token"><button id="unlock" type="submit" class="primary">Open dashboard</button></div><p id="token-help">Use the token file printed by your daemon. It stays in this page's memory.</p></form></section>
<p id="error" role="alert" aria-atomic="true"></p>
<section id="summary" aria-label="Resource summary"><div class="card metric"><span class="metric-label" id="m1-label">Physical GPUs</span><strong id="gpus">—</strong><span class="metric-note" id="m1-note">Detected on this host</span></div><div class="card metric"><span class="metric-label" id="m2-label">Available GPUs</span><strong id="available-gpus">—</strong><span class="metric-note" id="m2-note">Whole devices · local use</span></div><div class="card metric"><span class="metric-label" id="m3-label">Available partitions</span><strong id="available-partitions">—</strong><span class="metric-note" id="m3-note">Separate from whole GPUs</span></div><div class="card metric"><span class="metric-label" id="m4-label">Held allocations</span><strong id="leases">—</strong><span class="metric-note" id="m4-note">Includes reserved &amp; draining</span></div></section>
<div class="status-row"><p id="status" role="status" aria-live="polite" aria-atomic="true">Connecting to local open-vgpu node…</p><p id="freshness">No observation yet</p></div>
<section aria-labelledby="resources-heading"><div class="section-heading"><h2 id="resources-heading">Your GPU silicon &amp; fractional slices</h2><div class="filters"><label class="sr-only" for="search">Search GPU or slice</label><input id="search" type="search" placeholder="Find GPU, UUID, or slice…" autocomplete="off"><label class="sr-only" for="filter">Resource availability</label><select id="filter"><option value="all">All resources</option><option value="available">Available / Free VRAM</option><option value="held">Sliced / Held</option><option value="busy">Activity detected</option></select></div></div><div id="resources" class="resource-grid"></div></section>
<section class="card" style="padding:20px;margin:22px 0" aria-labelledby="quick-launch-title"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px"><div><h2 id="quick-launch-title">Quick launch &amp; Nodus Fabric</h2><p class="muted" style="font-size:12px">Run workloads inside fractional GPU slices, serve LLMs locally, sync to Fleet Hub, or unlock Nodus Fabric.</p></div><div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="ql-tab primary" data-cmd="open-vgpu run -g 0 -m 12g --sm 50% -- python3 train.py">Slice Run</button><button type="button" class="ql-tab" data-cmd="open-vgpu --allocation-authority standalone serve-model --gpu 0 --engine vllm --model-dir /srv/models/model --port 18000">Local Serve</button><button type="button" class="ql-tab" data-cmd="open-vgpu cloud submit --name my-run --image pytorch/pytorch:latest --gpu a100 -- python3 train.py">Burst Overflow</button><button type="button" class="ql-tab" data-cmd="open-vgpu share on --token nodus_et_YOUR_TOKEN">Share Idle GPUs (Nodus Fabric)</button><button type="button" class="ql-tab" data-cmd="open-vgpu share link">Sync to vgpu.nodus-compute.ai</button></div></div><div style="display:flex;gap:8px;align-items:center"><code id="ql-command" style="flex:1;padding:10px 12px;border-radius:8px;background:var(--subtle);border:1px solid var(--line);display:block">open-vgpu run -g 0 -m 12g --sm 50% -- python3 train.py</code><button type="button" id="ql-copy">Copy</button></div></section>
<div class="bottom-grid"><details class="card allocation-card" id="allocation-details"><summary><div><h2 id="allocations-heading">Slices &amp; allocations</h2><p id="allocation-summary" class="allocation-subtitle">Active software slices and lease lifecycle</p></div></summary><p class="muted" style="font-size:12px;margin-top:16px">Software slices enforce hard VRAM fences via <code>libopenvgpu.so</code>; daemon leases stay held until cleanup is verified.</p><div class="table-wrap"><table><thead><tr><th scope="col" id="th-col1">Slice / Lease</th><th scope="col" id="th-col2">Name / Owner</th><th scope="col" id="th-col3">GPU / Resources</th><th scope="col" id="th-col4">State</th><th scope="col" id="th-col5">Cap / Expires</th></tr></thead><tbody id="allocations"></tbody></table></div><p id="allocations-empty" class="muted" style="font-size:12px;margin-top:16px" hidden>No active slices or recorded allocations.</p></details><section class="card participation-card"><div class="participation-title"><h2 id="side-card-title">Fleet Hub &amp; Nodus Fabric</h2><span id="external" class="badge">Local only</span></div><p id="participation-description">Run <code>open-vgpu link</code> to stream this node's fractional-GPU telemetry to a live shareable dashboard on vgpu.nodus-compute.ai.</p><a id="fleet-hub-link" href="https://vgpu.nodus-compute.ai" target="_blank" rel="noreferrer">Open vgpu.nodus-compute.ai ↗</a></section></div>
<details id="warnings" class="notices" hidden><summary id="warning-summary">Inventory notices</summary><pre id="warning-body"></pre></details>
<footer><span>open-vgpu v0.4.0 · Apache-2.0 Open-Source Core</span><span>Zero-PII local console · <a href="https://vgpu.nodus-compute.ai" target="_blank" rel="noreferrer">vgpu.nodus-compute.ai ↗</a> · <a href="https://github.com/nodus-compute/open-vgpu/blob/main/docs/threat-model.md" target="_blank" rel="noreferrer">Privacy &amp; isolation ↗</a></span></footer></main>
<script>
let uiMode = 'probing',
  credential = '',
  lastStatus = null,
  lastLocalFleet = null,
  receivedAt = 0,
  receivedWallAt = 0,
  lastClock = null,
  clockFailed = false,
  refreshFailed = false,
  renderedFresh = false,
  refreshSequence = 0,
  refreshing = false,
  refreshController = null;
const REFRESH_TIMEOUT_MS = 120000;
const SEG_COLORS = ['var(--seg-0)', 'var(--seg-1)', 'var(--seg-2)', 'var(--seg-3)', 'var(--seg-4)', 'var(--seg-5)'];
const element = (id) => document.getElementById(id);

function node(tag, className, text) {
  const value = document.createElement(tag);
  if (className) value.className = className;
  if (text !== undefined) value.textContent = String(text);
  return value;
}
function cell(row, value) {
  row.append(node('td', '', value));
}
function shortId(value) {
  const s = String(value || '');
  return s.length > 27 ? s.slice(0, 11) + '…' + s.slice(-10) : s;
}
function safeDashboardUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (/^https:\/\/[^\s"'<>]+$/i.test(s)) return s;
  if (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?:[/?#][^\s"'<>]*)?$/i.test(s)) return s;
  return '#';
}
function badge(text, reason) {
  const value = node('span', 'badge', text);
  value.dataset.tone =
    reason === 'available' || reason === 'good'
      ? 'good'
      : ['held', 'busy', 'unhealthy', 'warn'].includes(reason)
        ? 'warn'
        : 'neutral';
  return value;
}
function gib(bytes) {
  return (bytes / 1073741824).toFixed(1) + ' GiB';
}
function mibToGib(mib) {
  return (Number(mib || 0) / 1024).toFixed(1) + ' GiB';
}
function bar(ratio, label) {
  const value = node('div', 'bar');
  const fill = node('div', 'bar-fill');
  value.append(fill);
  if (ratio !== null) {
    fill.style.width = Math.max(0, Math.min(1, ratio)) * 100 + '%';
    value.setAttribute('role', 'meter');
    value.setAttribute('aria-label', label);
    value.setAttribute('aria-valuemin', '0');
    value.setAttribute('aria-valuemax', '100');
    value.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  } else value.setAttribute('aria-hidden', 'true');
  return value;
}
function measure(label, value, ratio, note, small = false) {
  const out = node('div', 'measure'),
    heading = node('div', 'measure-heading');
  heading.append(
    node('span', 'measure-label', label),
    node('strong', 'measure-value' + (small ? ' small' : ''), value),
  );
  out.append(heading, bar(ratio, label), node('p', 'measure-note', note));
  return out;
}
function gpuIcon() {
  const icon = node('span', 'gpu-icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML =
    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/></svg>';
  return icon;
}
function empty(title, description) {
  const out = node('div', 'empty');
  out.append(gpuIcon(), node('h3', '', title), node('p', '', description));
  return out;
}

/* ---------- Standalone Local Fleet Mode (`open-vgpu ui` -> `/v1/local-fleet`) ---------- */
function renderLocalFleet() {
  const data = lastLocalFleet;
  if (!data) return;
  const sum = data.summary || data;
  element('m1-label').textContent = 'Physical GPUs';
  element('m1-note').textContent = data.node_id ? 'Node · ' + data.node_id : 'Detected on this host';
  element('gpus').textContent = String(sum.physical_gpus ?? 0);

  element('m2-label').textContent = 'Active Slices';
  element('m2-note').textContent = mibToGib(sum.reserved_mb || 0) + ' committed VRAM';
  element('available-gpus').textContent = String(sum.active_slices ?? 0);

  element('m3-label').textContent = 'Packing Density';
  element('m3-note').textContent = mibToGib(sum.stranded_vram_mb || 0) + ' free / sliceable VRAM';
  element('available-partitions').textContent = Number(sum.packing_ratio || 0).toFixed(1) + '×';

  element('m4-label').textContent = 'Consolidation Savings';
  element('m4-note').textContent = 'Avoided whole-GPU sprawl';
  element('leases').textContent = '$' + Number(sum.estimated_hourly_savings_usd || 0).toFixed(2) + '/hr';

  if (data.tier === 'fabric_enterprise') {
    element('edition-badge').textContent = 'Nodus Fabric Enterprise · Air-Gapped';
  } else if (data.tier === 'fabric_shared') {
    element('edition-badge').textContent = 'Nodus Fabric Active · Green Contexts + VMM';
  } else {
    element('edition-badge').textContent = 'Open Source Core (Apache-2.0)';
  }

  const query = element('search').value.toLowerCase().trim(),
    filter = element('filter').value;
  const container = element('resources');
  container.replaceChildren();
  const gpus = Array.isArray(data.gpus) ? data.gpus : [];

  for (const gpu of gpus) {
    const slices = Array.isArray(gpu.slices) ? gpu.slices : [];
    const blob = [
      gpu.name,
      gpu.uuid,
      'gpu ' + gpu.index,
      ...slices.map((s) => s.name + ' ' + s.slice_id),
    ].join(' ').toLowerCase();
    if (query && !blob.includes(query)) continue;
    if (filter === 'available' && Number(gpu.free_mb || 0) <= 0) continue;
    if (filter === 'held' && slices.length === 0) continue;
    if (filter === 'busy' && Number(gpu.utilization_gpu_pct || 0) <= 0 && slices.length === 0) continue;

    const card = node('article', 'card gpu-card');
    const heading = node('div', 'gpu-heading'),
      title = node('div', 'gpu-title'),
      titleText = node('div');
    titleText.append(
      node('h3', '', 'GPU ' + gpu.index + ' · ' + (gpu.name || 'Accelerator')),
      node('code', '', shortId(gpu.uuid || ('GPU-' + gpu.index))),
    );
    title.append(gpuIcon(), titleText);
    const statusText = gpu.synthetic
      ? (slices.length + ' slice' + (slices.length === 1 ? '' : 's') + ' · Simulated')
      : slices.length
        ? (slices.length + ' active slice' + (slices.length === 1 ? '' : 's'))
        : 'Available';
    heading.append(title, badge(statusText, slices.length ? 'good' : 'available'));
    card.append(heading);

    const totalMb = Math.max(1, Number(gpu.memory_total_mb || 1));
    const reservedMb = Number(gpu.reserved_mb || 0);
    const freeMb = Number(gpu.free_mb || 0);

    const silWrap = node('div', 'silicon-wrap');
    const silHead = node('div', 'silicon-header');
    silHead.append(
      node('span', '', 'Segmented Silicon Allocation'),
      node('strong', '', mibToGib(reservedMb) + ' / ' + mibToGib(totalMb) + ' (' + Math.round((reservedMb / totalMb) * 100) + '%)'),
    );
    const silBar = node('div', 'silicon-bar');
    const legend = node('div', 'silicon-legend');
    slices.forEach((sl, idx) => {
      const pct = Math.max(1.5, Math.min(100, (Number(sl.mem_limit_mb || 0) / totalMb) * 100));
      const color = SEG_COLORS[idx % SEG_COLORS.length];
      const seg = node('div', 'silicon-seg');
      seg.style.width = pct + '%';
      seg.style.background = color;
      seg.title = sl.name + ' · ' + mibToGib(sl.mem_limit_mb) + ' (' + sl.state + ')';
      silBar.append(seg);

      const pill = node('span', 'legend-pill');
      const dot = node('span', 'legend-dot');
      dot.style.background = color;
      pill.append(dot, node('span', '', sl.name + ' · ' + mibToGib(sl.mem_limit_mb)));
      legend.append(pill);
    });
    const freeSeg = node('div', 'silicon-free');
    freeSeg.title = 'Free sliceable VRAM · ' + mibToGib(freeMb);
    silBar.append(freeSeg);
    const freePill = node('span', 'legend-pill');
    const freeDot = node('span', 'legend-dot');
    freeDot.style.background = 'var(--line)';
    freePill.append(freeDot, node('span', 'muted', mibToGib(freeMb) + ' free'));
    legend.append(freePill);
    silWrap.append(silHead, silBar, legend);
    card.append(silWrap);

    const chips = node('div', 'chips');
    chips.append(
      node('span', 'chip', 'Packing ' + Number(gpu.packing_ratio || 0).toFixed(1) + '×'),
      node('span', 'chip', 'Savings $' + Number(gpu.estimated_hourly_savings_usd || 0).toFixed(2) + '/hr'),
      node('span', 'chip', 'SM Util ' + Number(gpu.utilization_gpu_pct || 0) + '%'),
    );
    if (gpu.temperature_c !== null && gpu.temperature_c !== undefined)
      chips.append(node('span', 'chip', gpu.temperature_c + ' °C'));
    if (gpu.power_draw_w !== null && gpu.power_draw_w !== undefined)
      chips.append(node('span', 'chip', gpu.power_draw_w + ' W'));
    card.append(chips);
    container.append(card);
  }

  if (!container.children.length) {
    container.append(
      empty(
        gpus.length ? 'No matching GPUs or slices' : 'No local GPUs or active slices yet',
        gpus.length
          ? 'Clear the search box or switch the availability filter to view all silicon.'
          : 'Create a fractional slice now (works offline even on a laptop): open-vgpu slice create --gpu 0 --mem 12g --gpu-total-mb 81920',
      ),
    );
  }

  const allSlices = Array.isArray(data.slices) ? data.slices : [];
  element('th-col1').textContent = 'Slice ID';
  element('th-col2').textContent = 'Name';
  element('th-col3').textContent = 'GPU';
  element('th-col4').textContent = 'State';
  element('th-col5').textContent = 'VRAM Cap';
  element('allocations').replaceChildren();
  for (const sl of allSlices) {
    const row = node('tr');
    for (const val of [
      sl.slice_id,
      sl.name,
      'GPU ' + sl.gpu_index,
      sl.state,
      mibToGib(sl.mem_limit_mb) + ' (' + sl.mem_limit_mb + ' MiB)',
    ]) cell(row, val);
    element('allocations').append(row);
  }
  element('allocations-empty').hidden = allSlices.length > 0;
  element('allocation-summary').textContent = allSlices.length + ' active fractional slice' + (allSlices.length === 1 ? '' : 's');
  if (allSlices.length > 0) element('allocation-details').open = true;

  const fl = data.fleet_link || {};
  const safeFleetUrl = fl.dashboard_url ? safeDashboardUrl(fl.dashboard_url) : '#';
  if (fl.linked && safeFleetUrl !== '#') {
    element('external').textContent = 'Fleet linked';
    element('external').dataset.tone = 'good';
    element('participation-description').textContent =
      'Node linked to fleet ' + (fl.fleet_id || '') + '. Run `open-vgpu link --watch` for continuous live telemetry sync.';
    element('fleet-hub-link').href = safeFleetUrl;
    element('fleet-hub-link').textContent = 'Open live Fleet Dashboard ↗';
  } else {
    element('external').textContent = 'Local standalone';
    element('external').dataset.tone = 'neutral';
    element('participation-description').textContent =
      'Run `open-vgpu link` to sync multiple GPU hosts into a live encrypted-key dashboard on vgpu.nodus-compute.ai.';
    element('fleet-hub-link').href = 'https://vgpu.nodus-compute.ai';
    element('fleet-hub-link').textContent = 'Open vgpu.nodus-compute.ai ↗';
  }

  element('connection').textContent = 'Local UI (no token required)';
  element('connection').dataset.state = 'connected';
  element('freshness').textContent = data.observed_at
    ? 'Observed ' + new Date(data.observed_at * 1000).toLocaleTimeString()
    : 'Live';
  element('status').textContent =
    'Live local fractional-GPU ledger · ' + (sum.active_slices || 0) + ' active slice(s) across ' + (sum.physical_gpus || 0) + ' GPU(s).';
}

async function refreshLocalFleet() {
  if (refreshing) return;
  refreshing = true;
  element('refresh').disabled = true;
  element('refresh').setAttribute('aria-busy', 'true');
  element('refresh-label').textContent = 'Refreshing…';
  element('error').textContent = '';
  try {
    const r = await fetch('/v1/local-fleet', { headers: { Accept: 'application/json' } });
    if (!r.ok) throw Error('Local fleet endpoint returned HTTP ' + r.status);
    const data = await r.json();
    if (!data || data.schema !== 'open_vgpu.fleet.node.v1') throw Error('Unexpected local fleet schema');
    lastLocalFleet = data;
    refreshFailed = false;
    renderLocalFleet();
  } catch (err) {
    refreshFailed = true;
    element('connection').textContent = 'Connection unavailable';
    element('connection').dataset.state = 'unavailable';
    element('error').textContent = err.message || 'Could not read /v1/local-fleet.';
  } finally {
    refreshing = false;
    element('refresh').disabled = false;
    element('refresh').setAttribute('aria-busy', 'false');
    element('refresh-label').textContent = 'Refresh inventory';
  }
}

/* ---------- Host Authority Daemon Mode (`open-vgpu serve` -> `/v1/status`) ---------- */
async function request(path, signal) {
  const r = await fetch(path, { signal, headers: { Authorization: 'Bearer ' + credential } });
  let data;
  try {
    data = await r.json();
  } catch {
    const error = Error('The daemon returned an unreadable response. Check it and try again.');
    error.status = r.status;
    throw error;
  }
  if (!r.ok) {
    const error = Error(data?.error?.message || 'Request failed');
    error.status = r.status;
    throw error;
  }
  return data;
}
function validateStatus(value) {
  const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x),
    strings = (x) => Array.isArray(x) && x.every((v) => typeof v === 'string'),
    count = (x) => Number.isSafeInteger(x) && x >= 0;
  const a = value?.availability,
    inv = value?.inventory;
  if (
    !object(value) || value.api_version !== 'nodus.datacenter.v1' ||
    !object(a) || typeof a.state !== 'string' ||
    !Number.isFinite(a.fresh_for_seconds) || a.fresh_for_seconds < 0 || a.fresh_for_seconds > 30 ||
    !count(a.available_gpus) || !count(a.available_partitions) ||
    !Array.isArray(a.resources) || !a.resources.every((x) =>
      object(x) && typeof x.resource_id === 'string' && typeof x.reason === 'string') ||
    !(inv === null || (object(inv) && Number.isFinite(inv.observed_at) &&
      strings(inv.warnings) && Array.isArray(inv.resources) && inv.resources.every((x) =>
        object(x) && typeof x.id === 'string' && typeof x.kind === 'string' &&
        strings(x.modes) && object(x.details)))) ||
    (a.state === 'fresh' && inv === null) ||
    !Array.isArray(value.leases) || !value.leases.every((x) =>
      object(x) && typeof x.id === 'string' && count(x.generation) &&
      typeof x.owner === 'string' && strings(x.resources) &&
      typeof x.state === 'string' && Number.isFinite(x.expires_at)) ||
    !(value.bridge_policy === null || (object(value.bridge_policy) &&
      [true, false, 0, 1].includes(value.bridge_policy.enabled) &&
      Number.isFinite(value.bridge_policy.expires_at)))
  )
    throw Error('The daemon returned an invalid status snapshot. Check its version and try again.');
  return value;
}
function fresh() {
  const a = lastStatus?.availability,
    p = performance.now(),
    w = Date.now(),
    prior = lastClock || { p: receivedAt, w: receivedWallAt };
  const elapsed = [p - receivedAt, w - receivedWallAt];
  if (
    ![p, w, receivedAt, receivedWallAt, prior.p, prior.w, ...elapsed].every(Number.isFinite) ||
    p < prior.p ||
    w < prior.w ||
    elapsed.some((x) => x < 0)
  )
    clockFailed = true;
  lastClock = { p, w };
  return (
    !refreshFailed &&
    !clockFailed &&
    a?.state === 'fresh' &&
    Number.isFinite(a.fresh_for_seconds) &&
    a.fresh_for_seconds >= Math.max(...elapsed) / 1000
  );
}
function utilization(value, current) {
  if (!current) return 'Unavailable';
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?\s*%$/.test(text)) return 'Not reported';
  const n = Number(text.replace('%', ''));
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n + ' %' : 'Not reported';
}
const reasonLabels = {
  available: 'Available',
  held: 'Held',
  busy: 'Activity detected',
  unhealthy: 'Needs attention',
  unsupported: 'Unavailable',
  observe_only: 'Observe only',
  scheduler_managed: 'Scheduler managed',
  unknown: 'Unknown',
  missing: 'Unknown',
  stale: 'Stale',
  clock_uncertain: 'Clock uncertain',
};
const modeLabels = {
  exclusive_gpu: 'Whole GPU',
  exclusive_host: 'Whole host',
  hardware_partition: 'MIG partition',
  gpu_configuration: 'Partition control',
  trusted_mps: 'Trusted MPS',
};
function state(resource, eligibility, current) {
  const reason = current ? eligibility.get(resource.id)?.reason || 'unknown' : 'stale';
  return { reason, label: current ? reasonLabels[reason] || 'Unknown' : 'Unavailable' };
}
function memory(resource, current) {
  const total = resource.details?.memory_capacity_bytes ?? resource.memory_bytes,
    used = resource.details?.memory_used_bytes;
  const validTotal = Number.isFinite(total) && total > 0,
    validUsed = current && validTotal && Number.isFinite(used) && used >= 0 && used <= total;
  return {
    total: validTotal ? total : null,
    used: validUsed ? used : null,
    ratio: validUsed ? used / total : null,
  };
}
function matches(resource, eligibility, current) {
  const query = element('search').value.toLowerCase().trim(),
    filter = element('filter').value;
  return (
    (!query ||
      [resource.id, resource.name, resource.details?.profile]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(query)) &&
    (filter === 'all' || (current && eligibility.get(resource.id)?.reason === filter))
  );
}
function details(resource, current) {
  const detail = node('details', 'device-details');
  detail.append(node('summary', '', 'Device details'));
  const rows = node('dl', 'detail-list');
  const values = [
    ['Resource ID', resource.id],
    ['Driver', resource.details?.driver_version || 'Not reported'],
    [
      'Observed state',
      !current
        ? 'Stale or unavailable'
        : !resource.healthy
          ? 'Unknown / unhealthy'
          : resource.busy
            ? 'Activity detected'
            : 'No activity observed',
    ],
    [
      'Allocation modes',
      (resource.modes || []).map((x) => modeLabels[x] || x).join(', ') || 'Observe only',
    ],
  ];
  for (const [key, value] of values) rows.append(node('dt', '', key), node('dd', '', value));
  detail.append(rows);
  return detail;
}
function renderResources(rs, eligibility, current) {
  const container = element('resources');
  const openDetails = new Set(
    Array.from(container.querySelectorAll('article'))
      .filter((x) => x.querySelector('details')?.open)
      .map((x) => x.dataset.resource),
  );
  container.replaceChildren();
  const devices = rs.filter((x) => x.kind === 'gpu');
  for (const gpu of devices) {
    const children = rs.filter((x) => x.kind === 'partition' && x.parent === gpu.id),
      visibleChildren =
        matches(gpu, eligibility, current) && element('filter').value === 'all'
          ? children
          : children.filter((x) => matches(x, eligibility, current));
    if (!matches(gpu, eligibility, current) && !visibleChildren.length) continue;
    const card = node('article', 'card gpu-card');
    card.dataset.resource = gpu.id;
    const heading = node('div', 'gpu-heading'),
      title = node('div', 'gpu-title'),
      titleText = node('div');
    titleText.append(node('h3', '', gpu.name || 'GPU'), node('code', '', shortId(gpu.id)));
    title.append(gpuIcon(), titleText);
    const local = state(gpu, eligibility, current);
    heading.append(
      title,
      badge(
        current && children.length ? 'Partitioned' : local.label,
        current && children.length ? 'partitioned' : local.reason,
      ),
    );
    card.append(heading);
    const mem = memory(gpu, current),
      util = utilization(gpu.details?.utilization_gpu, current),
      utilRatio = /^[0-9.]+ %$/.test(util) ? Number(util.replace('%', '')) / 100 : null,
      metrics = node('div', 'gpu-metrics');
    metrics.append(
      measure(
        'GPU utilization',
        utilRatio === null ? '—' : util,
        utilRatio,
        current
          ? utilRatio === null
            ? 'Not reported by driver'
            : 'Current observation'
          : 'Refresh to update',
      ),
      measure(
        'Memory used',
        mem.used === null ? '—' : gib(mem.used),
        mem.ratio,
        mem.total === null ? 'Capacity not reported' : 'of ' + gib(mem.total),
        mem.used !== null,
      ),
    );
    card.append(metrics);
    const chips = node('div', 'chips');
    for (const mode of gpu.modes || [])
      chips.append(node('span', 'chip', modeLabels[mode] || mode));
    if (!chips.children.length) chips.append(node('span', 'chip', 'Observe only'));
    card.append(chips);
    if (visibleChildren.length) {
      const group = node('div', 'partitions');
      group.append(
        node(
          'p',
          'partition-heading',
          visibleChildren.length + ' partition' + (visibleChildren.length === 1 ? '' : 's'),
        ),
      );
      for (const child of visibleChildren) {
        const row = node('div', 'partition'),
          label = node('div'),
          local = state(child, eligibility, current),
          mem = memory(child, current);
        label.append(
          node('span', 'partition-name', child.details?.profile || child.name || 'MIG partition'),
          node('code', '', shortId(child.id)),
        );
        row.append(label, badge(local.label, local.reason));
        const usage = node('div', 'partition-memory');
        usage.append(
          bar(mem.ratio, 'Partition memory'),
          node(
            'span',
            '',
            mem.used !== null
              ? gib(mem.used) + ' / ' + gib(mem.total)
              : !current
                ? 'Memory observation unavailable'
                : mem.total !== null
                  ? gib(mem.total) + ' capacity · usage not reported'
                  : 'Memory not reported',
          ),
        );
        row.append(usage);
        group.append(row);
      }
      card.append(group);
    }
    const info = details(gpu, current);
    info.open = openDetails.has(gpu.id);
    card.append(info);
    container.append(card);
  }
  if (!container.children.length)
    container.append(
      empty(
        devices.length ? 'No matching resources' : 'No GPU resources detected',
        devices.length
          ? 'Try another name, resource ID, or availability filter.'
          : 'Check the NVIDIA driver and daemon diagnostics, then refresh the inventory.',
      ),
    );
}
function locked() {
  element('resources').replaceChildren(
    empty(
      'Your GPUs will appear here',
      'Connect to the local daemon to view real utilization, memory, and allocation state.',
    ),
  );
  for (const id of ['gpus', 'leases', 'available-gpus', 'available-partitions'])
    element(id).textContent = '—';
  element('allocations').replaceChildren();
  element('allocation-summary').textContent = 'Lease details and lifecycle history';
  element('external').textContent = 'Unknown';
  element('external').dataset.tone = 'neutral';
  element('participation-description').textContent =
    'Optional capacity participation. Your local GPU management works independently.';
  element('warnings').hidden = true;
  element('warnings').open = false;
  element('warning-body').textContent = '';
  element('allocation-details').open = false;
  element('allocations-empty').hidden = true;
  element('freshness').textContent = 'No observation yet';
}
function render() {
  if (uiMode === 'local_fleet') {
    renderLocalFleet();
    return;
  }
  if (!lastStatus) {
    locked();
    return;
  }
  element('m1-label').textContent = 'Physical GPUs';
  element('m1-note').textContent = 'Detected on this host';
  element('m2-label').textContent = 'Available GPUs';
  element('m2-note').textContent = 'Whole devices · local use';
  element('m3-label').textContent = 'Available partitions';
  element('m3-note').textContent = 'Separate from whole GPUs';
  element('m4-label').textContent = 'Held allocations';
  element('m4-note').textContent = 'Includes reserved & draining';
  element('th-col1').textContent = 'Lease / generation';
  element('th-col2').textContent = 'Owner';
  element('th-col3').textContent = 'Resources';
  element('th-col4').textContent = 'State';
  element('th-col5').textContent = 'Expires';

  const s = lastStatus,
    inv = s.inventory,
    rs = inv?.resources || [],
    a = s.availability,
    current = fresh();
  renderedFresh = current;
  if (!current && !refreshing)
    element('status').textContent = refreshFailed
      ? 'Refresh failed. Availability is unavailable.'
      : 'Snapshot expired. Refresh to check current availability.';
  const eligibility = new Map((a?.resources || []).map((x) => [x.resource_id, x]));
  renderResources(rs, eligibility, current);
  const leases = s.leases || [],
    held = leases.filter((x) => x.state !== 'released');
  element('allocations').replaceChildren();
  for (const x of leases) {
    const row = node('tr');
    for (const value of [
      x.id + ' / ' + x.generation,
      x.owner,
      (x.resources || []).join(', '),
      x.state,
      new Date(x.expires_at * 1000).toLocaleString(),
    ])
      cell(row, value);
    element('allocations').append(row);
  }
  element('allocations-empty').hidden = leases.length > 0;
  element('allocation-summary').textContent =
    held.length + ' held · ' + leases.length + ' recorded';
  element('gpus').textContent = rs.filter((x) => x.kind === 'gpu').length;
  element('leases').textContent = held.length;
  element('available-gpus').textContent = current ? a.available_gpus : '—';
  element('available-partitions').textContent = current ? a.available_partitions : '—';
  const enabled =
    current && s.bridge_policy?.enabled && s.bridge_policy.expires_at > Date.now() / 1000;
  element('external').textContent = !current
    ? 'Unknown'
    : enabled
      ? 'Policy enabled'
      : 'Policy disabled';
  element('external').dataset.tone = enabled ? 'good' : 'neutral';
  element('participation-description').textContent = !current
    ? 'Refresh to check participation policy. Local management remains independent.'
    : enabled
      ? 'External work still requires a current authorized lease. This policy is not proof of paid usage or settled earnings.'
      : 'Your resources remain under local control. Connect through the CLI when you choose to participate.';
  element('freshness').textContent = inv
    ? 'Observed ' + new Date(inv.observed_at * 1000).toLocaleTimeString()
    : 'No observation yet';
  element('connection').textContent = refreshFailed ? 'Connection unavailable' : 'Local daemon';
  element('connection').dataset.state = refreshFailed ? 'unavailable' : 'connected';
  const warnings = inv?.warnings || [];
  element('warnings').hidden = !warnings.length;
  element('warning-summary').textContent =
    warnings.length + ' inventory notice' + (warnings.length === 1 ? '' : 's');
  element('warning-body').textContent = warnings.join('\n');
}
function busy(value) {
  refreshing = value;
  element('token').disabled = value;
  element('unlock').disabled = value;
  element('refresh').disabled = value || (uiMode === 'daemon' && !credential);
  element('refresh').setAttribute('aria-busy', String(value));
  element('refresh-label').textContent = value ? 'Refreshing…' : 'Refresh inventory';
}
async function refresh() {
  if (uiMode === 'local_fleet') {
    await refreshLocalFleet();
    return;
  }
  if (!credential || refreshing) return;
  const sequence = ++refreshSequence,
    controller = new AbortController(),
    focusTarget = document.activeElement;
  let timedOut = false;
  refreshController = controller;
  busy(true);
  element('lock').hidden = false;
  element('error').textContent = '';
  element('status').textContent = 'Reading current GPU inventory…';
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REFRESH_TIMEOUT_MS);
  try {
    await request('/v1/inventory', controller.signal);
    if (sequence !== refreshSequence) return;
    const requestedAt = performance.now(),
      requestedWallAt = Date.now(),
      s = await request('/v1/status', controller.signal);
    if (timedOut) throw Error('Refresh timed out');
    if (sequence !== refreshSequence) return;
    lastStatus = validateStatus(s);
    try {
      const ext = await request('/v1/extension', controller.signal);
      if (ext && ext.installed && ext.healthy) {
        element('edition-badge').textContent = 'Nodus Fabric Active · Green Contexts + VMM';
      } else {
        element('edition-badge').textContent = 'Open Source Core (Apache-2.0)';
      }
    } catch {}
    receivedAt = requestedAt;
    receivedWallAt = requestedWallAt;
    lastClock = null;
    clockFailed = false;
    refreshFailed = false;
    render();
    element('login').hidden = true;
    element('lock').hidden = false;
    element('status').textContent = renderedFresh
      ? 'Fresh snapshot · A new reservation confirms availability.'
      : 'Availability is stale or unavailable. Refresh to check again.';
  } catch (error) {
    if (sequence !== refreshSequence) return;
    refreshFailed = true;
    if (error.status === 401 || error.status === 403) {
      credential = '';
      lastStatus = null;
      element('login').hidden = false;
      element('lock').hidden = true;
    }
    render();
    element('connection').textContent = 'Connection unavailable';
    element('connection').dataset.state = 'unavailable';
    element('status').textContent = 'Refresh failed. Availability is unavailable.';
    element('error').textContent = timedOut
      ? 'The daemon did not respond within 120 seconds. Check it and try again.'
      : error.message || 'Check the local daemon and try again.';
  } finally {
    clearTimeout(timeout);
    if (sequence === refreshSequence) {
      refreshController = null;
      busy(false);
      if (element('login').hidden && ['token', 'unlock'].includes(focusTarget?.id))
        element('refresh').focus();
      else if (
        document.hasFocus() &&
        document.activeElement === document.body &&
        ['token', 'unlock', 'refresh'].some((id) => element(id) === focusTarget)
      )
        focusTarget.focus();
    }
  }
}

setInterval(() => {
  if (uiMode !== 'daemon') return;
  if (lastStatus && renderedFresh && !fresh()) {
    render();
    element('status').textContent = refreshing
      ? 'Refreshing. The previous observation is now stale.'
      : 'Snapshot expired. Refresh to check current availability.';
  } else if (
    lastStatus &&
    element('external').textContent === 'Policy enabled' &&
    lastStatus.bridge_policy?.expires_at <= Date.now() / 1000
  )
    render();
}, 1000);

element('token-form').onsubmit = (event) => {
  event.preventDefault();
  if (refreshing) return;
  uiMode = 'daemon';
  credential = element('token').value;
  element('token').value = '';
  refresh();
};
element('refresh').onclick = refresh;
let autoTimer = null;
element('auto-refresh').onchange = (ev) => {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null; }
  if (ev.target.checked) {
    autoTimer = setInterval(() => {
      if (!refreshing && (uiMode === 'local_fleet' || credential)) refresh();
    }, 5000);
  }
};
element('theme-toggle').onclick = () => {
  const root = document.documentElement;
  const cur = root.dataset.theme;
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const next = cur ? (cur === 'dark' ? 'light' : 'dark') : (prefersDark ? 'light' : 'dark');
  root.dataset.theme = next;
};
for (const btn of document.querySelectorAll('.ql-tab')) {
  btn.onclick = () => {
    for (const b of document.querySelectorAll('.ql-tab')) b.classList.remove('primary');
    btn.classList.add('primary');
    element('ql-command').textContent = btn.dataset.cmd;
  };
}
element('ql-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(element('ql-command').textContent);
    element('ql-copy').textContent = 'Copied!';
    setTimeout(() => { element('ql-copy').textContent = 'Copy'; }, 1500);
  } catch {}
};
element('search').oninput = () => render();
element('filter').onchange = () => render();
element('lock').onclick = () => {
  ++refreshSequence;
  refreshController?.abort();
  refreshController = null;
  credential = '';
  lastStatus = null;
  renderedFresh = false;
  element('login').hidden = false;
  element('lock').hidden = true;
  element('connection').textContent = 'Not connected';
  element('connection').dataset.state = '';
  element('status').textContent = 'View locked. Enter your local token to reconnect.';
  element('freshness').textContent = 'No observation yet';
  element('error').textContent = '';
  element('search').value = '';
  element('filter').value = 'all';
  render();
  busy(false);
  element('token').focus();
};

(async function boot() {
  locked();
  try {
    const r = await fetch('/v1/local-fleet', { headers: { Accept: 'application/json' } });
    if (r.ok) {
      const data = await r.json();
      if (data && data.schema === 'open_vgpu.fleet.node.v1') {
        uiMode = 'local_fleet';
        lastLocalFleet = data;
        element('login').hidden = true;
        element('lock').hidden = true;
        element('refresh').disabled = false;
        renderLocalFleet();
        return;
      }
    }
  } catch {}
  uiMode = 'daemon';
  element('login').hidden = false;
  element('connection').textContent = 'Not connected';
  element('status').textContent = 'Connect to see your GPU inventory.';
})();
</script></body></html>'''

import base64 as _base64
import hashlib as _hashlib

_INLINE_SCRIPT_BODY = HTML.split("<script>", 1)[1].split("</script>", 1)[0]
SCRIPT_SHA256_B64 = _base64.b64encode(_hashlib.sha256(_INLINE_SCRIPT_BODY.encode("utf-8")).digest()).decode("ascii")
DASHBOARD_CSP = (
    f"default-src 'self'; "
    f"script-src 'sha256-{SCRIPT_SHA256_B64}'; "
    f"style-src 'unsafe-inline'; "
    f"connect-src 'self'; "
    f"frame-ancestors 'none'; "
    f"base-uri 'none'"
)
