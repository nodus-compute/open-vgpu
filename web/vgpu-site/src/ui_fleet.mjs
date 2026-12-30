// GET /fleet & GET /telemetry — Live Fractional-GPU Fleet Console & Zero-PII Telemetry Documentation
// Canonical nodus-compute-hub design system:
//   - /fleet uses sites/nodus-console (--nd-* tokens, Inter Variable + JetBrains Mono Variable, collapsible rail + framed console).
//   - /telemetry uses sites/nodus-landing (Instrument Sans + JetBrains Mono Variable, --ink/--purple/--white tokens, Nodus masthead & footer).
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
<html lang="en" data-theme="light">
<head>
  <link rel="icon" href="/marks/nodus.svg">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="description" content="open-vgpu Live GPU Fleet Console — Pool summary, per-GPU HBM silicon allocation, expandable slice drill-down, and 1-click K8s or CLI slice launcher.">
  <title>Live GPU Fleet Console · open-vgpu | Nodus Compute</title>
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/inter.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/jetbrains-mono.woff2">
  <style>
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
  --nd-font-sans: "Inter Variable", Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --nd-font-mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --nd-tracking-display: -0.016em;
  --nd-tracking-ui: -0.006em;

  --nd-sidebar-width: 236px;
  --nd-sidebar-collapsed-width: 56px;
  --nd-nav-item-height: 36px;
  --nd-control-height: 34px;
  --nd-control-height-sm: 30px;
  --nd-table-header-height: 38px;
  --nd-cell-padding-x: 16px;
  --nd-radius-sm: 4px;
  --nd-radius-md: 6px;
  --nd-radius-lg: 8px;
  --nd-radius-xl: 10px;
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --nd-bg-canvas: #101010;
  --nd-bg-shell: #151515;
  --nd-bg-subtle: #161616;
  --nd-bg-muted: #1a1a1a;
  --nd-bg-hover: #1b1b1b;
  --nd-bg-selected: #222222;
  --nd-bg-nav-active: #1f1f1f;
  --nd-bg-badge: #222222;
  --nd-bg-overlay: rgba(0, 0, 0, 0.65);

  --nd-surface-card: #151515;
  --nd-surface-raised: #1b1b1b;
  --nd-surface-sunken: #131313;

  --nd-border-default: #2a2a2a;
  --nd-border-subtle: #202020;
  --nd-border-shell: #1e1e1e;
  --nd-border-strong: #383838;
  --nd-border-control: #3a3a3a;

  --nd-text-primary: #ededed;
  --nd-text-body: #d4d4d4;
  --nd-text-secondary: #b3b3b3;
  --nd-text-muted: #8c8c8c;
  --nd-text-faint: #666666;

  --nd-action-primary: #16230f;
  --nd-action-primary-hover: #1d2f14;
  --nd-action-primary-fg: #7ee26a;
  --nd-action-primary-border: #5bb54a;

  --nd-action-secondary: #151515;
  --nd-action-secondary-hover: #1d1d1d;
  --nd-action-secondary-border: #303030;
  --nd-action-secondary-fg: #ededed;

  --nd-action-ghost-hover: #1e1e1e;
  --nd-action-ghost-fg: #a3a3a3;

  --nd-accent: #7ee26a;
  --nd-success-fg: #7ee26a;
  --nd-success-dot: #6fd65a;
  --nd-success-bg: #142211;
  --nd-success-border: #24401c;
  --nd-danger-fg: #f1817a;
  --nd-danger-dot: #ee5f55;
  --nd-danger-bg: #2a1514;
  --nd-danger-border: #4a2320;
  --nd-warning-fg: #e9b14f;
  --nd-warning-dot: #e0a03a;
  --nd-warning-bg: #2a2010;
  --nd-warning-border: #4a3a1c;
  --nd-neutral-dot: #737373;

  --nd-focus-color: #7ee26a;
  --nd-shadow-dialog: 0 16px 48px rgba(0, 0, 0, 0.65);
}

:root,
:root[data-theme="light"] {
  color-scheme: light;
  --nd-bg-canvas: #ffffff;
  --nd-bg-shell: #fafafa;
  --nd-bg-subtle: #fafafa;
  --nd-bg-muted: #f5f5f5;
  --nd-bg-hover: #f5f5f5;
  --nd-bg-selected: #efefef;
  --nd-bg-nav-active: #efefef;
  --nd-bg-badge: #f0f0f0;
  --nd-bg-overlay: rgba(10, 10, 10, 0.4);

  --nd-surface-card: #ffffff;
  --nd-surface-raised: #ffffff;
  --nd-surface-sunken: #fafafa;

  --nd-border-default: #e5e5e5;
  --nd-border-subtle: #eeeeee;
  --nd-border-shell: #ececec;
  --nd-border-strong: #c7c7c7;
  --nd-border-control: #969696;

  --nd-text-primary: #171717;
  --nd-text-body: #262626;
  --nd-text-secondary: #404040;
  --nd-text-muted: #6b6b6b;
  --nd-text-faint: #a3a3a3;

  --nd-action-primary: #edf7e9;
  --nd-action-primary-hover: #e2f2dc;
  --nd-action-primary-fg: #1d5f14;
  --nd-action-primary-border: #2c7a1b;

  --nd-action-secondary: #ffffff;
  --nd-action-secondary-hover: #f5f5f5;
  --nd-action-secondary-border: #dcdcdc;
  --nd-action-secondary-fg: #171717;

  --nd-action-ghost-hover: #f0f0f0;
  --nd-action-ghost-fg: #525252;

  --nd-accent: #2c7a1b;
  --nd-success-fg: #2c7a1b;
  --nd-success-dot: #3b9a27;
  --nd-success-bg: #eef7ea;
  --nd-success-border: #cfe8c6;
  --nd-danger-fg: #b3261e;
  --nd-danger-dot: #d93025;
  --nd-danger-bg: #fdecea;
  --nd-danger-border: #f6cdc9;
  --nd-warning-fg: #8a5a10;
  --nd-warning-dot: #d08b1f;
  --nd-warning-bg: #fbf3e3;
  --nd-warning-border: #f0dcb4;
  --nd-neutral-dot: #a3a3a3;

  --nd-focus-color: #2c7a1b;
  --nd-shadow-dialog: 0 2px 4px rgba(0, 0, 0, 0.05), 0 16px 48px rgba(0, 0, 0, 0.14);
}

*, *::before, *::after { box-sizing: border-box; border-color: var(--nd-border-default); }
[hidden] { display: none !important; }

body {
  margin: 0;
  min-height: 100dvh;
  font-family: var(--nd-font-sans);
  font-feature-settings: "cv11", "ss03";
  font-size: 13px;
  line-height: 20px;
  letter-spacing: var(--nd-tracking-ui);
  font-variant-numeric: tabular-nums;
  color: var(--nd-text-primary);
  background: var(--nd-bg-shell);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

p, h1, h2, h3, h4, dl, dt, dd, pre, ul, ol { margin: 0; padding: 0; }
ul, ol { list-style: none; }
a { color: inherit; text-decoration: none; }
button, input, select, textarea { font: inherit; font-variant-numeric: tabular-nums; color: inherit; }
button { cursor: pointer; background: transparent; border: 0; }
code, pre { font-family: var(--nd-font-mono); }
:focus-visible { outline: 2px solid var(--nd-focus-color); outline-offset: 2px; }

.mono {
  font-family: var(--nd-font-mono);
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

/* Nodus Console App Shell */
.nd-app-shell {
  display: flex;
  min-height: 100dvh;
  background: var(--nd-bg-shell);
}

.nd-sidebar {
  width: var(--nd-sidebar-width);
  flex-shrink: 0;
  position: sticky;
  top: 0;
  height: 100dvh;
  background: var(--nd-bg-shell);
  transition: width 140ms ease;
  z-index: 25;
}

@media (min-width: 768px) {
  .nd-app-shell.rail-collapsed .nd-sidebar { width: var(--nd-sidebar-collapsed-width); }
  .rail-collapsed .nd-sidebar .nd-rail-label { display: none; }
  .rail-collapsed .nd-rail-top, .rail-collapsed .nd-nav-item { justify-content: center; padding-inline: 0; }
  .rail-collapsed .nd-rail-status-row { flex-direction: column; }
}

.nd-rail {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 0 8px;
}

.nd-rail-top {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 10px 0;
}

.nd-mark-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 4px;
  color: var(--nd-text-primary);
  border-radius: var(--nd-radius-md);
  font-weight: 650;
  font-size: 17px;
  letter-spacing: -0.035em;
}
.nd-mark-link:hover { background: var(--nd-bg-hover); }

.nodus-mark {
  width: 28px;
  height: 18px;
  display: inline-block;
  flex: none;
  background: currentColor;
  -webkit-mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
  mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
}

.mobile-brand {
  display: none;
  align-items: center;
  gap: 6px;
  color: var(--nd-text-primary);
  font-weight: 650;
  font-size: 15px;
  letter-spacing: -0.035em;
}
[data-theme="light"] .theme-sun,
[data-theme="dark"] .theme-moon { display: none; }

.nd-rail-scroll {
  margin-top: 24px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 6px 12px;
}

.nd-nav-caption {
  margin: 0 10px 5px;
  font-size: 11px;
  font-weight: 500;
  color: var(--nd-text-muted);
}

.nd-nav-list { display: flex; flex-direction: column; gap: 2px; }
.nd-nav-secondary { margin-top: 16px; padding-top: 6px; }

.nd-nav-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  height: var(--nd-nav-item-height);
  padding: 0 10px;
  border-radius: var(--nd-radius-md);
  font-size: 13px;
  font-weight: 450;
  color: var(--nd-text-secondary);
  text-align: left;
  transition: background 100ms ease, color 100ms ease;
}
.nd-nav-item svg { width: 16px; height: 16px; flex-shrink: 0; color: var(--nd-text-muted); }
.nd-nav-item:hover { background: var(--nd-bg-hover); color: var(--nd-text-primary); }
.nd-nav-item:hover svg { color: var(--nd-text-primary); }
.nd-nav-item[aria-current="page"] {
  background: var(--nd-bg-nav-active);
  color: var(--nd-text-primary);
  font-weight: 500;
}
.nd-nav-item[aria-current="page"] svg { color: var(--nd-accent); }
.nd-nav-item-sm { height: 32px; color: var(--nd-text-muted); }

.nd-rail-footer {
  border-top: 1px solid var(--nd-border-shell);
  padding: 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.nd-rail-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.nd-conn-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--nd-text-muted);
  min-width: 0;
}
.nd-dot {
  width: 6px;
  height: 6px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: var(--nd-neutral-dot);
}
.nd-conn-line[data-live="true"] .nd-dot { background: var(--nd-success-dot); }

.nd-icon-btn {
  display: inline-flex;
  width: 28px;
  height: 28px;
  align-items: center;
  justify-content: center;
  border-radius: var(--nd-radius-md);
  color: var(--nd-text-muted);
}
.nd-icon-btn svg { width: 15px; height: 15px; }
.nd-icon-btn:hover { background: var(--nd-bg-hover); color: var(--nd-text-primary); }

#mobile-nav-open, .nd-mobile-close { display: none; }

/* Framed Console Surface */
.console-frame {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--nd-bg-canvas);
  min-height: calc(100dvh - 16px);
  margin: 8px 8px 8px 0;
  border: 1px solid var(--nd-border-default);
  border-radius: 10px;
  overflow: clip;
}

.console-context {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 54px;
  padding: 0 24px;
  border-bottom: 1px solid var(--nd-border-subtle);
  background: var(--nd-bg-canvas);
  flex-wrap: wrap;
}

.nd-context-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.nd-context-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.nd-crumb-org { color: var(--nd-text-muted); font-size: 13px; }
.nd-crumb-sep { color: var(--nd-text-faint); font-family: var(--nd-font-mono); }
.nd-crumb-cur { color: var(--nd-text-secondary); font-weight: 500; }

.mode-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--nd-radius-sm);
  font: 500 11px/1 var(--nd-font-mono);
  border: 1px solid var(--nd-warning-border);
  background: var(--nd-warning-bg);
  color: var(--nd-warning-fg);
  white-space: nowrap;
}
.mode-badge::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--nd-warning-dot);
}
.mode-badge.live {
  border-color: var(--nd-success-border);
  background: var(--nd-success-bg);
  color: var(--nd-success-fg);
}
.mode-badge.live::before { background: var(--nd-success-dot); }

.freshness-txt {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font: 450 11.5px/1 var(--nd-font-mono);
  color: var(--nd-text-muted);
  padding: 0 4px;
}

/* Controls & Buttons (nodus-console) */
.input, select.input {
  max-width: 100%;
  min-width: 0;
  height: var(--nd-control-height-sm);
  padding: 0 10px;
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  background: var(--nd-bg-canvas);
  color: var(--nd-text-primary);
  font-size: 12.5px;
}
.input:hover, select.input:hover { border-color: var(--nd-border-strong); }
.input::placeholder { color: var(--nd-text-muted); }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--nd-control-height-sm);
  padding: 0 11px;
  border-radius: var(--nd-radius-md);
  border: 1px solid var(--nd-action-secondary-border);
  background: var(--nd-action-secondary);
  color: var(--nd-action-secondary-fg);
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 100ms ease, border-color 100ms ease;
}
.btn:hover { background: var(--nd-action-secondary-hover); border-color: var(--nd-border-strong); }
.btn-xs { height: 26px; padding: 0 9px; font-size: 12px; }

.btn-primary, .btn-new-slice {
  background: var(--nd-action-primary);
  border: 1px solid var(--nd-action-primary-border);
  color: var(--nd-action-primary-fg);
}
.btn-primary:hover, .btn-new-slice:hover {
  background: var(--nd-action-primary-hover);
  border-color: var(--nd-accent);
  color: var(--nd-action-primary-fg);
}
.btn-new-slice {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 9px;
  border-radius: var(--nd-radius-sm);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}

/* Console Page Layout */
.nd-page {
  width: 100%;
  max-width: 1480px;
  margin: 0 auto;
  padding: 24px clamp(18px, 2vw, 32px) 60px;
  min-width: 0;
}

.nd-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 20px;
  flex-wrap: wrap;
}
.nd-page-header h1 {
  font-size: 24px;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: var(--nd-tracking-display);
  color: var(--nd-text-primary);
}
.fleet-sub {
  margin-top: 4px;
  color: var(--nd-text-muted);
  font-size: 13px;
}

/* Toasts & Callouts */
.toast-banner, .nd-callout {
  margin-bottom: 16px;
  padding: 11px 15px;
  border-radius: var(--nd-radius-lg);
  border: 1px solid var(--nd-success-border);
  background: var(--nd-success-bg);
  color: var(--nd-success-fg);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.toast-banner[data-kind="error"] {
  border-color: var(--nd-danger-border);
  background: var(--nd-danger-bg);
  color: var(--nd-danger-fg);
}
.advisor-copy {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  min-width: 0;
}
.advisor-title {
  font: 600 11px/1.2 var(--nd-font-mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--nd-success-fg);
  white-space: nowrap;
}
.advisor-desc {
  color: var(--nd-text-body);
}

/* 5-Metric Console Summary Grid */
.exec-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-lg);
  background: var(--nd-surface-card);
  margin-bottom: 14px;
  overflow: hidden;
}
.metric-card {
  padding: 15px 17px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.metric-card + .metric-card {
  border-left: 1px solid var(--nd-border-subtle);
}
.metric-lbl {
  font-size: 12px;
  font-weight: 500;
  color: var(--nd-text-muted);
}
.metric-val {
  font-size: 22px;
  line-height: 1.2;
  font-weight: 550;
  letter-spacing: var(--nd-tracking-display);
  color: var(--nd-text-primary);
  font-variant-numeric: tabular-nums;
}
.metric-val.cyan, .metric-val.emerald { color: var(--nd-accent); }
.metric-val.amber { color: var(--nd-warning-fg); }
.metric-sub {
  font-size: 11.5px;
  color: var(--nd-text-muted);
}

/* Accelerator Pool Strip */
.pool-strip-wrap {
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-lg);
  padding: 10px 14px;
  margin-bottom: 14px;
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.pool-strip-label {
  font: 500 11px/1.2 var(--nd-font-mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--nd-text-muted);
  white-space: nowrap;
}
.pool-pills {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex: 1;
}
.pool-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  border-radius: var(--nd-radius-md);
  background: var(--nd-bg-subtle);
  border: 1px solid var(--nd-border-default);
  font-size: 12px;
}
.pool-model {
  font: 550 12px/1 var(--nd-font-mono);
  color: var(--nd-text-primary);
}
.pool-counts {
  font: 500 11.5px/1 var(--nd-font-mono);
  color: var(--nd-accent);
}
.pool-mini-track {
  width: 52px;
  height: 5px;
  border-radius: 999px;
  background: var(--nd-bg-selected);
  overflow: hidden;
}
.pool-mini-fill {
  height: 100%;
  background: var(--nd-accent);
}
.pool-vram {
  font: 400 11.5px/1 var(--nd-font-mono);
  color: var(--nd-text-muted);
}

/* Segmented View Tabs + Filters (matches nodus-console .instance-toolbar & .instance-segments) */
.instance-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 18px 0 13px;
  flex-wrap: wrap;
}
.instance-segments {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--nd-radius-md);
  background: var(--nd-bg-subtle);
  border: 1px solid var(--nd-border-default);
  overflow-x: auto;
  scrollbar-width: none;
}
.instance-segments::-webkit-scrollbar { display: none; }
.view-tab {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--nd-radius-sm);
  font-size: 12.5px;
  font-weight: 500;
  color: var(--nd-text-muted);
  white-space: nowrap;
}
.view-tab:hover { color: var(--nd-text-primary); background: var(--nd-bg-hover); }
.view-tab[aria-selected="true"] {
  background: var(--nd-surface-card);
  color: var(--nd-text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}
.tab-count {
  font: 500 11px/1 var(--nd-font-mono);
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--nd-bg-badge);
  color: var(--nd-text-secondary);
}
.view-tab[aria-selected="true"] .tab-count {
  background: var(--nd-success-bg);
  color: var(--nd-success-fg);
}

.filter-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
#fleet-search { min-width: 220px; }

/* Console Data Tables (.panel-tight + table.data-table) */
.panel-tight {
  padding: 0;
  overflow-x: auto;
  border-radius: var(--nd-radius-lg);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-surface-card);
  container-type: inline-size;
  margin-bottom: 24px;
}
table.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.data-table th {
  height: var(--nd-table-header-height);
  padding: 0 var(--nd-cell-padding-x);
  text-align: left;
  vertical-align: middle;
  font-size: 12px;
  font-weight: 500;
  color: var(--nd-text-muted);
  background: var(--nd-bg-subtle);
  border-bottom: 1px solid var(--nd-border-default);
  white-space: nowrap;
}
.data-table td {
  padding: 11px var(--nd-cell-padding-x);
  border-bottom: 1px solid var(--nd-border-subtle);
  vertical-align: middle;
  color: var(--nd-text-secondary);
}
.data-table tr:last-child td { border-bottom: 0; }
.gpu-main-row { cursor: pointer; }
.gpu-main-row:hover { background: var(--nd-bg-hover); }
.gpu-main-row.is-expanded { background: var(--nd-bg-subtle); }

.expand-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--nd-radius-sm);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-surface-card);
  font: 600 11px/1 var(--nd-font-mono);
  color: var(--nd-text-secondary);
  margin-right: 9px;
  flex: none;
}
.gpu-main-row.is-expanded .expand-caret {
  background: var(--nd-success-bg);
  border-color: var(--nd-success-border);
  color: var(--nd-success-fg);
}
.gpu-cell-primary { display: flex; align-items: center; }
.gpu-title-stack { display: flex; flex-direction: column; gap: 2px; }
.gpu-short-model { font-weight: 550; color: var(--nd-text-primary); white-space: nowrap; }
.gpu-idx-sub { font: 400 11px/1.2 var(--nd-font-mono); color: var(--nd-text-muted); }
.node-cell-host { font: 500 12px/1.25 var(--nd-font-mono); color: var(--nd-text-primary); white-space: nowrap; }
.node-cell-sub { display: flex; align-items: center; gap: 5px; margin-top: 3px; }

/* Status Pills (.chip) */
.chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 21px;
  padding: 0 7px;
  border-radius: var(--nd-radius-sm);
  font: 450 11px/1 var(--nd-font-mono);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-bg-badge);
  color: var(--nd-text-secondary);
  white-space: nowrap;
}
.chip.fabric, .chip.denials {
  border-color: var(--nd-success-border);
  background: var(--nd-success-bg);
  color: var(--nd-success-fg);
}

.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--nd-radius-sm);
  font: 500 11px/1 var(--nd-font-mono);
  white-space: nowrap;
}
.status-pill.healthy {
  background: var(--nd-success-bg);
  border: 1px solid var(--nd-success-border);
  color: var(--nd-success-fg);
}
.status-pill.idle {
  background: var(--nd-bg-badge);
  border: 1px solid var(--nd-border-default);
  color: var(--nd-text-muted);
}
.status-pill.quarantined {
  background: var(--nd-danger-bg);
  border: 1px solid var(--nd-danger-border);
  color: var(--nd-danger-fg);
}
.mini-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

/* Segmented Silicon Bar */
.tbl-vram-wrap { min-width: 230px; max-width: 340px; }
.tbl-seg-bar {
  height: 16px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg-muted);
  border: 1px solid var(--nd-border-strong);
  display: flex;
  overflow: hidden;
}
.tbl-seg-piece {
  height: 100%;
  border-right: 1px solid var(--nd-bg-canvas);
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 10px/1 var(--nd-font-mono);
  color: #ffffff;
  overflow: hidden;
  white-space: nowrap;
}
.tbl-vram-caption {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-top: 4px;
  font: 400 11px/1.1 var(--nd-font-mono);
  color: var(--nd-text-muted);
}

.compute-cell-wrap { min-width: 120px; }
.sm-track {
  height: 5px;
  border-radius: 999px;
  background: var(--nd-bg-selected);
  overflow: hidden;
  margin-bottom: 4px;
}
.sm-fill {
  height: 100%;
  background: var(--nd-accent);
}
.compute-sub {
  font: 400 11px/1.1 var(--nd-font-mono);
  color: var(--nd-text-muted);
  white-space: nowrap;
}

/* Inline Expanded Slice Drill-Down Row */
.gpu-detail-row td {
  background: var(--nd-surface-sunken);
  padding: 0;
  border-bottom: 1px solid var(--nd-border-default);
}
.detail-drawer { padding: 13px 18px 15px 44px; }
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
  font: 450 11.5px/1.2 var(--nd-font-mono);
  color: var(--nd-text-muted);
}
.sub-slices-grid {
  width: 100%;
  border-collapse: collapse;
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  font-size: 12px;
  overflow: hidden;
}
.sub-slices-grid th, .sub-slices-grid td {
  padding: 7px 11px;
  border-bottom: 1px solid var(--nd-border-subtle);
  text-align: left;
}
.sub-slices-grid th {
  background: var(--nd-bg-subtle);
  font: 500 11px/1 var(--nd-font-mono);
  color: var(--nd-text-muted);
}
.sub-slices-grid tr:last-child td { border-bottom: 0; }
.swatch-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-right: 7px;
  vertical-align: middle;
}

/* Tab 3: Node & Silicon Cards */
.nodes-stack { display: flex; flex-direction: column; gap: 14px; margin-bottom: 28px; }
.node-block {
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-lg);
  padding: 16px 18px;
}
.node-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 11px;
  border-bottom: 1px solid var(--nd-border-subtle);
  margin-bottom: 13px;
  flex-wrap: wrap;
}
.node-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.status-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--nd-success-dot); }
.status-dot.offline { background: var(--nd-neutral-dot); }
.node-hostname { font: 550 13px/1.2 var(--nd-font-mono); color: var(--nd-text-primary); }
.gpu-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.gpu-card {
  background: var(--nd-surface-sunken);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-lg);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gpu-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.gpu-name { font-weight: 550; font-size: 13px; color: var(--nd-text-primary); }
.gpu-meta { font: 400 11px/1.4 var(--nd-font-mono); color: var(--nd-text-muted); margin-top: 2px; }
.bar-label-row {
  display: flex;
  justify-content: space-between;
  font: 500 11.5px/1 var(--nd-font-mono);
  color: var(--nd-text-secondary);
}
.seg-bar {
  height: 22px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg-muted);
  border: 1px solid var(--nd-border-strong);
  display: flex;
  overflow: hidden;
}
.seg-item {
  height: 100%;
  border-right: 1px solid var(--nd-bg-canvas);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font: 600 10.5px/1 var(--nd-font-mono);
  color: #ffffff;
  overflow: hidden;
  white-space: nowrap;
}
.seg-item:hover, .seg-item.selected {
  filter: brightness(1.08);
  box-shadow: inset 0 0 0 2px var(--nd-text-primary);
}
.slice-inspector {
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  padding: 8px 10px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.inspector-top {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--nd-font-mono);
  font-weight: 550;
  color: var(--nd-accent);
}
.inspector-meta {
  color: var(--nd-text-muted);
  font-family: var(--nd-font-mono);
  font-size: 11px;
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
  font: 450 11px/1 var(--nd-font-mono);
  color: var(--nd-text-muted);
  flex-wrap: wrap;
}

/* Console Dialogs (.cmdk-backdrop & .cmdk-dialog styling) */
.cmdk-backdrop {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: var(--nd-bg-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.cmdk-dialog {
  width: min(580px, calc(100vw - 24px));
  background: var(--nd-surface-raised);
  border: 1px solid var(--nd-border-strong);
  border-radius: var(--nd-radius-xl);
  box-shadow: var(--nd-shadow-dialog);
  padding: 22px;
  max-height: 90dvh;
  overflow-y: auto;
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.modal-head h3 {
  font-size: 16px;
  font-weight: 600;
  letter-spacing: var(--nd-tracking-display);
  color: var(--nd-text-primary);
}
.code-well {
  background: var(--nd-surface-sunken);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  padding: 11px 13px;
  font: 12px/1.55 var(--nd-font-mono);
  color: var(--nd-text-primary);
  overflow-x: auto;
  white-space: pre;
  margin: 7px 0 13px;
}
input[type="range"] { accent-color: var(--nd-accent); }

@container (width < 700px) {
  .detail-drawer { padding-left: 14px; }
  .tbl-vram-wrap { min-width: 180px; }
}

@media (max-width: 1100px) {
  .exec-strip { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .metric-card:nth-child(4) { border-left: 0; border-top: 1px solid var(--nd-border-subtle); }
  .metric-card:nth-child(5) { border-top: 1px solid var(--nd-border-subtle); }
  .gpu-grid { grid-template-columns: 1fr; }
}

@media (max-width: 767px) {
  #mobile-nav-open, .nd-mobile-close { display: inline-flex; }
  .nd-mobile-close { margin-left: auto; }
  .nd-sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    width: 248px;
    transform: translateX(-100%);
    visibility: hidden;
    transition: transform 160ms ease;
    border-right: 1px solid var(--nd-border-default);
    z-index: 60;
  }
  .nd-app-shell.mobile-nav-open .nd-sidebar { transform: translateX(0); visibility: visible; }
  .nd-collapse-btn, .nd-crumb-org, .nd-crumb-sep, .freshness-txt { display: none; }
  .mobile-brand { display: inline-flex; }
  .console-frame { margin: 0; border: 0; border-radius: 0; min-height: 100dvh; }
  .console-context { padding: 8px 14px; }
  .nd-page { padding: 18px 14px 48px; }
  .exec-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .metric-card + .metric-card { border-left: 0; }
  .metric-card:nth-child(even) { border-left: 1px solid var(--nd-border-subtle); }
  .metric-card:nth-child(n+3) { border-top: 1px solid var(--nd-border-subtle); }
  #fleet-search { min-width: 0; width: 100%; }
  .filter-inputs { width: 100%; }
}
  </style>
</head>
<body>
  <div class="nd-app-shell" id="nd-app-shell">
    <aside class="nd-sidebar" id="nd-sidebar">
      <nav aria-label="Main" class="nd-rail">
        <div class="nd-rail-top">
          <a href="/" class="nd-mark-link" aria-label="Nodus Compute open-vgpu home">
            <span class="nodus-mark" aria-hidden="true"></span>
            <span class="nd-rail-label">Nodus</span>
          </a>
          <button type="button" class="nd-icon-btn nd-mobile-close" id="mobile-nav-close" aria-label="Close navigation">&times;</button>
        </div>

        <div class="nd-rail-scroll">
          <p class="nd-nav-caption nd-rail-label">open-vgpu Fleet</p>
          <ul class="nd-nav-list" aria-label="Fleet views">
            <li>
              <button type="button" class="nd-nav-item" id="nav-gpus" aria-current="page" title="GPUs &amp; Nodes">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><circle cx="7" cy="7" r="1"/><circle cx="7" cy="17" r="1"/></svg>
                <span class="nd-rail-label">GPUs &amp; Nodes</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-workloads" title="Workloads &amp; Slices">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg>
                <span class="nd-rail-label">Workloads &amp; Slices</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-topology" title="Silicon Cards">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/><rect x="10" y="10" width="4" height="4"/></svg>
                <span class="nd-rail-label">Silicon Cards</span>
              </button>
            </li>
          </ul>

          <div class="nd-nav-secondary">
            <p class="nd-nav-caption nd-rail-label">Documentation</p>
            <ul class="nd-nav-list" aria-label="Documentation">
              <li>
                <a class="nd-nav-item" href="/#slicer" title="Interactive Memory Slicer">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z"/></svg>
                  <span class="nd-rail-label">Memory Slicer</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item" href="/guides" title="Migration Guides">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z"/><path d="M8 7h8M8 11h8"/></svg>
                  <span class="nd-rail-label">Migration Guides</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item" href="/telemetry" title="Privacy &amp; Telemetry">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 3 4 7v6c0 5 3.4 7.8 8 9 4.6-1.2 8-4 8-9V7z"/></svg>
                  <span class="nd-rail-label">Privacy &amp; Zero-IP</span>
                </a>
              </li>
            </ul>
          </div>

          <div class="nd-nav-secondary">
            <p class="nd-nav-caption nd-rail-label">Nodus Platform</p>
            <ul class="nd-nav-list" aria-label="Nodus Platform">
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="https://console.nodus-compute.ai" target="_blank" rel="noreferrer" title="Nodus Cloud Console">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M7 18a5 5 0 0 1-1-10 6 6 0 0 1 11-2 5 5 0 0 1 0 12Z"/></svg>
                  <span class="nd-rail-label">Cloud Console</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer" title="GitHub Repository">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m8 9-4 3 4 3m8-6 4 3-4 3M14 4l-4 16"/></svg>
                  <span class="nd-rail-label">GitHub (Apache-2.0)</span>
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div class="nd-rail-footer">
          <div class="nd-rail-status-row">
            <span class="nd-conn-line" id="rail-conn-line" data-live="false">
              <span class="nd-dot" aria-hidden="true"></span>
              <span class="nd-rail-label">open-vgpu v0.4.0</span>
            </span>
            <button type="button" class="nd-icon-btn" id="theme-toggle-btn" title="Toggle theme" aria-label="Toggle theme">
              <svg class="theme-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></svg>
              <svg class="theme-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>
            </button>
          </div>
        </div>
      </nav>
    </aside>

    <div class="console-frame">
      <header class="console-context">
        <div class="nd-context-left">
          <button type="button" class="nd-icon-btn" id="mobile-nav-open" aria-label="Open navigation" aria-controls="nd-sidebar" aria-expanded="false">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
          <button type="button" class="nd-icon-btn nd-collapse-btn" id="collapse-rail-btn" aria-controls="nd-sidebar" aria-expanded="true" title="Toggle sidebar" aria-label="Toggle sidebar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/></svg>
          </button>
          <a class="mobile-brand" href="/" aria-label="Nodus home"><span class="nodus-mark" aria-hidden="true"></span><span>Nodus</span></a>
          <span class="nd-crumb-org">Console</span>
          <span class="nd-crumb-sep" aria-hidden="true">/</span>
          <span class="nd-crumb-cur">open-vgpu</span>
          <span class="mode-badge" id="cluster-mode-badge">DEMO CLUSTER · 3 Nodes · 8 GPUs · 23 Fractional Slices</span>
        </div>

        <div class="nd-context-right">
          <span class="freshness-txt" id="freshness-indicator">Demo preview</span>
          <button type="button" class="btn" id="toggle-poll-btn" hidden>Pause (5s)</button>
          <button type="button" class="btn" id="refresh-now-btn">Refresh</button>
          <button type="button" class="btn btn-primary" id="open-link-modal-btn">Link Cluster (open-vgpu link)</button>
        </div>
      </header>

      <main id="main" class="nd-page">
        <div class="nd-page-header">
          <div>
            <h1 id="fleet-title">Reference GPU Fleet</h1>
            <p class="fleet-sub" id="fleet-subtitle">Click any GPU row to inspect running slices inline, or launch a memory-fenced workload with 1 click.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn" id="disconnect-key-btn" hidden>Exit to Demo Cluster</button>
          </div>
        </div>

        <div class="toast-banner" data-kind="error" id="error-banner" role="alert" hidden>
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
            <div class="metric-val" id="m-density">—</div>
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

        <!-- Accelerator Pool Breakdown -->
        <section class="pool-strip-wrap" aria-label="Accelerator pools by GPU model">
          <span class="pool-strip-label">GPU Pools</span>
          <div class="pool-pills" id="gpu-pool-strip"></div>
        </section>

        <!-- Capacity & Elasticity Advisor -->
        <section class="nd-callout" id="fabric-advisor" hidden>
          <div class="advisor-copy">
            <span class="advisor-title" id="advisor-title">Elastic Capacity Advisor</span>
            <span class="advisor-desc" id="advisor-desc"></span>
          </div>
          <button type="button" class="btn btn-primary" id="advisor-action-btn">Enable Nodus Fabric</button>
        </section>

        <!-- Unified Console View Tabs & Filters -->
        <div class="instance-toolbar">
          <div class="instance-segments" role="tablist" aria-label="Fleet views">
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
            <input type="search" class="input" id="fleet-search" placeholder="Filter GPU, node, pod, or workload…" autocomplete="off" aria-label="Filter GPUs, nodes, or workloads">
            <select class="input" id="node-filter" aria-label="Filter GPU pressure or availability">
              <option value="all">All GPUs</option>
              <option value="online">Online Nodes</option>
              <option value="pressure">High Pressure (&gt;80%)</option>
              <option value="free">Free Capacity (&ge;4 GiB)</option>
            </select>
            <select class="input" id="table-node-filter" aria-label="Filter by host node">
              <option value="all">All Nodes</option>
            </select>
          </div>
        </div>

        <!-- Tab Panel 1: Operational GPU Table with Inline Slice Drill-Down -->
        <section role="tabpanel" id="panel-gpus" aria-labelledby="tab-gpus">
          <div class="panel-tight" tabindex="0" role="region" aria-label="Physical GPUs and inline fractional slices">
            <table class="data-table">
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
          <div class="panel-tight" tabindex="0" role="region" aria-label="Active fractional slices and workloads">
            <table class="data-table">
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
    </div>
  </div>

  <!-- Connect / Link Cluster Modal -->
  <div class="cmdk-backdrop" id="connect-modal" hidden>
    <div class="cmdk-dialog" role="dialog" aria-modal="true" aria-labelledby="connect-modal-title">
      <div class="modal-head">
        <h3 id="connect-modal-title">Link Your GPUs to the Fleet Console</h3>
        <button type="button" class="nd-icon-btn" id="close-connect-modal" aria-label="Close modal">&times;</button>
      </div>
      <p style="margin:0 0 12px;color:var(--nd-text-muted);font-size:12.5px">
        Run one command on any Linux GPU host or Kubernetes node. Your read-only <code class="mono">ovgpu_vk_...</code> view key is moved to <code class="mono">sessionStorage</code> and never touches HTTP referrers.
      </p>
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:12px;color:var(--nd-text-secondary)">1. Host CLI or Daemon Link</strong>
        <button type="button" class="btn btn-xs" id="copy-link-cmd-btn">Copy</button>
      </div>
      <pre class="code-well" id="link-cli-snippet">pip install -U open-vgpu && open-vgpu link --name prod-cluster</pre>

      <strong style="font-size:12px;color:var(--nd-text-secondary)">2. Or Paste an Existing View Key (<code class="mono">ovgpu_vk_...</code>)</strong>
      <form id="connect-key-form" style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">
        <input type="password" class="input" id="fleet-key-input" style="flex:1" placeholder="ovgpu_vk_..." autocomplete="off" required>
        <button type="submit" class="btn btn-primary">Connect Fleet</button>
      </form>
      <p style="margin:12px 0 0;font-size:11.5px;color:var(--nd-text-muted)">
        Need elastic SM switching and memory ballooning above 100% physical VRAM? Run <code class="mono">open-vgpu share on --token nodus_et_YOUR_TOKEN</code>.
      </p>
    </div>
  </div>

  <!-- + New Slice on GPU Launcher Modal -->
  <div class="cmdk-backdrop" id="launcher-modal" hidden>
    <div class="cmdk-dialog" role="dialog" aria-modal="true" aria-labelledby="launcher-title">
      <div class="modal-head">
        <h3 id="launcher-title">Launch Fractional Slice on GPU</h3>
        <button type="button" class="nd-icon-btn" id="close-launcher-modal" aria-label="Close launcher">&times;</button>
      </div>
      <p style="margin:0 0 12px;color:var(--nd-text-muted);font-size:12.5px" id="launcher-gpu-context"></p>
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap">
        <label for="launcher-mem-slider" style="font-size:12.5px;font-weight:550">VRAM Fence:</label>
        <input type="range" id="launcher-mem-slider" min="1024" max="24576" step="1024" value="8192" style="flex:1">
        <span id="launcher-mem-label" class="mono" style="font-weight:600;color:var(--nd-accent)">8192 MiB (8.0 GiB)</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:12px;color:var(--nd-text-secondary)">CLI Command</strong>
        <button type="button" class="btn btn-xs" id="copy-launcher-cli">Copy CLI</button>
      </div>
      <pre class="code-well" id="launcher-cli-code"></pre>

      <div style="display:flex;justify-content:space-between;align-items:center">
        <strong style="font-size:12px;color:var(--nd-text-secondary)">Kubernetes Pod Manifest</strong>
        <button type="button" class="btn btn-xs" id="copy-launcher-k8s">Copy YAML</button>
      </div>
      <pre class="code-well" id="launcher-k8s-code"></pre>
    </div>
  </div>

<script${nonceAttr}>
(function () {
  var PALETTE = ['#2c7a1b', '#2b669a', '#b56a12', '#654a7d', '#147a70', '#b33939', '#456178', '#7a582e'];
  var THEME_STORAGE_KEY = 'nd_console_theme';

  function byId(id) { return document.getElementById(id); }

  function readSavedTheme() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        var saved = localStorage.getItem(THEME_STORAGE_KEY);
        if (saved === 'dark' || saved === 'light') return saved;
      }
    } catch (e) {}
    try {
      if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        if (window.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
      }
    } catch (e) {}
    return 'light';
  }

  var currentTheme = readSavedTheme();

  function applyTheme(theme) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    if (document && document.documentElement && typeof document.documentElement.setAttribute === 'function') {
      document.documentElement.setAttribute('data-theme', currentTheme);
    }
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(THEME_STORAGE_KEY, currentTheme);
      }
    } catch (e) {}
  }

  applyTheme(currentTheme);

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
      var navEl = byId('nav-' + v);
      var panelEl = byId('panel-' + v);
      var isSel = v === viewName;
      tabEl.setAttribute('aria-selected', isSel ? 'true' : 'false');
      if (navEl) navEl.setAttribute('aria-current', isSel ? 'page' : 'false');
      panelEl.hidden = !isSel;
      if (isSel && typeof tabEl.scrollIntoView === 'function') {
        tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    var shell = byId('nd-app-shell');
    if (shell && shell.classList) shell.classList.remove('mobile-nav-open');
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
    var cntSpan = el('span', 'mono', cntTxt);
    cntSpan.style.fontWeight = slices.length > 0 ? '600' : '400';
    cntSpan.style.color = slices.length > 0 ? 'var(--nd-text-primary)' : 'var(--nd-text-muted)';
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
      var detailTr = el('tr', 'gpu-detail-row detail-expand-row');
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
          var nm = el('strong', 'mono', sl.name || sl.slice_id || sl.id || 'slice');
          cName.appendChild(nm);

          var cOwn = el('td', 'mono', sl.owner || sl.pod || 'local');
          cOwn.style.color = 'var(--nd-text-muted)';

          var cMem = el('td', 'mono', formatGibFromMb(slCap) + ' cap · ' + formatGibFromMb(slUsed) + ' live');
          var cSm = el('td', 'mono', Number(sl.compute_pct ?? 0) + '%');

          var cPol = el('td', '');
          cPol.appendChild(el('span', 'chip', sl.policy || 'hard_cap'));

          var cSt = el('td', '');
          var st = el('span', 'mono', sl.state || sl.status || 'running');
          st.style.fontWeight = '600';
          st.style.color = 'var(--nd-success-fg)';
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

    var badge = byId('cluster-mode-badge');
    var railConn = byId('rail-conn-line');
    if (isDemo) {
      badge.className = 'mode-badge';
      badge.textContent = 'DEMO CLUSTER · ' + sum.nodes_total + ' Nodes · ' + sum.physical_gpus + ' GPUs · ' + sum.active_slices + ' Fractional Slices';
      byId('toggle-poll-btn').hidden = true;
      byId('disconnect-key-btn').hidden = true;
      if (railConn) railConn.setAttribute('data-live', 'false');
    } else {
      badge.className = 'mode-badge live';
      badge.textContent = 'LIVE FLEET · ' + sum.nodes_online + '/' + sum.nodes_total + ' Nodes Online · ' + sum.physical_gpus + ' GPUs';
      byId('toggle-poll-btn').hidden = false;
      byId('disconnect-key-btn').hidden = false;
      if (railConn) railConn.setAttribute('data-live', 'true');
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

      matchingGpus.forEach(function (gpu) {
        matchedGpuCount += 1;
        renderGpuOperationalRow(gpusTbody, node, gpu);
      });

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

    byId('tab-count-gpus').textContent = String(matchedGpuCount);
    byId('tab-count-slices').textContent = String(allSliceRows.length);
    byId('tab-count-nodes').textContent = String(matchedNodeCount);

    if (!gpusTbody.firstChild) {
      var trNoGpu = el('tr', '');
      var tdNoGpu = el('td', '', 'No GPUs match the current filter.');
      tdNoGpu.colSpan = 7;
      tdNoGpu.style.color = 'var(--nd-text-muted)';
      trNoGpu.appendChild(tdNoGpu);
      gpusTbody.appendChild(trNoGpu);
    }

    if (!nodesContainer.firstChild) {
      var emptyCard = el('div', 'node-block', 'No GPU nodes matched your current filter.');
      emptyCard.style.color = 'var(--nd-text-muted)';
      emptyCard.style.textAlign = 'center';
      nodesContainer.appendChild(emptyCard);
    }

    var tbody = byId('slices-tbody');
    clearChildren(tbody);
    if (allSliceRows.length === 0) {
      var trEmpty = el('tr', '');
      var tdEmpty = el('td', '', 'No active fractional slices match the current filter.');
      tdEmpty.colSpan = 7;
      tdEmpty.style.color = 'var(--nd-text-muted)';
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
        var strongName = el('strong', 'mono', sl.name || sl.slice_id || sl.id || 'slice');
        tdName.appendChild(strongName);

        var tdOwner = el('td', 'mono', sl.owner || sl.pod || 'local');
        tdOwner.style.color = 'var(--nd-text-secondary)';

        var tdNode = el('td', 'mono', (item.node.hostname || item.node.node_id) + ' · GPU ' + item.gpu.index + ' (' + shortGpuLabel(item.gpu.name) + ')');
        var tdMem = el('td', 'mono', formatGibFromMb(res) + ' cap · ' + formatGibFromMb(used) + ' live');
        var tdComp = el('td', 'mono', Number(sl.compute_pct ?? 0) + '%');

        var tdPol = el('td', '');
        tdPol.appendChild(el('span', 'chip', sl.policy || 'hard_cap'));

        var tdState = el('td', '');
        var stSpan = el('span', 'mono', sl.state || sl.status || 'running');
        stSpan.style.color = 'var(--nd-success-fg)';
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

  // Console Shell Interactions (Theme, Rail Collapse, Mobile Nav)
  byId('theme-toggle-btn').addEventListener('click', function () {
    applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
  });

  byId('collapse-rail-btn').addEventListener('click', function () {
    var shell = byId('nd-app-shell');
    if (shell && shell.classList) {
      var collapsed = shell.classList.toggle('rail-collapsed');
      this.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    }
  });

  byId('mobile-nav-open').addEventListener('click', function () {
    var shell = byId('nd-app-shell');
    if (shell && shell.classList) shell.classList.add('mobile-nav-open');
  });

  byId('mobile-nav-close').addEventListener('click', function () {
    var shell = byId('nd-app-shell');
    if (shell && shell.classList) shell.classList.remove('mobile-nav-open');
  });

  // View Switcher Tabs & Sidebar Rail Items
  byId('tab-gpus').addEventListener('click', function () { setViewTab('gpus'); });
  byId('tab-workloads').addEventListener('click', function () { setViewTab('workloads'); });
  byId('tab-topology').addEventListener('click', function () { setViewTab('topology'); });
  byId('nav-gpus').addEventListener('click', function () { setViewTab('gpus'); });
  byId('nav-workloads').addEventListener('click', function () { setViewTab('workloads'); });
  byId('nav-topology').addEventListener('click', function () { setViewTab('topology'); });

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
  <link rel="icon" href="/marks/nodus.svg">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#fbfafa">
  <meta name="description" content="open-vgpu Anonymous Telemetry & Zero-PII Privacy Specification — No IP storage, CI isolation, and 1-variable opt-out.">
  <title>Telemetry &amp; Zero-PII Privacy · open-vgpu | Nodus Compute</title>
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
html { scroll-behavior: smooth; background: var(--white); color: var(--ink); }
body {
  margin: 0;
  font: 16px/1.55 var(--face);
  background: var(--white);
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
  display: flex;
  min-height: 100svh;
  flex-direction: column;
}
main { flex: 1; padding-bottom: 64px; }
p, h1, h2, h3 { margin: 0; }
h1, h2, h3 {
  font-family: var(--face);
  font-weight: 500;
  letter-spacing: -0.055em;
  color: var(--ink);
  text-wrap: balance;
}
em { font-style: normal; color: var(--purple); }
p, li { text-wrap: pretty; }
:focus-visible { outline: 3px solid #8462c0; outline-offset: 4px; }
a { color: inherit; text-decoration: none; }
button { font: inherit; color: inherit; cursor: pointer; }
code, pre { font-family: var(--mono); }
p code, li code {
  font-size: 0.88em;
  background: #f2eef6;
  border: 1px solid var(--line);
  padding: 1px 5px;
  color: var(--ink);
}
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
.news-link:hover .news-headline { text-decoration: underline; text-underline-offset: 0.2em; }

/* Nodus sticky masthead */
header.mast-header {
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
.mast nav a:hover, .foot nav a:hover { text-decoration: underline; text-underline-offset: 4px; }
.mast nav a[aria-current="page"] { color: var(--purple); font-weight: 580; }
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
  transition: background 0.15s;
}
.action:hover { background: #4834bd; }
.action.compact { font-size: 14px; min-height: 39px; padding: 8px 17px; }
.menu { display: none; }

.breadcrumb {
  display: flex;
  align-items: center;
  gap: 12px;
  font: 500 13px/1.45 var(--mono);
  color: #695c73;
  padding: 28px 0 8px;
}
.breadcrumb a:hover { text-decoration: underline; color: var(--purple); }

.hero {
  padding: 18px 0 34px;
  border-bottom: 1px solid var(--line);
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  background: #eee8f4;
  border: 1px solid #d4c8df;
  font: 500 11px/1.3 var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #513963;
  margin-bottom: 14px;
}
.hero h1 {
  font-size: clamp(36px, 4.4vw, 58px);
  line-height: 1.02;
  margin-bottom: 14px;
}
.hero p {
  color: var(--quiet);
  max-width: 66ch;
  font-size: 17px;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border: 1px solid var(--line);
  background: #fff;
  margin: 28px 0;
}
.stat-box {
  padding: 20px 22px;
  border-right: 1px solid var(--line);
}
.stat-box:last-child { border-right: 0; }
.stat-num {
  font: 500 32px/1.1 var(--face);
  letter-spacing: -0.05em;
  color: var(--purple);
  font-variant-numeric: tabular-nums;
}
.stat-lbl {
  font-size: 13.5px;
  color: var(--quiet);
  margin-top: 6px;
}

.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
  margin-bottom: 18px;
}
.card {
  background: #fff;
  border: 1px solid var(--line);
  padding: 24px 26px;
}
.card h2 {
  font-size: 26px;
  line-height: 1.1;
  margin-bottom: 10px;
}
.card ul {
  margin: 10px 0 0;
  padding-left: 18px;
  color: var(--quiet);
  font-size: 15px;
}
.card li { margin-bottom: 8px; }
.card li strong { color: var(--ink); font-weight: 580; }

details.schema-drawer {
  margin-top: 14px;
  border: 1px solid var(--line);
  background: #fcfbfd;
}
details.schema-drawer summary {
  padding: 11px 14px;
  font: 500 12.5px/1.2 var(--mono);
  color: var(--ink);
  cursor: pointer;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
details.schema-drawer summary::-webkit-details-marker { display: none; }
details.schema-drawer summary::after {
  content: "+";
  color: var(--purple);
  font-size: 15px;
}
details.schema-drawer[open] summary::after { content: "−"; }
pre.schema {
  background: #f5f1f9;
  border: 1px solid #d4c8df;
  padding: 14px;
  font: 12.5px/1.55 var(--mono);
  overflow-x: auto;
  margin: 12px 0 0;
  color: var(--ink);
}
details.schema-drawer pre.schema {
  margin: 0;
  border: 0;
  border-top: 1px solid var(--line);
}

footer.site-footer {
  background: #25202e;
  color: #fff;
}
.foot { padding-block: clamp(40px, 5vw, 72px); }
.interior-foot {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 30px;
}
.interior-foot .brand-sub { color: #d6bfe7; }
.interior-foot nav {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 24px;
  font-size: 15px;
}

@media (max-width: 860px) {
  .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stat-box:nth-child(2) { border-right: 0; }
  .stat-box:nth-child(n+3) { border-top: 1px solid var(--line); }
  .two-col { grid-template-columns: 1fr; }
  .mast { gap: 13px; }
  .mast nav { font-size: 13px; }
  .frame { width: calc(100% - 56px); }
}
@media (max-width: 700px) {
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
  .interior-foot { flex-direction: column; gap: 22px; }
}
  </style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<aside class="news-strip" aria-label="Announcement">
  <a class="news-link" href="https://colab.research.google.com/github/nodus-compute/open-vgpu/blob/main/examples/colab/open_vgpu_quickstart_and_stress.ipynb" target="_blank" rel="noreferrer">
    <span class="news-flag">open-vgpu v0.4.0</span>
    <span class="news-headline">Zero-header C11 CUDA memory slicing by Nodus Compute — run the 60s Colab demo</span>
  </a>
</aside>
<header class="mast-header">
  <div class="frame mast">
    <a href="/" class="brand" aria-label="Nodus Compute open-vgpu home">
      <i class="nodus" aria-hidden="true"></i>Nodus Compute<span class="brand-sub">/ open-vgpu</span>
    </a>
    <nav id="navigation" aria-label="Main">
      <a href="/#slicer">Slicer</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
      <a aria-current="page" href="/telemetry">Privacy</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Platform</a>
    </nav>
    <div class="tools">
      <a class="action compact" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">Star on GitHub</a>
      <button class="menu" id="mobile-menu-btn" aria-expanded="false" aria-controls="navigation" aria-label="Open navigation" type="button"><i></i></button>
    </div>
  </div>
</header>

<main id="main" class="frame">
  <nav class="breadcrumb" aria-label="Breadcrumb">
    <a href="/">open-vgpu</a>
    <span aria-hidden="true">/</span>
    <span>Privacy &amp; Telemetry</span>
  </nav>

  <section class="hero">
    <div class="eyebrow">Privacy Specification</div>
    <h1>Transparent, <em>Zero-IP</em> Telemetry</h1>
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
      <p style="color:var(--quiet);font-size:15px">A non-blocking background ping with anonymous GPU count, model name, and CLI version.</p>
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
    <p style="color:var(--quiet);font-size:15px">Disable telemetry permanently on any host, container, or Helm chart:</p>
    <pre class="schema">export OPEN_VGPU_NO_TELEMETRY=1
# or standard DO_NOT_TRACK:
export DO_NOT_TRACK=1</pre>
  </section>
</main>

<footer class="site-footer">
  <div class="frame foot interior-foot">
    <div>
      <a class="brand" href="/"><i class="nodus" aria-hidden="true"></i>Nodus Compute<span class="brand-sub">/ open-vgpu</span></a>
      <p style="margin-top:12px;color:#c5bccd;font-size:14px">Apache-2.0 open-source GPU memory virtualization core by Nodus Compute.</p>
    </div>
    <nav aria-label="Footer">
      <a href="/">Home &amp; Slicer</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
      <a href="/telemetry">Privacy</a>
      <a href="/api/v1/telemetry/public">Public JSON API</a>
      <a href="https://nodus-compute.ai" target="_blank" rel="noreferrer">Nodus Platform</a>
      <a href="/llms.txt">llms.txt</a>
      <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub</a>
    </nav>
  </div>
</footer>

<script${nonceAttr}>
(function () {
  function byId(id) { return document.getElementById(id); }
  var menuBtn = byId('mobile-menu-btn');
  var nav = byId('navigation');
  if (menuBtn && nav) {
    menuBtn.addEventListener('click', function () {
      var open = nav.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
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
