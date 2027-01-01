// GET /fleet & GET /telemetry — Canonical Nodus Compute Light-First Fleet Console & Zero-PII Telemetry Specification
// Built on the nodus-compute.ai (nodus-compute-hub) architectural design system:
//   - Light-only palette (--white #fbfafa, --wash #fcfbfd, --ink #211c29, --purple #654a7d, --lav #b9a0cf, --tint #e8dbf0, --pick #eae4f6, --line #dfdae2, --quiet #625b69)
//   - Instrument display/UI typography + JetBrains Mono Variable tabular metrics + razor-sharp 0px rectilinear geometry
//   - Strictly safe DOM createElement + textContent rendering (zero innerHTML, zero external CDNs)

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
  <link rel="icon" href="/marks/nodus.svg">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="theme-color" content="#fbfafa">
  <meta name="description" content="Nodus open-vgpu Fleet Console — Manage multi-node NVIDIA GPU fleets, inspect per-GPU fractional slices, cordon hosts, and monitor live VRAM packing.">
  <title>Fleet Console · open-vgpu | Nodus Compute</title>
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/instrument-sans.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/inter.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/jetbrains-mono.woff2">
  <link rel="preload" as="image" type="image/svg+xml" href="/marks/nodus.svg">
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
  --mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  --nd-font-display: Instrument, Arial, sans-serif;
  --nd-font-sans: Instrument, "Inter Variable", Arial, sans-serif;
  --nd-font-mono: var(--mono);

  --nd-size-caption: 12px;
  --nd-size-body: 13.5px;
  --nd-size-heading: 15.5px;
  --nd-size-kpi: 23px;
  --nd-tracking-display: -0.025em;
  --nd-tracking-ui: -0.008em;

  --nd-sidebar-width: 244px;
  --nd-sidebar-collapsed-width: 60px;
  --nd-nav-item-height: 36px;
  --nd-control-height: 34px;
  --nd-control-height-sm: 30px;
  --nd-table-header-height: 38px;
  --nd-cell-padding-x: 18px;

  --nd-bg-shell: #fbfafa;
  --nd-bg-canvas: #ffffff;
  --nd-bg-subtle: #f5f2f8;
  --nd-bg-muted: #efedf3;
  --nd-bg-hover: #f4eff8;
  --nd-bg-selected: #eae4f6;
  --nd-bg-nav-active: #eae4f6;
  --nd-bg-badge: #f2eef6;
  --nd-bg-overlay: rgba(33, 28, 41, 0.38);

  --nd-surface-card: #ffffff;
  --nd-surface-raised: #ffffff;
  --nd-surface-sunken: #fcfbfd;

  --nd-border-default: #dfdae2;
  --nd-border-subtle: #ebe6ef;
  --nd-border-shell: #dfdae2;
  --nd-border-strong: #c7bcd2;
  --nd-border-control: #c7bcd2;

  --nd-text-primary: #211c29;
  --nd-text-body: #2c2536;
  --nd-text-secondary: #534a5d;
  --nd-text-muted: #625b69;
  --nd-text-faint: #8f8699;

  --nd-action-primary: #211c29;
  --nd-action-primary-hover: #654a7d;
  --nd-action-primary-fg: #ffffff;
  --nd-action-primary-border: #211c29;

  --nd-action-secondary: #ffffff;
  --nd-action-secondary-hover: #eae4f6;
  --nd-action-secondary-border: #d4cbd9;
  --nd-action-secondary-fg: #211c29;

  --nd-accent: #654a7d;
  --nd-control-accent: #654a7d;
  --nd-focus-color: #8462c0;
  --nd-shadow-dialog: 0 24px 64px rgba(33, 28, 41, 0.16);

  --nd-radius-sm: 0px;
  --nd-radius-md: 0px;
  --nd-radius-lg: 0px;
  --nd-radius-xl: 0px;

  --nd-success-fg: #1f6f43;
  --nd-success-dot: #1f6f43;
  --nd-success-bg: #edf7f1;
  --nd-success-border: #c9e6d4;

  --nd-warning-fg: #945800;
  --nd-warning-dot: #b45309;
  --nd-warning-bg: #fdf5e6;
  --nd-warning-border: #f1dcb5;

  --nd-danger-fg: #a3263a;
  --nd-danger-dot: #a3263a;
  --nd-danger-bg: #fdecea;
  --nd-danger-border: #f3c4ca;

  --nd-neutral-dot: #8f8699;

  --vram-0: #654a7d;
  --vram-1: #211c29;
  --vram-2: #8976ab;
  --vram-3: #4c375e;
  --vram-4: #b9a0cf;
  --vram-5: #5e5468;
  --vram-track: #efedf3;
}

*, *::before, *::after { box-sizing: border-box; border-color: var(--nd-border-default); }
[hidden] { display: none !important; }
::selection { background: var(--tint); color: var(--ink); }

body {
  margin: 0;
  min-height: 100dvh;
  font-family: var(--nd-font-sans);
  font-size: var(--nd-size-body);
  line-height: 20px;
  letter-spacing: var(--nd-tracking-ui);
  font-variant-numeric: tabular-nums;
  color: var(--nd-text-primary);
  background: var(--nd-bg-shell);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

p, h1, h2, h3, h4, dl, dt, dd, pre, ul, ol { margin: 0; padding: 0; }
h1, h2, h3, h4 {
  font-family: var(--nd-font-display);
  font-weight: 580;
  letter-spacing: var(--nd-tracking-display);
  color: var(--nd-text-primary);
}
h1 { font-size: 18px; line-height: 1.2; }
h2 { font-size: var(--nd-size-heading); line-height: 1.3; }
h3, h4 { font-family: var(--nd-font-sans); font-size: var(--nd-size-body); font-weight: 580; }
em { font-style: normal; color: var(--purple); }
b, strong, th { font-weight: 580; }
ul, ol { list-style: none; }
a { color: inherit; text-decoration: none; }
button, input, select, textarea { font: inherit; font-variant-numeric: tabular-nums; color: inherit; border-radius: 0; }
button { cursor: pointer; background: transparent; border: 0; }
code, pre, kbd { font-family: var(--nd-font-mono); font-size: var(--nd-size-caption); letter-spacing: 0; }
:focus-visible { outline: 2px solid var(--nd-focus-color); outline-offset: 2px; }
input[type="range"], input[type="checkbox"] { accent-color: var(--nd-control-accent); }

.mono {
  font-family: var(--nd-font-mono);
  letter-spacing: 0;
  font-size: var(--nd-size-caption);
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

/* Light-First Nodus Console App Shell */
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
  background: var(--nd-bg-canvas);
  border-right: 1px solid var(--nd-border-shell);
  transition: width 120ms ease-out;
  z-index: 25;
}

@media (min-width: 768px) {
  .nd-app-shell.rail-collapsed .nd-sidebar { width: var(--nd-sidebar-collapsed-width); }
  .rail-collapsed .nd-sidebar .nd-rail-label,
  .rail-collapsed .nd-sidebar .nd-nav-count,
  .rail-collapsed .nd-sidebar .nd-rail-search-wrap { display: none; }
  .rail-collapsed .nd-rail-top, .rail-collapsed .nd-nav-item { justify-content: center; padding-inline: 0; }
  .controls-stack .instance-toolbar { display: none; }
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.nd-rail {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 18px 12px 16px;
}

.nd-rail-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 8px;
}

.nd-mark-link {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  height: 32px;
  color: var(--ink);
  font-family: var(--nd-font-display);
  font-weight: 620;
  font-size: 16.5px;
  letter-spacing: -0.04em;
  white-space: nowrap;
}
.nd-brand-slash { color: var(--purple); font-weight: 450; }

.nodus-mark {
  width: 26px;
  height: 16px;
  display: inline-block;
  flex: none;
  background: var(--ink);
  -webkit-mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
  mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
}

.mobile-brand {
  display: none;
  align-items: center;
  gap: 7px;
  color: var(--ink);
  font-family: var(--nd-font-display);
  font-weight: 620;
  font-size: 16px;
  letter-spacing: -0.04em;
}

.nd-rail-search-wrap {
  padding: 16px 4px 0;
}

.nd-rail-search {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--nd-border-default);
  border-radius: 0;
  background: var(--wash);
  color: var(--nd-text-muted);
  font-size: var(--nd-size-body);
  transition: border-color 100ms ease-out, background 100ms ease-out, color 100ms ease-out;
}
.nd-rail-search:hover {
  color: var(--ink);
  background: var(--nd-bg-hover);
  border-color: var(--nd-border-strong);
}
.nd-rail-search-left { display: inline-flex; align-items: center; gap: 7px; }
.nd-rail-search svg { width: 14px; height: 14px; flex-shrink: 0; }

.nd-kbd {
  font-family: var(--nd-font-mono);
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 0;
  background: var(--nd-bg-canvas);
  border: 1px solid var(--nd-border-default);
  color: var(--nd-text-muted);
}

.nd-rail-scroll {
  margin-top: 18px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 4px 12px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.nd-nav-list { display: flex; flex-direction: column; gap: 2px; }
.nd-nav-secondary {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--nd-border-default);
}

.nd-nav-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  height: var(--nd-nav-item-height);
  padding: 0 10px;
  border-radius: 0;
  font-size: var(--nd-size-body);
  font-weight: 460;
  color: var(--nd-text-secondary);
  text-align: left;
  transition: background 100ms ease-out, color 100ms ease-out;
}
.nd-nav-item svg { width: 16px; height: 16px; flex-shrink: 0; color: var(--nd-text-muted); }
.nd-nav-item:hover { background: var(--nd-bg-hover); color: var(--ink); }
.nd-nav-item:hover svg { color: var(--purple); }
.nd-nav-item[aria-current="page"] {
  background: var(--pick);
  color: var(--ink);
  font-weight: 560;
  box-shadow: inset 3px 0 var(--ink);
}
.nd-nav-item[aria-current="page"] svg { color: var(--purple); }
.nd-nav-item-sm { height: 32px; color: var(--nd-text-muted); font-size: 12.5px; }
.nd-nav-count {
  margin-left: auto;
  font-family: var(--nd-font-mono);
  font-size: 11px;
  font-weight: 500;
  color: var(--nd-text-muted);
}
.nd-nav-item[aria-current="page"] .nd-nav-count { color: var(--purple); font-weight: 600; }

.nd-rail-footer {
  border-top: 1px solid var(--nd-border-shell);
  padding: 12px 8px 0;
  display: flex;
  align-items: center;
}

.nd-conn-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--nd-text-secondary);
  font-size: var(--nd-size-caption);
  min-width: 0;
}

.nd-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--nd-neutral-dot);
}
.nd-conn-line[data-live="true"] .nd-dot { background: var(--nd-success-dot); }
.nd-rail-domain {
  font-family: var(--nd-font-mono);
  font-size: 11px;
  color: var(--nd-text-muted);
}

.nd-icon-btn {
  display: inline-flex;
  width: 30px;
  height: 30px;
  align-items: center;
  justify-content: center;
  border-radius: 0;
  color: var(--nd-text-muted);
}
.nd-icon-btn svg { width: 16px; height: 16px; }
.nd-icon-btn:hover { background: var(--nd-bg-hover); color: var(--ink); }

#mobile-nav-open, .nd-mobile-close { display: none; }

/* Main Console Workspace */
.console-workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--nd-bg-shell);
}

.console-header {
  min-height: 54px;
  padding: 8px 28px;
  background: var(--nd-bg-canvas);
  border-bottom: 1px solid var(--nd-border-default);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: nowrap;
}

.nd-context-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
  flex-wrap: nowrap;
}

.nd-context-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: nowrap;
}

#fleet-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.header-sep {
  width: 1px;
  height: 16px;
  background: var(--nd-border-default);
  display: inline-block;
  flex-shrink: 0;
}

.nd-project-select {
  height: 32px;
  max-width: 224px;
  padding: 0 10px;
  border-radius: 0;
  border: 1px solid var(--nd-border-control);
  background: var(--wash);
  color: var(--ink);
  font-family: var(--nd-font-mono);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.nd-project-select:hover { border-color: var(--purple); background: var(--nd-bg-hover); }

.freshness-txt {
  font-size: var(--nd-size-caption);
  color: var(--nd-text-muted);
  white-space: nowrap;
}

/* Sharp Nodus Sample Onboarding Callout Strip */
.sample-bar {
  background: #f8f5fb;
  border: 1px solid #d4cbd9;
  border-radius: 0;
  box-shadow: inset 3px 0 var(--purple);
  padding: 8px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.sample-bar-tag {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding: 0 9px;
  background: var(--tint);
  border: 1px solid #d4cbd9;
  color: var(--ink);
  font-family: var(--nd-font-mono);
  font-size: 11.5px;
  font-weight: 580;
  white-space: nowrap;
}
.inline-onboard-form {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.inline-onboard-form input {
  width: 168px;
}

/* Main Content Area */
.nd-page {
  width: 100%;
  max-width: 1248px;
  padding: 22px 28px 56px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

/* Sharp Rectilinear Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--nd-control-height);
  padding: 0 14px;
  border-radius: 0;
  border: 1px solid var(--nd-action-secondary-border);
  background: var(--nd-action-secondary);
  color: var(--nd-action-secondary-fg);
  font-size: var(--nd-size-body);
  font-weight: 550;
  white-space: nowrap;
  transition: background 100ms ease-out, border-color 100ms ease-out, color 100ms ease-out;
}
.btn:hover:not(:disabled) {
  background: var(--nd-action-secondary-hover);
  border-color: var(--nd-border-strong);
}
.btn:disabled { opacity: 0.45; cursor: default; }
.btn-sm { height: var(--nd-control-height-sm); padding: 0 12px; font-size: 12.5px; border-radius: 0; }
.btn-xs { height: 26px; padding: 0 9px; font-size: var(--nd-size-caption); border-radius: 0; }

.btn-primary {
  background: var(--nd-action-primary);
  border-color: var(--nd-action-primary-border);
  color: var(--nd-action-primary-fg);
}
.btn-primary:hover:not(:disabled) {
  background: var(--nd-action-primary-hover);
  border-color: var(--nd-action-primary-hover);
  color: var(--nd-action-primary-fg);
}

.btn-purple {
  background: var(--purple);
  border-color: var(--purple);
  color: #ffffff;
}
.btn-purple:hover:not(:disabled) {
  background: #4c375e;
  border-color: #4c375e;
  color: #ffffff;
}

.text-danger { color: var(--nd-danger-fg); }
.text-danger:hover:not(:disabled) {
  color: var(--nd-danger-fg);
  border-color: var(--nd-danger-border);
  background: var(--nd-danger-bg);
}

/* Sharp Rectilinear Inputs & Selects */
.input, select, select.input {
  max-width: 100%;
  min-width: 0;
  height: var(--nd-control-height);
  padding: 0 10px;
  border: 1px solid var(--nd-border-control);
  border-radius: 0;
  background: var(--nd-bg-canvas);
  color: var(--nd-text-primary);
  font-size: var(--nd-size-body);
}
.input-sm, select.input-sm {
  height: var(--nd-control-height-sm);
  border-color: var(--nd-border-default);
  font-size: 12.5px;
}
.input:hover, select:hover, select.input:hover { border-color: var(--nd-border-strong); }
.input:focus, select:focus { outline: none; border-color: var(--purple); box-shadow: 0 0 0 2px rgba(101, 74, 125, 0.16); }

/* Sharp Rectilinear Semantic Status Badges */
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border-radius: 0;
  font-size: 11.5px;
  font-weight: 540;
  border: 1px solid var(--nd-border-default);
  background: var(--nd-bg-badge);
  color: var(--nd-text-secondary);
  white-space: nowrap;
}
.chip-ok {
  background: var(--nd-success-bg);
  color: var(--nd-success-fg);
  border-color: var(--nd-success-border);
}
.chip-ok::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--nd-success-dot);
}
.chip-warn {
  background: var(--nd-warning-bg);
  color: var(--nd-warning-fg);
  border-color: var(--nd-warning-border);
}
.chip-warn::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--nd-warning-dot);
}
.chip-crit, .chip-err {
  background: var(--nd-danger-bg);
  color: var(--nd-danger-fg);
  border-color: var(--nd-danger-border);
}
.chip-crit::before, .chip-err::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--nd-danger-dot);
}

/* Transient Toast & Error Alerts */
.toast-banner {
  padding: 10px 16px;
  border-radius: 0;
  border: 1px solid var(--nd-success-border);
  box-shadow: inset 3px 0 var(--nd-success-fg);
  background: var(--nd-success-bg);
  color: var(--nd-success-fg);
  font-size: var(--nd-size-body);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.toast-banner[data-kind="warn"] {
  border-color: var(--nd-warning-border);
  box-shadow: inset 3px 0 var(--nd-warning-fg);
  background: var(--nd-warning-bg);
  color: var(--nd-warning-fg);
}
.toast-banner[data-kind="error"] {
  border-color: var(--nd-danger-border);
  box-shadow: inset 3px 0 var(--nd-danger-fg);
  background: var(--nd-danger-bg);
  color: var(--nd-danger-fg);
}

/* 4 Crisp KPI Cards with 13-Bar Vertical Tick Meters */
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  align-items: stretch;
}
.kpi-card {
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: 0;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
}
.kpi-top {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.kpi-label {
  font-size: var(--nd-size-caption);
  font-weight: 540;
  color: var(--nd-text-muted);
}
.kpi-val-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.kpi-value {
  font-family: var(--nd-font-display);
  font-size: var(--nd-size-kpi);
  line-height: 1.15;
  font-weight: 600;
  letter-spacing: -0.03em;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.kpi-pill {
  font-family: var(--nd-font-mono);
  font-size: 11px;
  font-weight: 550;
  color: var(--purple);
  background: var(--nd-bg-badge);
  border: 1px solid #d4cbd9;
  border-radius: 0;
  padding: 1px 7px;
}
.kpi-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--nd-success-dot);
  align-self: center;
  flex-shrink: 0;
}
.kpi-sub {
  font-size: 12px;
  color: var(--nd-text-muted);
}
.kpi-ticks {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 15px;
}
.kpi-tick {
  width: 6px;
  height: 14px;
  border-radius: 0;
  background: var(--vram-track);
  flex-shrink: 0;
}

/* View Tabs, Pool Pills & Search Toolbar */
.controls-stack {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.instance-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--nd-border-default);
  flex-wrap: wrap;
}
.instance-segments {
  display: flex;
  align-items: center;
  gap: 2px;
  overflow-x: auto;
}
.view-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 38px;
  padding: 0 13px;
  font-size: var(--nd-size-body);
  font-weight: 530;
  color: var(--nd-text-muted);
  white-space: nowrap;
}
.view-tab:hover { color: var(--ink); background: var(--nd-bg-hover); }
.view-tab[aria-selected="true"] { color: var(--ink); font-weight: 580; }
.view-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-block-end: 2px solid var(--purple);
}
.tab-count {
  font-family: var(--nd-font-mono);
  font-size: 11px;
  color: var(--nd-text-muted);
}
.view-tab[aria-selected="true"] .tab-count { color: var(--purple); }

.filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.pool-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.pool-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border-radius: 0;
  border: 1px solid #d4cbd9;
  background: var(--nd-bg-canvas);
  color: var(--nd-text-secondary);
  font-size: 12px;
  transition: background 100ms ease-out, border-color 100ms ease-out, color 100ms ease-out;
}
.pool-pill:hover { background: var(--nd-bg-hover); border-color: var(--nd-border-strong); color: var(--ink); }
.pool-pill[data-active="true"] {
  background: var(--ink);
  border-color: var(--ink);
  color: #ffffff;
}
.pool-count {
  font-family: var(--nd-font-mono);
  font-size: 11px;
  color: var(--nd-text-muted);
}
.pool-pill[data-active="true"] .pool-count { color: #d6bfe7; }
.filter-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
#fleet-search { width: 196px; }

/* Panels & Expandable Data Table */
.panel {
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: 0;
  padding: 18px 20px;
  min-width: 0;
}
.panel-tight {
  padding: 0;
  overflow-x: auto;
  max-inline-size: 100%;
  container-type: inline-size;
  border-radius: 0;
  border: 1px solid var(--nd-border-default);
  background: var(--nd-surface-card);
}
.panel-tight:focus { outline: none; }

table.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--nd-size-body);
}
.data-table th {
  height: 36px;
  padding: 0 16px;
  text-align: left;
  vertical-align: middle;
  font-size: 11.5px;
  font-weight: 560;
  color: var(--nd-text-muted);
  background: var(--nd-bg-muted);
  border-bottom: 1px solid var(--nd-border-default);
  white-space: nowrap;
}
.data-table td {
  padding: 11px 16px;
  border-bottom: 1px solid var(--nd-border-subtle);
  vertical-align: middle;
  color: var(--nd-text-secondary);
  white-space: nowrap;
}
.data-table td.detail-cell {
  white-space: normal;
  max-width: 420px;
}
.data-table td strong { color: var(--ink); font-weight: 560; }
.data-table tr:last-child td { border-bottom: 0; }
.gpu-parent-row { background: var(--nd-bg-canvas); cursor: pointer; transition: background 100ms ease-out; }
.gpu-parent-row:hover { background: var(--nd-bg-hover); }
.gpu-parent-row:focus-visible { outline: none; box-shadow: inset 3px 0 var(--purple); background: var(--nd-bg-hover); }
.gpu-parent-row[aria-expanded="true"] { background: var(--wash); }
.gpu-parent-row[aria-expanded="true"] .row-chevron { color: var(--purple); }

.gpu-row-primary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  white-space: nowrap;
}
.row-chevron {
  width: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--nd-text-muted);
  font-size: 11.5px;
  flex-shrink: 0;
}
.mono-title {
  font-family: var(--nd-font-mono);
  font-size: 12.5px;
  font-weight: 550;
  color: var(--ink);
}
.cell-muted {
  font-family: var(--nd-font-mono);
  font-size: 12px;
  color: var(--nd-text-muted);
}
.row-count-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  background: var(--nd-bg-subtle);
  border: 1px solid var(--nd-border-default);
  font-family: var(--nd-font-mono);
  font-size: 10.5px;
  font-weight: 560;
  color: var(--purple);
}

/* Nested Child Slice Rows with Left Plum Hierarchy Guide */
tr.slice-child-row {
  background: #faf8fc;
  box-shadow: inset 3px 0 #cbbdd7;
}
tr.slice-child-row td {
  padding-top: 8px;
  padding-bottom: 8px;
  font-size: 12px;
}
.slice-child-indent {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding-left: 22px;
  white-space: nowrap;
}
.slice-color-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.slice-owner-muted {
  display: inline-block;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
  color: var(--nd-text-muted);
  font-family: var(--nd-font-mono);
  font-size: 11.5px;
}
.row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.num-col { text-align: right !important; }
.num-cell { text-align: right; white-space: nowrap; color: var(--nd-text-body); }
.action-col { text-align: right !important; white-space: nowrap; width: 1%; }
.empty-cell { text-align: center; padding: 28px 20px !important; color: var(--nd-text-muted); }

/* Inline Horizontal Segmented Nodus VRAM Bar (SkyPilot/Nodus density meter) */
.vram-inline {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 210px;
}
.vram-inline .vram-track {
  width: 128px;
  flex-shrink: 0;
}
.vram-ratio {
  font-family: var(--nd-font-mono);
  font-size: 12px;
  font-weight: 540;
  color: var(--ink);
  white-space: nowrap;
}
.vram-track, .silicon-bar {
  display: flex;
  height: 8px;
  width: 100%;
  border-radius: 0;
  background: var(--vram-track);
  border: 1px solid #d4cbd9;
  overflow: hidden;
  gap: 1px;
}
.vram-seg, .silicon-seg {
  height: 100%;
  min-width: 3px;
  border-radius: 0;
}

/* Host Nodes & Silicon Cards */
.nodes-stack { display: flex; flex-direction: column; gap: 16px; }
.node-card {
  border: 1px solid var(--nd-border-default);
  border-radius: 0;
  background: var(--nd-surface-card);
  overflow: hidden;
}
.node-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 13px 18px;
  border-bottom: 1px solid var(--nd-border-default);
  background: var(--nd-bg-muted);
  flex-wrap: wrap;
}
.node-head-meta { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.node-head-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.gpu-cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  gap: 14px;
  padding: 16px 18px;
}
.gpu-tile {
  border: 1px solid var(--nd-border-default);
  border-radius: 0;
  padding: 14px;
  background: var(--wash);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gpu-tile-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.legend-pills { display: flex; flex-wrap: wrap; gap: 5px; }
.legend-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 7px;
  border-radius: 0;
  background: var(--nd-bg-canvas);
  border: 1px solid var(--nd-border-default);
  font-family: var(--nd-font-mono);
  font-size: 11.5px;
  color: var(--nd-text-secondary);
}

/* Enrollment, Keys & Settings View */
.enroll-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(280px, 1fr);
  gap: 18px;
  align-items: start;
}
.snippet-tabs {
  display: flex;
  gap: 6px;
  margin: 12px 0 10px;
  flex-wrap: wrap;
}
.code-well {
  background: var(--nd-bg-subtle);
  border: 1px solid #d4cbd9;
  border-radius: 0;
  padding: 12px 14px;
  font: 12px/1.55 var(--nd-font-mono);
  color: var(--ink);
  overflow-x: auto;
  white-space: pre;
}
.key-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.key-row input { flex: 1; }
.field-stack {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: var(--nd-size-caption);
  font-weight: 540;
  color: var(--nd-text-secondary);
}

/* Progressive Disclosures */
.nd-disclosure {
  border: 1px solid var(--nd-border-default);
  border-radius: 0;
  background: var(--wash);
}
.nd-disclosure > summary {
  list-style: none;
  cursor: pointer;
  padding: 10px 14px;
  font-size: var(--nd-size-caption);
  font-weight: 560;
  color: var(--ink);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.nd-disclosure > summary::-webkit-details-marker { display: none; }
.nd-disclosure > summary::after { content: "+"; color: var(--purple); font-size: 14px; }
.nd-disclosure[open] > summary { border-bottom: 1px solid var(--nd-border-default); }
.nd-disclosure[open] > summary::after { content: "−"; }
.disclosure-body { padding: 12px 14px; }

/* Native Modal Dialogs */
dialog.nd-dialog {
  padding: 0;
  border: 1px solid #c7bcd2;
  border-radius: 0;
  background: var(--nd-surface-raised);
  color: var(--ink);
  box-shadow: var(--nd-shadow-dialog);
  width: min(560px, calc(100vw - 24px));
  max-height: calc(100dvh - 32px);
  margin: auto;
}
dialog.nd-dialog:modal { overscroll-behavior: contain; }
dialog.nd-dialog::backdrop {
  background: var(--nd-bg-overlay);
  overflow: hidden;
  overscroll-behavior: contain;
}
.dialog-inner {
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.modal-head h2 { font-size: var(--nd-size-heading); }
.form-two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.dialog-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--nd-border-default);
}

/* Cmd+K Command Palette */
dialog.cmdk-modal {
  width: min(520px, calc(100vw - 24px));
  margin: 12vh auto auto;
}
.cmdk-search-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 14px;
  border-bottom: 1px solid var(--nd-border-default);
  background: var(--wash);
  color: var(--nd-text-muted);
}
.cmdk-input {
  width: 100%;
  height: 44px;
  border: 0;
  background: transparent;
  font-size: var(--nd-size-body);
  color: var(--ink);
}
.cmdk-input:focus { outline: none; }
.cmdk-list { max-height: 320px; overflow-y: auto; padding: 6px; }
.cmdk-item {
  width: 100%;
  padding: 8px 10px;
  text-align: left;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-radius: 0;
  font-size: var(--nd-size-body);
  color: var(--nd-text-secondary);
}
.cmdk-item:hover {
  background: var(--pick);
  color: var(--ink);
  box-shadow: inset 3px 0 var(--purple);
}
.cmdk-item-hint { font-family: var(--nd-font-mono); font-size: 11px; color: var(--nd-text-muted); }

/* Canonical Nodus Sharp Range Sliders (Modern Web Guidance) */
input[type="range"].nd-range {
  --range-pct: 25%;
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  min-height: 26px;
  margin: 0;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
}
input[type="range"].nd-range:focus-visible {
  outline: 2px solid var(--nd-focus-color);
  outline-offset: 3px;
}
input[type="range"].nd-range::-webkit-slider-runnable-track {
  height: 6px;
  border: 1px solid #c7bcd2;
  border-radius: 0;
  background: linear-gradient(90deg, var(--purple) 0%, var(--purple) var(--range-pct), var(--vram-track) var(--range-pct), var(--vram-track) 100%);
}
input[type="range"].nd-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border-radius: 0;
  background: var(--ink);
  border: 1px solid #ffffff;
  box-shadow: 0 0 0 1px var(--ink);
  transition: background 100ms ease-out;
}
input[type="range"].nd-range:hover::-webkit-slider-thumb {
  background: var(--purple);
  box-shadow: 0 0 0 1px var(--purple);
}
input[type="range"].nd-range::-moz-range-track {
  height: 6px;
  border: 1px solid #c7bcd2;
  border-radius: 0;
  background: var(--vram-track);
}
input[type="range"].nd-range::-moz-range-progress {
  height: 6px;
  background: var(--purple);
}
input[type="range"].nd-range::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border-radius: 0;
  background: var(--ink);
  border: 1px solid #ffffff;
  box-shadow: 0 0 0 1px var(--ink);
}

/* Syntax-Colored & Linted Code Containers */
.nd-code-box {
  border: 1px solid #d4cbd9;
  background: #f8fafc;
  border-radius: 0;
}
.nd-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  background: #f1f5f9;
  border-bottom: 1px solid #e2e8f0;
  font-family: var(--nd-font-mono);
  font-size: 11px;
  color: var(--nd-text-muted);
}
.nd-code-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.nd-lint-chip {
  color: var(--nd-success-fg);
  font-weight: 560;
}
.nd-lint-chip[data-valid="false"] {
  color: var(--nd-danger-fg);
}
.nd-code-box .code-well {
  border: 0;
  background: #f8fafc;
  margin: 0;
}
.tok-kw { color: #7c3aed; font-weight: 560; }
.tok-fn { color: #2563eb; }
.tok-type { color: #0f766e; }
.tok-str { color: #15803d; }
.tok-num { color: #c2410c; }
.tok-key { color: #0369a1; font-weight: 540; }
.tok-flag { color: #4f46e5; }
.tok-env { color: #b45309; }
.tok-cmt { color: #64748b; }

/* Simulated Node Notice Bar */
.sim-notice-bar {
  background: var(--nd-warning-bg);
  border: 1px solid var(--nd-warning-border);
  box-shadow: inset 3px 0 var(--nd-warning-dot);
  padding: 8px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--nd-warning-fg);
}

/* Auto-Slicing Policy Studio & Real-Time GPU Bars */
.preset-strip {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.policy-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1.25fr);
  gap: 16px;
  align-items: start;
}
.live-preview-box {
  border: 1px solid #d4cbd9;
  background: var(--wash);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.live-bar-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.live-bar-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
}
.live-gpu-bar {
  display: flex;
  height: 12px;
  width: 100%;
  background: var(--vram-track);
  border: 1px solid #c7bcd2;
  overflow: hidden;
  gap: 1px;
}
.live-gpu-seg {
  height: 100%;
  min-width: 2px;
  transition: width 40ms linear;
}
.live-gpu-seg-proposed {
  background: repeating-linear-gradient(
    -45deg,
    #654a7d,
    #654a7d 5px,
    #8976ab 5px,
    #8976ab 10px
  );
  box-shadow: inset 0 0 0 1px #211c29;
}
.live-gpu-seg-headroom {
  background: #d4cbd9;
}
.live-gpu-seg-over {
  background: var(--nd-danger-dot);
}
.launcher-hint {
  font-size: 11.5px;
  color: var(--nd-text-muted);
  padding: 6px 10px;
  border: 1px solid var(--nd-border-default);
  background: var(--nd-bg-subtle);
}
.launcher-hint[data-kind="warn"] {
  background: var(--nd-warning-bg);
  border-color: var(--nd-warning-border);
  color: var(--nd-warning-fg);
}
.launcher-hint[data-kind="error"] {
  background: var(--nd-danger-bg);
  border-color: var(--nd-danger-border);
  color: var(--nd-danger-fg);
}

@container (width < 660px) {
  .data-table, .data-table thead, .data-table tbody, .data-table tr, .data-table th, .data-table td {
    display: block;
  }
  .data-table thead { display: none; }
  .data-table tbody tr {
    padding: 10px 14px;
    border-bottom: 1px solid var(--nd-border-default);
  }
  .data-table tbody tr td {
    padding: 4px 0;
    border-bottom: 0;
    text-align: left !important;
    white-space: normal;
  }
  .data-table tbody tr td[data-label]::before {
    content: attr(data-label) ": ";
    font-weight: 560;
    color: var(--nd-text-muted);
  }
  .vram-inline { min-width: 0; }
  .slice-child-indent { padding-left: 8px; }
}

@media (max-width: 1040px) {
  .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .enroll-grid, .policy-grid { grid-template-columns: 1fr; }
  .console-header { flex-wrap: wrap; }
}

@media (max-width: 767px) {
  #mobile-nav-open, .nd-mobile-close { display: inline-flex; }
  .nd-mobile-close { margin-left: auto; }
  .nd-sidebar {
    position: fixed;
    inset: 0 auto 0 0;
    width: 244px;
    transform: translateX(-100%);
    visibility: hidden;
    transition: transform 160ms ease-out;
    z-index: 60;
  }
  .nd-app-shell.mobile-nav-open .nd-sidebar { transform: translateX(0); visibility: visible; }
  .nd-collapse-btn, .header-sep, .freshness-txt, #cluster-mode-badge { display: none; }
  .mobile-brand { display: inline-flex; }
  .console-header { padding: 10px 16px; flex-wrap: wrap; }
  .nd-context-left, .nd-context-right { flex-wrap: wrap; }
  .nd-project-select { max-width: 170px; }
  .nd-page { padding: 18px 16px 48px; }
  .kpi-grid { grid-template-columns: 1fr; }
  .form-two-col { grid-template-columns: 1fr; }
  #fleet-search { width: 100%; }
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
            <span class="nd-rail-label">Nodus <span class="nd-brand-slash">/</span> open-vgpu</span>
          </a>
          <button type="button" class="nd-icon-btn nd-mobile-close" id="mobile-nav-close" aria-label="Close navigation">×</button>
        </div>

        <div class="nd-rail-search-wrap">
          <button type="button" class="nd-rail-search" id="open-cmdk-btn" aria-label="Search fleet or run action">
            <span class="nd-rail-search-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
              <span>Search</span>
            </span>
            <kbd class="nd-kbd">⌘K</kbd>
          </button>
        </div>

        <div class="nd-rail-scroll">
          <ul class="nd-nav-list" aria-label="Fleet views">
            <li>
              <button type="button" class="nd-nav-item" id="nav-gpus" aria-current="page" title="GPUs">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="3" y="4" width="18" height="6"/><rect x="3" y="14" width="18" height="6"/><circle cx="7" cy="7" r="1"/><circle cx="7" cy="17" r="1"/></svg>
                <span class="nd-rail-label">GPUs</span>
                <span class="nd-nav-count" id="nav-count-gpus">8</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-workloads" title="Workloads">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="3" y="5" width="18" height="14"/><path d="m7 9 3 3-3 3m6 0h4"/></svg>
                <span class="nd-rail-label">Workloads</span>
                <span class="nd-nav-count" id="nav-count-slices">23</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-policy" title="Auto-Slicing">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M4 7h10M18 7h2M4 12h4m4 0h8M4 17h12m4 0h0"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="17" r="2"/></svg>
                <span class="nd-rail-label">Auto-Slicing</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-topology" title="Nodes">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="6" y="6" width="12" height="12"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/><rect x="10" y="10" width="4" height="4"/></svg>
                <span class="nd-rail-label">Nodes</span>
                <span class="nd-nav-count" id="nav-count-nodes">3</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-enroll" title="Enroll">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M15 7a4 4 0 1 0-4 4l-6 6v3h3l2-2v-2h2l2.1-2.1A4 4 0 0 0 15 7Z"/></svg>
                <span class="nd-rail-label">Enroll</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-events" title="Events">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="9"/></svg>
                <span class="nd-rail-label">Events</span>
                <span class="nd-nav-count" id="nav-count-events">0</span>
              </button>
            </li>
          </ul>

          <div class="nd-nav-secondary">
            <ul class="nd-nav-list" aria-label="Resources">
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="/#slicer" title="Slicer">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5V20H15.5v-6h-7v6H3z"/></svg>
                  <span class="nd-rail-label">Slicer</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="/guides" title="Guides">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M4 3h16v18H4z"/><path d="M8 7h8M8 11h8"/></svg>
                  <span class="nd-rail-label">Guides</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="/telemetry" title="Privacy">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 3 4 7v6c0 5 3.4 7.8 8 9 4.6-1.2 8-4 8-9V7z"/></svg>
                  <span class="nd-rail-label">Privacy</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer" title="GitHub">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m8 9-4 3 4 3m8-6 4 3-4 3M14 4l-4 16"/></svg>
                  <span class="nd-rail-label">GitHub</span>
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div class="nd-rail-footer">
          <span class="nd-conn-line" id="rail-conn-line" data-live="false">
            <span class="nd-dot" aria-hidden="true"></span>
            <span class="nd-rail-label" id="rail-conn-label">Preview</span>
          </span>
        </div>
      </nav>
    </aside>

    <div class="console-workspace">
      <header class="console-header">
        <div class="nd-context-left">
          <button type="button" class="nd-icon-btn" id="mobile-nav-open" aria-label="Open navigation" aria-controls="nd-sidebar" aria-expanded="false">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
          </button>
          <button type="button" class="nd-icon-btn nd-collapse-btn" id="collapse-rail-btn" aria-controls="nd-sidebar" aria-expanded="true" title="Toggle sidebar" aria-label="Toggle sidebar">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="3" width="18" height="18"/><path d="M9 3v18"/></svg>
          </button>
          <a class="mobile-brand" href="/" aria-label="Nodus home"><span class="nodus-mark" aria-hidden="true"></span><span>Nodus</span></a>
          <h1 id="fleet-title" class="visually-hidden">Sample GPU Fleet</h1>
          <select id="fleet-workspace-select" class="nd-project-select" aria-label="Switch fleet workspace">
            <option value="__sample__">Sample Fleet</option>
          </select>
          <span class="chip" id="cluster-mode-badge">Preview</span>
        </div>

        <div class="nd-context-right">
          <span class="freshness-txt" id="freshness-indicator" hidden>Preview</span>
          <button type="button" class="btn btn-sm" id="toggle-poll-btn" hidden>Pause</button>
          <button type="button" class="btn btn-sm" id="refresh-now-btn" hidden>Refresh</button>
          <button type="button" class="btn btn-sm" id="copy-share-link-btn" hidden>Share</button>
          <button type="button" class="btn btn-sm" id="open-link-modal-btn">Connect</button>
          <button type="button" class="btn btn-sm btn-primary" id="open-new-slice-btn" aria-label="+ New Slice on GPU">+ New Slice</button>
        </div>
      </header>

      <main id="main" class="nd-page">
        <!-- Sample Preview Callout Strip -->
        <div class="sample-bar" id="sample-onboarding-bar" aria-label="Create your live GPU fleet">
          <span class="sample-bar-tag" id="sample-bar-badge">Sample Fleet</span>
          <form class="inline-onboard-form" id="quick-create-fleet-form">
            <input type="text" class="input input-sm" id="quick-fleet-name" placeholder="prod-gpu-fleet" maxlength="80" aria-label="New fleet name">
            <button type="submit" class="btn btn-sm btn-purple" id="quick-create-fleet-btn">Create Live Fleet</button>
          </form>
        </div>

        <!-- Status / Toast Feedback Banner -->
        <div class="toast-banner" id="toast-feedback" role="status" aria-live="polite" hidden>
          <span id="toast-feedback-text"></span>
          <button type="button" class="btn btn-xs" id="dismiss-toast-btn">Dismiss</button>
        </div>

        <!-- Error / Rejected Credential Banner -->
        <div class="toast-banner" data-kind="error" id="error-banner" role="alert" hidden>
          <span id="error-banner-text"></span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn btn-xs" id="retry-key-btn">Connect</button>
            <button type="button" class="btn btn-xs" id="fallback-demo-btn">Sample Fleet</button>
          </div>
        </div>

        <!-- Simulated Host Transparency Strip (shown only when simulated test nodes exist in Live mode) -->
        <div class="sim-notice-bar" id="simulated-fleet-bar" hidden>
          <span id="simulated-fleet-text">Simulated test host active · No physical GPU daemon connected</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="btn btn-xs" id="remove-simulated-btn">Remove Simulated</button>
            <button type="button" class="btn btn-xs btn-primary" id="connect-real-gpu-btn">Connect Real GPU</button>
          </div>
        </div>

        <!-- Zero-Node Live Fleet Quickstart Card -->
        <section class="panel" id="empty-fleet-quickstart" hidden>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px">
            <h2>Connect a GPU host</h2>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn btn-xs" id="empty-sample-preview-btn">Sample Preview</button>
              <button type="button" class="btn btn-xs" id="seed-test-node-btn">Simulate Node</button>
              <button type="button" class="btn btn-xs" id="empty-view-all-enroll-btn">All Methods</button>
            </div>
          </div>
          <div class="nd-code-box">
            <div class="nd-code-head">
              <span class="nd-code-meta"><span>Shell</span><span class="nd-lint-chip" id="empty-install-lint">✓ Verified</span></span>
              <button type="button" class="btn btn-xs btn-primary" id="copy-empty-install-btn">Copy</button>
            </div>
            <pre class="code-well" id="empty-install-snippet">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh &amp;&amp; open-vgpu link --daemon --token ovgpu_wt_YOUR_FLEET_TOKEN</pre>
          </div>
        </section>

        <!-- 4 KPI Cards with 13-Bar Vertical Tick Utilization Meters -->
        <section class="kpi-grid" aria-label="Fleet capacity summary">
          <article class="kpi-card">
            <div class="kpi-top">
              <span class="kpi-label">VRAM</span>
              <strong class="kpi-value" id="m-vram">—</strong>
            </div>
            <div class="kpi-ticks" id="ticks-vram" aria-hidden="true"></div>
          </article>

          <article class="kpi-card">
            <div class="kpi-top">
              <span class="kpi-label">GPUs</span>
              <strong class="kpi-value" id="m-gpus">—</strong>
            </div>
            <div class="kpi-ticks" id="ticks-gpus" aria-hidden="true"></div>
          </article>

          <article class="kpi-card">
            <div class="kpi-top">
              <span class="kpi-label">Slices</span>
              <div class="kpi-val-row">
                <strong class="kpi-value" id="m-slices">—</strong>
                <span class="kpi-pill" id="m-density">—</span>
              </div>
            </div>
            <div class="kpi-ticks" id="ticks-slices" aria-hidden="true"></div>
          </article>

          <article class="kpi-card">
            <div class="kpi-top">
              <span class="kpi-label">Nodes</span>
              <div class="kpi-val-row">
                <span class="kpi-live-dot" id="m-nodes-dot" aria-hidden="true"></span>
                <strong class="kpi-value" id="m-nodes">—</strong>
              </div>
            </div>
            <div class="kpi-ticks" id="ticks-nodes" aria-hidden="true"></div>
          </article>
        </section>

        <!-- Mobile View Tabs & Accelerator Pool Filter Bar -->
        <div class="controls-stack">
          <div class="instance-toolbar">
            <div class="instance-segments" role="tablist" aria-label="Fleet views">
              <button type="button" role="tab" class="view-tab" id="tab-gpus" aria-selected="true">
                GPUs <span class="tab-count" id="tab-count-gpus">8</span>
              </button>
              <button type="button" role="tab" class="view-tab" id="tab-workloads" aria-selected="false">
                Workloads <span class="tab-count" id="tab-count-slices">23</span>
              </button>
              <button type="button" role="tab" class="view-tab" id="tab-policy" aria-selected="false">
                Auto-Slicing
              </button>
              <button type="button" role="tab" class="view-tab" id="tab-topology" aria-selected="false">
                Nodes <span class="tab-count" id="tab-count-nodes">3</span>
              </button>
              <button type="button" role="tab" class="view-tab" id="tab-enroll" aria-selected="false">
                Enroll
              </button>
              <button type="button" role="tab" class="view-tab" id="tab-events" aria-selected="false">
                Events <span class="tab-count" id="tab-count-events">0</span>
              </button>
            </div>
          </div>

          <div class="filter-row" id="table-filters-bar">
            <div class="pool-pills" aria-label="Accelerator pools by GPU model">
              <div class="pool-pills" id="gpu-pool-strip"></div>
              <button type="button" class="btn btn-xs" id="reset-pool-filter-btn" hidden>All</button>
            </div>

            <div class="filter-inputs">
              <input type="search" class="input input-sm" id="fleet-search" placeholder="Filter…" autocomplete="off" aria-label="Filter GPUs, nodes, or slices">
              <select class="input input-sm" id="node-filter" aria-label="Filter GPU availability">
                <option value="all">All GPUs</option>
                <option value="online">Online</option>
                <option value="free">Free ≥4 GiB</option>
                <option value="pressure">≥80% VRAM</option>
              </select>
              <select class="input input-sm" id="table-node-filter" aria-label="Filter by host node">
                <option value="all">All Hosts</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Tab Panel 1: Expandable GPU-to-Slice Inventory Table -->
        <section role="tabpanel" id="panel-gpus" aria-labelledby="tab-gpus">
          <div class="panel-tight" role="region" aria-label="Physical GPUs and expandable fractional slices">
            <table class="data-table">
              <thead>
                <tr>
                  <th scope="col">GPU</th>
                  <th scope="col">Model</th>
                  <th scope="col">VRAM</th>
                  <th scope="col" class="num-col">SM</th>
                  <th scope="col">Status</th>
                  <th scope="col" class="action-col"></th>
                </tr>
              </thead>
              <tbody id="gpus-tbody"></tbody>
            </table>
          </div>
        </section>

        <!-- Tab Panel 2: Active & Scheduled Workloads / Slices -->
        <section role="tabpanel" id="panel-workloads" aria-labelledby="tab-workloads" hidden>
          <div class="panel-tight" role="region" aria-label="Active and scheduled fractional slices">
            <table class="data-table">
              <thead>
                <tr>
                  <th scope="col">Workload</th>
                  <th scope="col">Namespace</th>
                  <th scope="col">GPU</th>
                  <th scope="col">VRAM</th>
                  <th scope="col" class="num-col">SM</th>
                  <th scope="col">Status</th>
                  <th scope="col" class="action-col"></th>
                </tr>
              </thead>
              <tbody id="slices-tbody"></tbody>
            </table>
          </div>
        </section>

        <!-- Tab Panel 2b: Automated Slicing Policy & Profiles Studio -->
        <section role="tabpanel" id="panel-policy" aria-labelledby="tab-policy" hidden>
          <div class="preset-strip" role="group" aria-label="Workload slicing presets">
            <button type="button" class="btn btn-xs" id="preset-llm">LLM Serving · 24G / 40%</button>
            <button type="button" class="btn btn-xs" id="preset-embed">Embeddings · 12G / 20%</button>
            <button type="button" class="btn btn-xs" id="preset-ray">SkyPilot / Ray · 16G / 25%</button>
            <button type="button" class="btn btn-xs" id="preset-dev">Dev Sandbox · 8G / 15%</button>
            <button type="button" class="btn btn-xs" id="preset-fabric">Fabric Burst · 32G / 50%</button>
          </div>

          <div class="policy-grid">
            <div class="panel" style="display:flex;flex-direction:column;gap:14px">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                <h2>Auto-Slicing Policy</h2>
                <span class="kpi-pill" id="policy-pack-badge">4.0× / GPU</span>
              </div>

              <div class="live-preview-box" id="policy-preview-card">
                <div class="live-bar-row">
                  <div class="live-bar-meta">
                    <strong class="mono" id="policy-gpu-title">80 GiB Reference GPU</strong>
                    <span class="mono" id="policy-vram-caption">6 × 12 GiB · 8 GiB free</span>
                  </div>
                  <div class="live-gpu-bar" id="policy-vram-bar" aria-label="Live auto-slicing VRAM density preview"></div>
                </div>
                <div class="live-bar-row">
                  <div class="live-bar-meta">
                    <span class="cell-muted">SM Compute Budget</span>
                    <span class="mono" id="policy-sm-caption">2 × 50% = 100% SM</span>
                  </div>
                  <div class="live-gpu-bar" id="policy-sm-bar" aria-label="Live auto-slicing SM budget preview"></div>
                </div>
              </div>

              <form id="policy-form" style="display:flex;flex-direction:column;gap:11px">
                <label class="field-stack">
                  <span>Placement policy</span>
                  <select class="input input-sm" id="policy-default-select">
                    <option value="binpack">Binpack (maximize density)</option>
                    <option value="spread">Spread (balance latency)</option>
                    <option value="hard_cap">Hard cap (strict VRAM fence)</option>
                    <option value="green-context">Green Context (Nodus Fabric)</option>
                    <option value="vmm-balloon">VMM Balloon (135% overcommit)</option>
                  </select>
                </label>

                <div class="field-stack">
                  <div style="display:flex;justify-content:space-between;align-items:baseline">
                    <label for="policy-mem-slider">Default slice VRAM</label>
                    <strong class="mono" id="policy-mem-val" style="color:var(--ink)">12 GiB</strong>
                  </div>
                  <input type="range" class="nd-range" id="policy-mem-slider" min="2048" max="81920" step="1024" value="12288">
                </div>

                <div class="field-stack">
                  <div style="display:flex;justify-content:space-between;align-items:baseline">
                    <label for="policy-sm-slider">Default SM limit</label>
                    <strong class="mono" id="policy-sm-val" style="color:var(--ink)">50%</strong>
                  </div>
                  <input type="range" class="nd-range" id="policy-sm-slider" min="10" max="100" step="5" value="50">
                </div>

                <div class="form-two-col">
                  <div class="field-stack">
                    <div style="display:flex;justify-content:space-between;align-items:baseline">
                      <label for="policy-headroom-slider">CUDA headroom</label>
                      <strong class="mono" id="policy-headroom-val" style="color:var(--ink)">0 GiB</strong>
                    </div>
                    <input type="range" class="nd-range" id="policy-headroom-slider" min="0" max="16384" step="1024" value="0">
                  </div>

                  <div class="field-stack">
                    <div style="display:flex;justify-content:space-between;align-items:baseline">
                      <label for="policy-max-slices-slider">Max slices / GPU</label>
                      <strong class="mono" id="policy-max-slices-val" style="color:var(--ink)">8</strong>
                    </div>
                    <input type="range" class="nd-range" id="policy-max-slices-slider" min="1" max="16" step="1" value="8">
                  </div>
                </div>

                <label style="display:inline-flex;align-items:center;gap:7px;font-size:12px;color:var(--nd-text-secondary);cursor:pointer">
                  <input type="checkbox" id="policy-enforce-sm-checkbox" checked>
                  <span>Enforce strict 100% SM cap per physical GPU</span>
                </label>

                <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:4px">
                  <span class="cell-muted">Synced to linked daemons &amp; K8s webhooks every 5s</span>
                  <button type="submit" class="btn btn-sm btn-primary" id="save-policy-btn">Apply Policy</button>
                </div>
              </form>
            </div>

            <div class="panel" style="display:flex;flex-direction:column;gap:12px">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
                <h2>Automated Orchestrators</h2>
                <div style="display:flex;gap:6px;flex-wrap:wrap" role="group" aria-label="Orchestrator target">
                  <button type="button" class="btn btn-xs btn-primary" id="policy-tab-k8s">Kubernetes</button>
                  <button type="button" class="btn btn-xs" id="policy-tab-skypilot">SkyPilot</button>
                  <button type="button" class="btn btn-xs" id="policy-tab-docker">Docker / vLLM</button>
                  <button type="button" class="btn btn-xs" id="policy-tab-cli">CLI (Auto)</button>
                </div>
              </div>

              <div class="nd-code-box">
                <div class="nd-code-head">
                  <span class="nd-code-meta"><span id="policy-code-lang">YAML</span><span class="nd-lint-chip" id="policy-code-lint">✓ Verified</span></span>
                  <button type="button" class="btn btn-xs" id="copy-policy-code-btn">Copy</button>
                </div>
                <pre class="code-well" id="policy-code-well"></pre>
              </div>
            </div>
          </div>
        </section>

        <!-- Tab Panel 3: Host Node Lifecycle & Silicon Cards -->
        <section role="tabpanel" id="panel-topology" aria-labelledby="tab-topology" hidden>
          <div class="nodes-stack" id="nodes-container"></div>
        </section>

        <!-- Tab Panel 4: Host Enrollment, Access Keys & Fleet Settings -->
        <section role="tabpanel" id="panel-enroll" aria-labelledby="tab-enroll" hidden>
          <div class="enroll-grid">
            <div class="panel">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
                <h2>Enroll Host</h2>
                <button type="button" class="btn btn-xs" id="enroll-seed-test-btn">Simulate Node</button>
              </div>

              <div class="snippet-tabs" style="justify-content:space-between;align-items:center" role="group" aria-label="Enrollment environment">
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                  <button type="button" class="btn btn-xs btn-primary" id="enroll-tab-linux">Linux</button>
                  <button type="button" class="btn btn-xs" id="enroll-tab-cli">Python</button>
                  <button type="button" class="btn btn-xs" id="enroll-tab-docker">Docker</button>
                  <button type="button" class="btn btn-xs" id="enroll-tab-k8s">Helm</button>
                </div>
              </div>

              <div class="nd-code-box">
                <div class="nd-code-head">
                  <span class="nd-code-meta"><span id="enroll-code-lang">Shell</span><span class="nd-lint-chip" id="enroll-code-lint">✓ Verified</span></span>
                  <button type="button" class="btn btn-xs" id="copy-enroll-snippet-btn">Copy</button>
                </div>
                <pre class="code-well" id="enroll-code-well">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh &amp;&amp; open-vgpu link --daemon --token ovgpu_wt_YOUR_FLEET_TOKEN</pre>
              </div>

              <label style="display:inline-flex;align-items:center;gap:7px;margin-top:10px;font-size:12px;color:var(--nd-text-secondary);cursor:pointer">
                <input type="checkbox" id="enroll-allow-remote-exec">
                <span>Allow remote slice launches (<code class="mono">--allow-remote-exec</code>)</span>
              </label>

              <details class="nd-disclosure" style="margin-top:12px">
                <summary>Nodus Fabric</summary>
                <div class="disclosure-body">
                  <pre class="code-well">open-vgpu share on --token nodus_et_YOUR_TOKEN</pre>
                </div>
              </details>
            </div>

            <div style="display:flex;flex-direction:column;gap:14px">
              <div class="panel">
                <h2 style="margin-bottom:10px">Settings</h2>
                <form id="fleet-settings-form" style="display:flex;flex-direction:column;gap:10px">
                  <label class="field-stack">
                    <span>Name</span>
                    <input type="text" class="input input-sm" id="settings-fleet-name" maxlength="80" required>
                  </label>
                  <label class="field-stack">
                    <span>Default policy</span>
                    <select class="input input-sm" id="settings-default-policy">
                      <option value="binpack">Binpack</option>
                      <option value="spread">Spread</option>
                      <option value="hard_cap">Hard cap</option>
                      <option value="green-context">Green Context</option>
                      <option value="vmm-balloon">VMM Balloon</option>
                    </select>
                  </label>
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:2px">
                    <button type="button" class="btn btn-xs" id="open-policy-studio-btn">Auto-Slicing Guardrails</button>
                    <button type="submit" class="btn btn-sm btn-primary" id="save-settings-btn">Save</button>
                  </div>
                </form>
              </div>

              <div class="panel">
                <h2 style="margin-bottom:10px">Keys</h2>
                <div class="field-stack">
                  <span>Read-only URL</span>
                  <div class="key-row">
                    <input type="text" class="input input-sm mono" id="share-view-url-input" readonly>
                    <button type="button" class="btn btn-xs" id="copy-view-url-btn">Copy</button>
                  </div>
                </div>
                <div class="field-stack" style="margin-top:10px">
                  <span>Operator key</span>
                  <div class="key-row">
                    <input type="password" class="input input-sm mono" id="operator-key-display" readonly>
                    <button type="button" class="btn btn-xs" id="copy-operator-key-btn">Copy</button>
                  </div>
                </div>
                <div class="field-stack" style="margin-top:10px">
                  <span>Node token</span>
                  <div class="key-row">
                    <input type="password" class="input input-sm mono" id="enroll-token-display" readonly>
                    <button type="button" class="btn btn-xs" id="copy-enroll-token-btn">Copy</button>
                    <button type="button" class="btn btn-xs" id="rotate-enroll-token-btn">Rotate</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Tab Panel 5: Real-Time Control Plane Audit & Events -->
        <section role="tabpanel" id="panel-events" aria-labelledby="tab-events" hidden>
          <div class="panel-tight" role="region" aria-label="Fleet control plane audit events">
            <table class="data-table">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Event</th>
                  <th scope="col">Target</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody id="events-tbody"></tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  </div>

  <!-- Connect / Create Fleet Modal (<dialog>) -->
  <dialog class="nd-dialog" id="connect-modal" closedby="any" aria-labelledby="connect-modal-title">
    <div class="dialog-inner">
      <div class="modal-head">
        <h2 id="connect-modal-title">Connect Fleet</h2>
        <button type="button" class="nd-icon-btn" id="close-connect-modal" aria-label="Close modal">×</button>
      </div>

      <div class="field-stack">
        <span>New workspace</span>
        <form id="modal-create-fleet-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="text" class="input input-sm" id="modal-new-fleet-name" style="flex:1;min-width:180px" placeholder="prod-hopper-west" maxlength="80">
          <button type="submit" class="btn btn-sm btn-purple" id="modal-create-fleet-btn">Create</button>
        </form>
      </div>

      <div class="field-stack">
        <span>Operator or view key</span>
        <form id="connect-key-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="password" class="input input-sm mono" id="fleet-key-input" style="flex:1;min-width:180px" placeholder="ovgpu_op_... or ovgpu_vk_..." autocomplete="off" required>
          <button type="submit" class="btn btn-sm btn-primary">Connect</button>
        </form>
      </div>

      <details class="nd-disclosure">
        <summary>Link from CLI</summary>
        <div class="disclosure-body" style="display:flex;flex-direction:column;gap:8px">
          <div style="display:flex;justify-content:flex-end">
            <button type="button" class="btn btn-xs" id="copy-link-cmd-btn">Copy</button>
          </div>
          <pre class="code-well" id="link-cli-snippet">python3 -m venv ~/.open-vgpu &amp;&amp; ~/.open-vgpu/bin/pip install -U open-vgpu &amp;&amp; ~/.open-vgpu/bin/open-vgpu link --daemon</pre>
        </div>
      </details>

      <div class="dialog-footer" id="connect-modal-footer" hidden>
        <button type="button" class="btn btn-xs" id="disconnect-key-btn">Switch to Sample</button>
      </div>
    </div>
  </dialog>

  <!-- Schedule / Launch Fractional Slice Modal (<dialog>) -->
  <dialog class="nd-dialog" id="launcher-modal" closedby="any" aria-labelledby="launcher-title">
    <div class="dialog-inner">
      <div class="modal-head">
        <h2 id="launcher-title">New Slice</h2>
        <button type="button" class="nd-icon-btn" id="close-launcher-modal" aria-label="Close slice scheduler">×</button>
      </div>

      <form id="schedule-slice-form" style="display:flex;flex-direction:column;gap:12px">
        <label class="field-stack">
          <span>GPU</span>
          <select class="input input-sm" id="launcher-target-select"></select>
        </label>

        <div class="live-preview-box" id="launcher-gpu-preview">
          <div class="live-bar-row">
            <div class="live-bar-meta">
              <span class="cell-muted">VRAM Allocation</span>
              <strong class="mono" id="launcher-vram-summary">12 GiB / 80 GiB</strong>
            </div>
            <div class="live-gpu-bar" id="launcher-vram-bar" aria-label="Live target GPU VRAM preview"></div>
          </div>
          <div class="live-bar-row">
            <div class="live-bar-meta">
              <span class="cell-muted">SM Compute</span>
              <strong class="mono" id="launcher-sm-summary">50% / 100%</strong>
            </div>
            <div class="live-gpu-bar" id="launcher-sm-bar" aria-label="Live target GPU SM preview"></div>
          </div>
        </div>

        <div class="launcher-hint" id="launcher-exec-hint" hidden></div>

        <div class="form-two-col">
          <label class="field-stack">
            <span>Name</span>
            <input type="text" class="input input-sm" id="launcher-name-input" value="vllm-qwen3-8b" maxlength="80" required>
          </label>
          <label class="field-stack">
            <span>Command</span>
            <input type="text" class="input input-sm mono" id="launcher-cmd-input" value="python3 serve.py" maxlength="256">
          </label>
        </div>

        <div class="field-stack">
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <label for="launcher-mem-slider">VRAM</label>
            <strong class="mono" id="launcher-mem-label" style="color:var(--ink)">12 GiB</strong>
          </div>
          <input type="range" class="nd-range" id="launcher-mem-slider" min="1024" max="81920" step="1024" value="12288">
        </div>

        <div class="field-stack">
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <label for="launcher-sm-slider">SM</label>
            <strong class="mono" id="launcher-sm-label" style="color:var(--ink)">50%</strong>
          </div>
          <input type="range" class="nd-range" id="launcher-sm-slider" min="10" max="100" step="5" value="50">
        </div>

        <details class="nd-disclosure" id="launcher-yaml-disclosure">
          <summary>Advanced &amp; YAML</summary>
          <div class="disclosure-body" style="display:flex;flex-direction:column;gap:10px">
            <div class="form-two-col">
              <label class="field-stack">
                <span>Namespace</span>
                <input type="text" class="input input-sm" id="launcher-owner-input" value="serving/inference" maxlength="80">
              </label>
              <label class="field-stack">
                <span>Policy</span>
                <select class="input input-sm" id="launcher-policy-select">
                  <option value="hard_cap">Hard cap</option>
                  <option value="binpack">Binpack</option>
                  <option value="spread">Spread</option>
                  <option value="green-context">Green Context</option>
                  <option value="vmm-balloon">VMM Balloon</option>
                </select>
              </label>
            </div>

            <div class="nd-code-box">
              <div class="nd-code-head">
                <span class="nd-code-meta"><span>CLI</span><span class="nd-lint-chip" id="launcher-cli-lint">✓ Verified</span></span>
                <button type="button" class="btn btn-xs" id="copy-launcher-cli">Copy</button>
              </div>
              <pre class="code-well" id="launcher-cli-code"></pre>
            </div>

            <div class="nd-code-box">
              <div class="nd-code-head">
                <span class="nd-code-meta"><span>Kubernetes Pod</span><span class="nd-lint-chip" id="launcher-k8s-lint">✓ Verified</span></span>
                <button type="button" class="btn btn-xs" id="copy-launcher-k8s">Copy</button>
              </div>
              <pre class="code-well" id="launcher-k8s-code"></pre>
            </div>
          </div>
        </details>

        <div class="dialog-footer">
          <button type="button" class="btn btn-sm" id="cancel-launcher-btn">Cancel</button>
          <button type="submit" class="btn btn-sm btn-primary" id="submit-slice-btn">Schedule</button>
        </div>
      </form>
    </div>
  </dialog>

  <!-- Cmd+K Quick Search & Action Palette (<dialog>) -->
  <dialog class="nd-dialog cmdk-modal" id="cmdk-modal" closedby="any" aria-label="Command palette">
    <div class="cmdk-search-row">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="search" class="cmdk-input" id="cmdk-input" placeholder="Search GPUs, workloads, or actions…" autocomplete="off">
      <kbd class="nd-kbd">Esc</kbd>
    </div>
    <div class="cmdk-list" id="cmdk-list"></div>
  </dialog>

<script${nonceAttr}>
(function () {
  var SEG_COLORS = ['#654a7d', '#211c29', '#8976ab', '#4c375e', '#b9a0cf', '#5e5468'];
  var DEFAULT_HUB_ORIGIN = 'https://vgpu.nodus-compute.ai';
  var SESSION_KEY_NAME = 'ovgpu_fleet_view_key';
  var ACTIVE_KEY_STORAGE_KEY = 'ovgpu_active_fleet_key_v2';
  var EXPLICIT_SAMPLE_SESSION_KEY = 'ovgpu_explicit_sample';
  var WORKSPACES_STORAGE_KEY = 'ovgpu_saved_workspaces_v2';

  function byId(id) { return document.getElementById(id); }

  function clearChildren(elNode) {
    if (!elNode) return;
    while (elNode.firstChild) {
      elNode.removeChild(elNode.firstChild);
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function renderKpiTicks(containerId, filledCount, fillColor) {
    var box = byId(containerId);
    if (!box) return;
    clearChildren(box);
    var capped = Math.max(0, Math.min(13, Math.round(Number(filledCount || 0))));
    for (var i = 0; i < 13; i++) {
      var tick = el('span', 'kpi-tick');
      tick.style.background = i < capped ? fillColor : '#efedf3';
      box.appendChild(tick);
    }
  }

  function openModal(dlg) {
    if (!dlg) return;
    dlg.hidden = false;
    if (typeof dlg.showModal === 'function') {
      try {
        if (!dlg.open) dlg.showModal();
      } catch (e) {}
    }
  }

  function closeModal(dlg) {
    if (!dlg) return;
    if (typeof dlg.close === 'function') {
      try {
        if (dlg.open) dlg.close();
      } catch (e) {}
    }
    dlg.hidden = true;
  }

  function wireDialogBackdropDismiss(dlg) {
    if (!dlg) return;
    if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return;
    dlg.addEventListener('click', function (ev) {
      if (ev.target !== dlg) return;
      if (typeof dlg.getBoundingClientRect === 'function') {
        var r = dlg.getBoundingClientRect();
        var inside = r.top <= ev.clientY && ev.clientY <= r.top + r.height && r.left <= ev.clientX && ev.clientX <= r.left + r.width;
        if (inside) return;
      }
      closeModal(dlg);
    });
  }

  var memoryWorkspaces = [];

  function loadWorkspaces() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        var raw = localStorage.getItem(WORKSPACES_STORAGE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      }
    } catch (e) {}
    return memoryWorkspaces;
  }

  function saveWorkspaces(list) {
    var trimmed = list.slice(0, 16);
    memoryWorkspaces = trimmed;
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.setItem === 'function') {
        localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(trimmed));
      }
    } catch (e) {}
  }

  function upsertWorkspace(entry) {
    if (!entry || !entry.auth_key) return;
    var list = loadWorkspaces();
    var updated = false;
    for (var i = 0; i < list.length; i++) {
      if ((entry.fleet_id && list[i].fleet_id === entry.fleet_id) || list[i].auth_key === entry.auth_key) {
        list[i] = {
          fleet_id: entry.fleet_id || list[i].fleet_id || '',
          name: entry.name || list[i].name || 'GPU Fleet',
          auth_key: entry.auth_key || list[i].auth_key,
          view_key: entry.view_key || list[i].view_key || '',
          operator_key: entry.operator_key || list[i].operator_key || '',
          enroll_token: entry.enroll_token || list[i].enroll_token || '',
          role: entry.role || list[i].role || (String(entry.auth_key).indexOf('ovgpu_op_') === 0 ? 'operator' : 'view')
        };
        updated = true;
        break;
      }
    }
    if (!updated) {
      list.unshift({
        fleet_id: entry.fleet_id || '',
        name: entry.name || 'GPU Fleet',
        auth_key: entry.auth_key,
        view_key: entry.view_key || (String(entry.auth_key).indexOf('ovgpu_vk_') === 0 ? entry.auth_key : ''),
        operator_key: entry.operator_key || (String(entry.auth_key).indexOf('ovgpu_op_') === 0 ? entry.auth_key : ''),
        enroll_token: entry.enroll_token || '',
        role: entry.role || (String(entry.auth_key).indexOf('ovgpu_op_') === 0 ? 'operator' : 'view')
      });
    }
    saveWorkspaces(list);
  }

  function findActiveWorkspace(activeKey, fleetId) {
    var list = loadWorkspaces();
    for (var i = 0; i < list.length; i++) {
      if ((activeKey && list[i].auth_key === activeKey) || (fleetId && list[i].fleet_id === fleetId)) {
        return list[i];
      }
    }
    return null;
  }

  function makeDemoState() {
    var nowSec = Math.floor(Date.now() / 1000);
    return {
      ok: true,
      is_demo: true,
      role: 'sample',
      default_policy: 'binpack',
      policy: {
        default_policy: 'binpack',
        default_mem_mb: 12288,
        default_sm_pct: 50,
        headroom_mb: 0,
        max_slices_per_gpu: 8,
        enforce_sm_cap: true
      },
      fleet_id: 'flt_sample_preview',
      name: 'Sample GPU Fleet',
      updated_at: nowSec,
      summary: {
        nodes_total: 3,
        nodes_online: 3,
        nodes_cordoned: 0,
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
      events: [
        { event_id: 4, kind: 'oom.contained', severity: 'warn', actor: 'shim', subject: 'hopper-prod-01', detail: 'cuMemAlloc_v2 fenced on GPU 0', created_at: nowSec - 42 },
        { event_id: 3, kind: 'workload.scheduled', severity: 'info', actor: 'operator', subject: 'vllm-qwen3-32b', detail: '28 GiB · 35% SM on hopper-prod-01 / GPU 0', created_at: nowSec - 180 },
        { event_id: 2, kind: 'node.joined', severity: 'info', actor: 'node', subject: 'k8s-ampere-worker-04', detail: '2× A100 80GB', created_at: nowSec - 540 },
        { event_id: 1, kind: 'fleet.created', severity: 'info', actor: 'operator', subject: 'Sample GPU Fleet', detail: 'Workspace ready', created_at: nowSec - 900 }
      ],
      nodes: [
        {
          node_id: 'node-hopper-01',
          hostname: 'hopper-prod-01.us-west',
          surface: 'daemon',
          version: '0.4.0',
          tier: 'fabric_shared',
          schedulable: 'active',
          label: 'us-west-prod',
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
                { slice_id: 'slc_h0_1', name: 'vllm-qwen3-32b', owner: 'serving/qwen3-prod', reserved_mb: 28672, used_mb: 26900, compute_pct: 35, policy: 'green-context', state: 'running' },
                { slice_id: 'slc_h0_2', name: 'grpo-actor-0', owner: 'rl-train/grpo-worker', reserved_mb: 16384, used_mb: 14800, compute_pct: 22, policy: 'green-context', state: 'running' },
                { slice_id: 'slc_h0_3', name: 'whisper-v3-asr', owner: 'voice/asr-realtime', reserved_mb: 10240, used_mb: 8900, compute_pct: 12, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h0_4', name: 'bge-reranker', owner: 'search/rerank-api', reserved_mb: 8192, used_mb: 7400, compute_pct: 11, policy: 'hard_cap', state: 'running' },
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
                { slice_id: 'slc_h1_1', name: 'sglang-deepseek-r1', owner: 'serving/deepseek-r1', reserved_mb: 32768, used_mb: 30100, compute_pct: 40, policy: 'green-context', state: 'running' },
                { slice_id: 'slc_h1_2', name: 'lora-finetune-a', owner: 'train/lora-job-19', reserved_mb: 16384, used_mb: 14200, compute_pct: 20, policy: 'vmm-balloon', state: 'running' },
                { slice_id: 'slc_h1_3', name: 'vision-resnet-worker', owner: 'media/vision-batch', reserved_mb: 12288, used_mb: 10800, compute_pct: 15, policy: 'hard_cap', state: 'running' },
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
                { slice_id: 'slc_h2_1', name: 'vllm-llama3-8b', owner: 'serving/llama3-fast', reserved_mb: 20480, used_mb: 18400, compute_pct: 26, policy: 'green-context', state: 'running' },
                { slice_id: 'slc_h2_2', name: 'reward-model-srv', owner: 'rl-train/rm-judge', reserved_mb: 16384, used_mb: 13900, compute_pct: 20, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h2_3', name: 'triton-ocr-pipe', owner: 'ingest/pdf-ocr', reserved_mb: 12288, used_mb: 10100, compute_pct: 16, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_h2_4', name: 'dev-sandbox-02', owner: 'dev/bob-cursor', reserved_mb: 8192, used_mb: 5800, compute_pct: 10, policy: 'hard_cap', state: 'running' }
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
          schedulable: 'active',
          label: 'k8s-prod',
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
                { slice_id: 'slc_a0_1', name: 'prod-embed-0', owner: 'k8s:search/pod-embed', reserved_mb: 24576, used_mb: 21400, compute_pct: 32, policy: 'binpack', state: 'running' },
                { slice_id: 'slc_a0_2', name: 'batch-etl-gpu', owner: 'k8s:data/cudf-worker', reserved_mb: 20480, used_mb: 16800, compute_pct: 26, policy: 'binpack', state: 'running' },
                { slice_id: 'slc_a0_3', name: 'rag-indexer', owner: 'k8s:search/qdrant-gpu', reserved_mb: 16384, used_mb: 13700, compute_pct: 20, policy: 'binpack', state: 'running' }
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
                { slice_id: 'slc_a1_1', name: 'codegen-7b', owner: 'k8s:ide/autocomplete', reserved_mb: 24576, used_mb: 20600, compute_pct: 30, policy: 'binpack', state: 'running' },
                { slice_id: 'slc_a1_2', name: 'ci-cuda-runner', owner: 'k8s:ci/pytest-gpu', reserved_mb: 16384, used_mb: 12400, compute_pct: 20, policy: 'spread', state: 'running' },
                { slice_id: 'slc_a1_3', name: 'synth-data-gen', owner: 'k8s:ml/distill-gen', reserved_mb: 12288, used_mb: 9800, compute_pct: 16, policy: 'binpack', state: 'running' }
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
          schedulable: 'active',
          label: 'edge',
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
              compute_reserved_pct: 70,
              utilization_pct: 64,
              temperature_c: 61,
              power_w: 315,
              numa_node: 0,
              healthy: true,
              slices: [
                { slice_id: 'slc_r0_1', name: 'flux-schnell-gen', owner: 'creative/img-api', reserved_mb: 12288, used_mb: 10200, compute_pct: 40, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_r0_2', name: 'kokoro-tts-stream', owner: 'voice/tts-edge', reserved_mb: 4096, used_mb: 3400, compute_pct: 15, policy: 'hard_cap', state: 'running' },
                { slice_id: 'slc_r0_3', name: 'yolo11-detect', owner: 'vision/cam-stream', reserved_mb: 4096, used_mb: 3060, compute_pct: 15, policy: 'hard_cap', state: 'running' }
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
              temperature_c: 34,
              power_w: 24,
              numa_node: 0,
              healthy: true,
              slices: []
            }
          ]
        }
      ]
    };
  }

  function recomputeDemoSummary(state) {
    var nodes = state.nodes || [];
    var nodesOnline = 0;
    var nodesCordoned = 0;
    var physicalGpus = 0;
    var healthyGpus = 0;
    var activeSlices = 0;
    var gpusWithSlices = 0;
    var totalMb = 0;
    var reservedMb = 0;
    var usedMb = 0;
    var freeMb = 0;
    var strandedMb = 0;
    var denials = 0;
    var savings = 0;

    for (var n = 0; n < nodes.length; n++) {
      var nd = nodes[n];
      if (nd.online !== false) nodesOnline += 1;
      if (nd.schedulable && nd.schedulable !== 'active') nodesCordoned += 1;
      denials += Number(nd.denials || 0);
      var gpus = nd.gpus || [];
      for (var g = 0; g < gpus.length; g++) {
        var gpu = gpus[g];
        physicalGpus += 1;
        if (gpu.healthy !== false) healthyGpus += 1;
        var slices = gpu.slices || [];
        var sSum = 0;
        var cSum = 0;
        for (var s = 0; s < slices.length; s++) {
          sSum += Number(slices[s].reserved_mb || slices[s].mem_limit_mb || 0);
          cSum += Number(slices[s].compute_pct || 0);
        }
        gpu.reserved_mb = sSum;
        var tMb = Number(gpu.total_mb || 0);
        var aMb = Number(gpu.allocatable_mb || tMb);
        gpu.free_mb = Math.max(0, aMb - sSum);
        gpu.compute_reserved_pct = Math.min(100, cSum);
        activeSlices += slices.length;
        totalMb += tMb;
        reservedMb += sSum;
        usedMb += Number(gpu.used_mb || 0);
        freeMb += gpu.free_mb;
        if (slices.length >= 1) {
          gpusWithSlices += 1;
          strandedMb += Math.max(0, aMb - sSum);
          var upper = String(gpu.name || '').toUpperCase();
          var rate = upper.indexOf('H100') !== -1 ? 2.1 : upper.indexOf('A100') !== -1 ? 1.35 : 0.55;
          savings += Math.max(0, slices.length - 1) * rate;
        }
      }
    }

    state.summary = {
      nodes_total: nodes.length,
      nodes_online: nodesOnline,
      nodes_cordoned: nodesCordoned,
      physical_gpus: physicalGpus,
      healthy_gpus: healthyGpus,
      active_slices: activeSlices,
      packing_ratio: activeSlices > 0 ? Math.round(Math.max(1, activeSlices / Math.max(1, gpusWithSlices)) * 100) / 100 : (physicalGpus > 0 ? 1 : 0),
      total_vram_mb: totalMb,
      allocatable_vram_mb: totalMb,
      reserved_vram_mb: reservedMb,
      used_vram_mb: usedMb,
      free_vram_mb: freeMb,
      stranded_vram_mb: strandedMb,
      contained_denials: denials,
      estimated_hourly_savings_usd: Math.round(savings * 100) / 100
    };
  }

  function isExplicitSampleMode() {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage && typeof sessionStorage.getItem === 'function') {
        return sessionStorage.getItem(EXPLICIT_SAMPLE_SESSION_KEY) === '1';
      }
    } catch (e) {}
    return false;
  }

  function setExplicitSampleMode(enabled) {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) {
        if (enabled) {
          sessionStorage.setItem(EXPLICIT_SAMPLE_SESSION_KEY, '1');
        } else {
          sessionStorage.removeItem(EXPLICIT_SAMPLE_SESSION_KEY);
        }
      }
    } catch (e) {}
  }

  function writeStoredKey(val) {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        if (val) {
          localStorage.setItem(ACTIVE_KEY_STORAGE_KEY, val);
        } else {
          localStorage.removeItem(ACTIVE_KEY_STORAGE_KEY);
        }
      }
    } catch (e) {}
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) {
        if (val) {
          sessionStorage.setItem(SESSION_KEY_NAME, val);
        } else {
          sessionStorage.removeItem(SESSION_KEY_NAME);
        }
      }
    } catch (e) {}
  }

  function readStoredKey() {
    if (isExplicitSampleMode()) return '';
    try {
      if (typeof localStorage !== 'undefined' && localStorage && typeof localStorage.getItem === 'function') {
        var fromLocal = (localStorage.getItem(ACTIVE_KEY_STORAGE_KEY) || '').trim();
        if (fromLocal) {
          writeStoredKey(fromLocal);
          return fromLocal;
        }
      }
    } catch (e) {}
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage && typeof sessionStorage.getItem === 'function') {
        var fromSession = (sessionStorage.getItem(SESSION_KEY_NAME) || '').trim();
        if (fromSession) {
          writeStoredKey(fromSession);
          return fromSession;
        }
      }
    } catch (e) {}
    var savedList = loadWorkspaces();
    if (savedList.length > 0 && savedList[0] && savedList[0].auth_key) {
      var fallbackKey = String(savedList[0].auth_key).trim();
      if (fallbackKey) {
        writeStoredKey(fallbackKey);
        return fallbackKey;
      }
    }
    return '';
  }

  function scrubLocationHash() {
    try {
      if (typeof history !== 'undefined' && history && typeof history.replaceState === 'function') {
        var cleanUrl = (window.location.pathname || '/fleet') + (window.location.search || '');
        history.replaceState(null, '', cleanUrl);
      }
    } catch (e) {}
  }

  function consumeHashOrStoredKey(explicitKey) {
    if (typeof explicitKey === 'string') {
      var trimmed = explicitKey.trim();
      if (trimmed.indexOf('ovgpu_wt_') === 0) {
        writeStoredKey('');
        return { key: '', rejectedWriteToken: true };
      }
      if (trimmed) {
        setExplicitSampleMode(false);
      }
      writeStoredKey(trimmed);
      return { key: trimmed, rejectedWriteToken: false };
    }

    var rawHash = (window.location.hash || '').replace(/^#/, '');
    if (rawHash) {
      var params = new URLSearchParams(rawHash);
      var fromHash = (params.get('key') || '').trim();
      if (fromHash) {
        scrubLocationHash();
        if (fromHash.indexOf('ovgpu_wt_') === 0) {
          writeStoredKey('');
          return { key: '', rejectedWriteToken: true };
        }
        setExplicitSampleMode(false);
        writeStoredKey(fromHash);
        return { key: fromHash, rejectedWriteToken: false };
      }
    }

    if (isExplicitSampleMode()) {
      return { key: '', rejectedWriteToken: false, explicitSample: true };
    }

    var stored = readStoredKey();
    if (stored.indexOf('ovgpu_wt_') === 0) {
      writeStoredKey('');
      return { key: '', rejectedWriteToken: true };
    }
    return { key: stored, rejectedWriteToken: false };
  }

  var fleetKey = '';
  var fleetData = makeDemoState();
  var activeTab = 'gpus';
  var activePoolModel = 'all';
  var activeEnrollTab = 'linux';
  var activePolicyCodeTab = 'k8s';
  var policyDirty = false;
  var expandedGpus = { 'node-hopper-01::0': true };
  var pollingEnabled = true;
  var pollTimer = null;
  var tickTimer = null;
  var lastFetchedMs = 0;
  var toastTimer = null;
  var autoProvisionAttempted = false;
  var manualActionSeq = 0;
  var enrollMintInFlight = {};
  var enrollMintFailed = {};

  function getFleetPolicy() {
    var raw = (fleetData && fleetData.policy) || {};
    return {
      default_policy: String(raw.default_policy || (fleetData && fleetData.default_policy) || 'binpack'),
      default_mem_mb: Number(raw.default_mem_mb || 12288),
      default_sm_pct: Number(raw.default_sm_pct || 50),
      headroom_mb: Number(raw.headroom_mb !== undefined ? raw.headroom_mb : 0),
      max_slices_per_gpu: Number(raw.max_slices_per_gpu || 8),
      enforce_sm_cap: raw.enforce_sm_cap !== undefined ? Boolean(raw.enforce_sm_cap) : true
    };
  }

  function syncRangeProgress(slider) {
    if (!slider) return;
    var minV = Number(slider.min || 0);
    var maxV = Number(slider.max || 100);
    var curV = Number(slider.value || minV);
    var pct = maxV > minV ? Math.max(0, Math.min(100, ((curV - minV) / (maxV - minV)) * 100)) : 0;
    if (slider.style && typeof slider.style.setProperty === 'function') {
      slider.style.setProperty('--range-pct', pct.toFixed(1) + '%');
    }
  }

  function lintCodeSnippet(code, lang) {
    var str = String(code || '');
    if (!str.trim()) return { ok: false, reason: 'Empty' };
    var sq = 0;
    var dq = 0;
    var br = 0;
    var cr = 0;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      var prev = i > 0 ? str.charAt(i - 1) : '';
      if (ch === "'" && prev !== '\\\\' && dq % 2 === 0) sq += 1;
      else if (ch === '"' && prev !== '\\\\' && sq % 2 === 0) dq += 1;
      else if (sq % 2 === 0 && dq % 2 === 0) {
        if (ch === '[') br += 1;
        else if (ch === ']') br -= 1;
        else if (ch === '{') cr += 1;
        else if (ch === '}') cr -= 1;
      }
      if (br < 0 || cr < 0) return { ok: false, reason: 'Unbalanced delimiter' };
    }
    if (sq % 2 !== 0 || dq % 2 !== 0 || br !== 0 || cr !== 0) {
      return { ok: false, reason: 'Unbalanced delimiter' };
    }
    if (lang === 'yaml' && str.indexOf(':') === -1) {
      return { ok: false, reason: 'Invalid YAML' };
    }
    return { ok: true, reason: 'Verified' };
  }

  function appendHighlightedLine(parentEl, line, lang) {
    if (lang === 'yaml') {
      var cmtIdx = line.indexOf('#');
      if (line.trim().indexOf('#') === 0) {
        parentEl.appendChild(el('span', 'tok-cmt', line));
        return;
      }
      var colonIdx = line.indexOf(':');
      if (colonIdx !== -1 && (cmtIdx === -1 || colonIdx < cmtIdx)) {
        var left = line.slice(0, colonIdx + 1);
        var right = line.slice(colonIdx + 1);
        var leadMatch = left.match(/^(\\s*-\\s+|\\s*)/);
        var lead = leadMatch ? leadMatch[0] : '';
        var keyPart = left.slice(lead.length);
        if (lead) parentEl.appendChild(document.createTextNode(lead));
        parentEl.appendChild(el('span', 'tok-key', keyPart));
        var rTrim = right.trim();
        if (!rTrim) {
          parentEl.appendChild(document.createTextNode(right));
        } else if (rTrim.charAt(0) === '"' || rTrim.charAt(0) === "'") {
          parentEl.appendChild(document.createTextNode(' '));
          parentEl.appendChild(el('span', 'tok-str', rTrim));
        } else if (/^[0-9.]+$/.test(rTrim)) {
          parentEl.appendChild(document.createTextNode(' '));
          parentEl.appendChild(el('span', 'tok-num', rTrim));
        } else if (rTrim === 'true' || rTrim === 'false') {
          parentEl.appendChild(document.createTextNode(' '));
          parentEl.appendChild(el('span', 'tok-kw', rTrim));
        } else {
          parentEl.appendChild(el('span', 'tok-type', right));
        }
        return;
      }
    }

    if (line.trim().indexOf('#') === 0) {
      parentEl.appendChild(el('span', 'tok-cmt', line));
      return;
    }

    var parts = line.split(/(\\s+)/);
    for (var p = 0; p < parts.length; p++) {
      var tok = parts[p];
      if (!tok) continue;
      if (/^\\s+$/.test(tok)) {
        parentEl.appendChild(document.createTextNode(tok));
      } else if (tok === '&&' || tok === '|' || tok === '--' || tok === '\\\\') {
        parentEl.appendChild(el('span', 'tok-kw', tok));
      } else if (/^(open-vgpu|curl|sh|python3|docker|helm|kubectl|sky|vllm)$/.test(tok)) {
        parentEl.appendChild(el('span', 'tok-fn', tok));
      } else if (/^(run|link|install|upgrade|launch|serve|share)$/.test(tok)) {
        parentEl.appendChild(el('span', 'tok-kw', tok));
      } else if (tok.indexOf('-') === 0) {
        parentEl.appendChild(el('span', 'tok-flag', tok));
      } else if (/^[A-Z0-9_]+=.*/.test(tok)) {
        parentEl.appendChild(el('span', 'tok-env', tok));
      } else if ((tok.charAt(0) === '"' && tok.charAt(tok.length - 1) === '"') || (tok.charAt(0) === "'" && tok.charAt(tok.length - 1) === "'") || tok.indexOf('https://') === 0 || tok.indexOf('oci://') === 0) {
        parentEl.appendChild(el('span', 'tok-str', tok));
      } else if (/^[0-9]+(\\.[0-9]+)?(%|g|m|GiB|MiB)?$/.test(tok)) {
        parentEl.appendChild(el('span', 'tok-num', tok));
      } else {
        parentEl.appendChild(document.createTextNode(tok));
      }
    }
  }

  function renderCodeSnippet(preEl, lintEl, rawCode, lang) {
    if (!preEl) return;
    var clean = String(rawCode || '');
    preEl.setAttribute('data-raw-code', clean);
    var lint = lintCodeSnippet(clean, lang);
    if (lintEl) {
      lintEl.textContent = lint.ok ? '✓ Verified' : ('✗ ' + lint.reason);
      lintEl.setAttribute('data-valid', lint.ok ? 'true' : 'false');
    }
    if (typeof Node !== 'undefined' && typeof document.createTextNode === 'function') {
      clearChildren(preEl);
      var lines = clean.split('\\n');
      for (var i = 0; i < lines.length; i++) {
        if (i > 0) preEl.appendChild(document.createTextNode('\\n'));
        appendHighlightedLine(preEl, lines[i], lang);
      }
    } else {
      preEl.textContent = clean;
    }
  }

  function getRawCode(preEl) {
    if (!preEl) return '';
    return preEl.getAttribute('data-raw-code') || preEl.textContent || '';
  }

  function fmtGib(mb) {
    return (Number(mb || 0) / 1024).toFixed(1) + ' GiB';
  }

  function fmtGibShort(mb) {
    var g = Number(mb || 0) / 1024;
    return (Math.round(g * 10) % 10 === 0 ? Math.round(g) : g.toFixed(1)) + ' GiB';
  }

  function shortGpuModel(name) {
    var s = String(name || 'NVIDIA GPU')
      .replace(/^NVIDIA\\s+/i, '')
      .replace(/^GeForce\\s+/i, '')
      .replace(/\\s+HBM[0-9a-z]*$/i, '')
      .replace(/-SXM[0-9]+-/i, ' ')
      .replace(/-PCIe-/i, ' ');
    return s.length > 26 ? s.slice(0, 26) : s;
  }

  function shortHost(hostname) {
    var raw = String(hostname || 'host');
    var first = raw.split('.')[0];
    return first || raw;
  }

  function fmtEventKind(kind) {
    var map = {
      'oom.contained': 'OOM fenced',
      'workload.scheduled': 'Slice scheduled',
      'workload.terminated': 'Slice released',
      'node.joined': 'Node enrolled',
      'node.cordoned': 'Node cordoned',
      'node.draining': 'Node draining',
      'node.active': 'Node active',
      'node.removed': 'Node removed',
      'token.created': 'Node token minted',
      'fleet.created': 'Fleet created',
      'fleet.settings_updated': 'Settings saved',
      'fleet.updated': 'Settings saved'
    };
    return map[kind] || String(kind || 'Event').replace(/[._]/g, ' ');
  }

  function fmtRelativeAge(epochSec) {
    var nowSec = Math.floor(Date.now() / 1000);
    var diff = Math.max(0, nowSec - Number(epochSec || nowSec));
    if (diff < 5) return 'now';
    if (diff < 60) return diff + 's';
    if (diff < 3600) return Math.floor(diff / 60) + 'm';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h';
    return Math.floor(diff / 86400) + 'd';
  }

  function showToast(msg, kind) {
    var banner = byId('toast-feedback');
    if (!banner) return;
    byId('toast-feedback-text').textContent = msg;
    if (kind) {
      banner.setAttribute('data-kind', kind);
    } else {
      banner.setAttribute('data-kind', 'ok');
    }
    banner.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      banner.hidden = true;
    }, 5500);
  }

  function copyWithFeedback(text, btn, defaultLabel) {
    if (!text) return;
    try {
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text);
      }
    } catch (e) {}
    if (btn) {
      btn.textContent = 'Copied';
      setTimeout(function () {
        btn.textContent = defaultLabel;
      }, 1400);
    }
  }

  function isOperatorCapable() {
    if (!fleetData) return false;
    if (fleetData.is_demo) return true;
    return fleetData.role === 'operator' || fleetData.role === 'write' || fleetKey.indexOf('ovgpu_op_') === 0;
  }

  function isSimulatedNode(nd) {
    if (!nd) return false;
    return Boolean(nd.is_synthetic) || nd.execution_mode === 'simulated' || nd.label === 'test-heartbeat';
  }

  function getNodeExecMode(nd) {
    if (!nd) return 'remote_exec';
    if (isSimulatedNode(nd)) return 'simulated';
    if (nd.execution_mode) return String(nd.execution_mode);
    if (nd.surface === 'k8s_plugin') return 'k8s';
    if (nd.allow_remote_exec === false) return 'telemetry_only';
    return 'remote_exec';
  }

  function makeExecModeChip(nd) {
    var mode = getNodeExecMode(nd);
    if (mode === 'simulated') return el('span', 'chip chip-warn', 'Simulated');
    if (mode === 'k8s') return el('span', 'chip', 'Kubernetes');
    if (mode === 'telemetry_only') return el('span', 'chip', 'Telemetry Only');
    return el('span', 'chip', 'Remote Exec');
  }

  function setViewTab(tabName) {
    var tabs = ['gpus', 'workloads', 'policy', 'topology', 'enroll', 'events'];
    if (tabs.indexOf(tabName) === -1) tabName = 'gpus';
    activeTab = tabName;
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      var selected = t === activeTab;
      var tabBtn = byId('tab-' + t);
      var navBtn = byId('nav-' + t);
      var panel = byId('panel-' + t);
      if (tabBtn) tabBtn.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (navBtn) {
        if (selected) {
          navBtn.setAttribute('aria-current', 'page');
        } else {
          navBtn.setAttribute('aria-current', 'false');
        }
      }
      if (panel) panel.hidden = !selected;
    }
    var filterBar = byId('table-filters-bar');
    if (filterBar) {
      filterBar.hidden = activeTab === 'enroll' || activeTab === 'events' || activeTab === 'policy';
    }
    if (activeTab === 'policy') {
      updatePolicyPreviewLive();
    }
  }

  function updateFreshnessLabel() {
    var ind = byId('freshness-indicator');
    var railConn = byId('rail-conn-line');
    var railLabel = byId('rail-conn-label');
    if (ind) ind.hidden = true;
    if (!fleetKey) {
      if (railConn) railConn.setAttribute('data-live', 'false');
      if (railLabel) railLabel.textContent = 'Preview';
      return;
    }
    if (railConn) railConn.setAttribute('data-live', 'true');
    if (railLabel) railLabel.textContent = isOperatorCapable() ? 'Live' : 'Read-only';
  }

  function renderWorkspaceSelect() {
    var sel = byId('fleet-workspace-select');
    if (!sel) return;
    clearChildren(sel);

    var list = loadWorkspaces();
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      var opt = el('option', '', w.name + (w.role === 'operator' ? '' : ' · Read-only'));
      opt.value = w.auth_key;
      if (fleetKey && w.auth_key === fleetKey) opt.selected = true;
      sel.appendChild(opt);
    }

    if (fleetKey && !findActiveWorkspace(fleetKey, fleetData && fleetData.fleet_id)) {
      var customOpt = el('option', '', (fleetData && !fleetData.is_demo ? fleetData.name : 'Connected Fleet'));
      customOpt.value = fleetKey;
      customOpt.selected = true;
      sel.appendChild(customOpt);
    }

    var sampleOpt = el('option', '', 'Sample Preview');
    sampleOpt.value = '__sample__';
    if (!fleetKey) sampleOpt.selected = true;
    sel.appendChild(sampleOpt);

    var createOpt = el('option', '', '+ New Fleet…');
    createOpt.value = '__create__';
    sel.appendChild(createOpt);
  }

  function buildEnrollCommand(kind) {
    var ws = findActiveWorkspace(fleetKey, fleetData && fleetData.fleet_id);
    var wt = (ws && ws.enroll_token) ? ws.enroll_token : 'ovgpu_wt_YOUR_FLEET_TOKEN';
    var origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : DEFAULT_HUB_ORIGIN;
    var isCustomOrigin = origin !== DEFAULT_HUB_ORIGIN;
    var remoteBox = byId('enroll-allow-remote-exec');
    var remoteFlag = (remoteBox && remoteBox.checked) ? ' --allow-remote-exec' : '';
    var envPrefix = isCustomOrigin ? ('OPEN_VGPU_HUB_URL=' + origin + ' ') : '';

    if (kind === 'cli') {
      return 'python3 -m venv ~/.open-vgpu && ~/.open-vgpu/bin/pip install -U open-vgpu && ' +
        envPrefix + '~/.open-vgpu/bin/open-vgpu link --daemon' + remoteFlag + ' --token ' + wt;
    }
    if (kind === 'docker') {
      var dockerHubEnv = isCustomOrigin ? (' -e OPEN_VGPU_HUB_URL=' + origin) : '';
      return 'docker run -d --restart unless-stopped --name open-vgpu-agent --gpus all --uts=host -v /var/lib/open-vgpu:/var/lib/open-vgpu -e OPEN_VGPU_STATE_DIR=/var/lib/open-vgpu' +
        dockerHubEnv + ' ghcr.io/nodus-compute/open-vgpu:latest link --watch' + remoteFlag + ' --token ' + wt;
    }
    if (kind === 'k8s') {
      var helmCmd = 'helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --namespace kube-system --set webhook.enabled=true --set fleet.writeToken=' + wt;
      if (isCustomOrigin) {
        helmCmd += ' --set fleet.hubUrl=' + origin;
      }
      return helmCmd;
    }
    return 'curl -fsSL ' + origin + '/install.sh | sh && ' +
      envPrefix + 'open-vgpu link --daemon' + remoteFlag + ' --token ' + wt;
  }

  function renderEnrollmentPanel() {
    var tabs = ['linux', 'cli', 'docker', 'k8s'];
    for (var i = 0; i < tabs.length; i++) {
      var btn = byId('enroll-tab-' + tabs[i]);
      if (btn) {
        btn.className = tabs[i] === activeEnrollTab ? 'btn btn-xs btn-primary' : 'btn btn-xs';
      }
    }
    if (byId('enroll-code-lang')) {
      byId('enroll-code-lang').textContent = activeEnrollTab === 'k8s' ? 'Helm' : (activeEnrollTab === 'docker' ? 'Docker' : 'Shell');
    }
    renderCodeSnippet(byId('enroll-code-well'), byId('enroll-code-lint'), buildEnrollCommand(activeEnrollTab), 'sh');
    renderCodeSnippet(byId('empty-install-snippet'), byId('empty-install-lint'), buildEnrollCommand('linux'), 'sh');

    var ws = findActiveWorkspace(fleetKey, fleetData && fleetData.fleet_id);
    if (byId('link-cli-snippet')) {
      var linkCliStr = (ws && ws.enroll_token && !(fleetData && fleetData.is_demo))
        ? buildEnrollCommand('cli')
        : 'python3 -m venv ~/.open-vgpu && ~/.open-vgpu/bin/pip install -U open-vgpu && ~/.open-vgpu/bin/open-vgpu link --daemon';
      renderCodeSnippet(byId('link-cli-snippet'), null, linkCliStr, 'sh');
    }
    var origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : DEFAULT_HUB_ORIGIN;
    var vk = (ws && ws.view_key) ? ws.view_key : (fleetKey.indexOf('ovgpu_vk_') === 0 ? fleetKey : '');
    var op = (ws && ws.operator_key) ? ws.operator_key : (fleetKey.indexOf('ovgpu_op_') === 0 ? fleetKey : '');
    var wt = (ws && ws.enroll_token) ? ws.enroll_token : '';

    byId('share-view-url-input').value = vk ? (origin + '/fleet#key=' + vk) : 'Create a live fleet for share link';
    byId('operator-key-display').value = op || (fleetData.is_demo ? 'ovgpu_op_sample_preview_mode' : '');
    if (byId('enroll-token-display')) {
      byId('enroll-token-display').value = wt || (fleetData.is_demo ? 'ovgpu_wt_sample_preview_mode' : '');
    }
    if (byId('rotate-enroll-token-btn')) {
      byId('rotate-enroll-token-btn').disabled = !isOperatorCapable() || Boolean(fleetData && fleetData.is_demo);
    }
    byId('settings-fleet-name').value = (fleetData && fleetData.name) ? fleetData.name : '';
    byId('settings-default-policy').value = (fleetData && fleetData.default_policy) ? fleetData.default_policy : 'binpack';
    byId('save-settings-btn').disabled = !isOperatorCapable();
    byId('enroll-seed-test-btn').disabled = !isOperatorCapable();
  }

  function apiFetch(path, method, payload) {
    var headers = { 'Accept': 'application/json' };
    if (fleetKey) headers['Authorization'] = 'Bearer ' + fleetKey;
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: method || 'GET',
      headers: headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined
    });
  }

  function mintEnrollToken(isManualRotate) {
    if (!fleetKey || !fleetData || fleetData.is_demo || !isOperatorCapable()) return;
    var fid = fleetData.fleet_id || '';
    if (!isManualRotate && (enrollMintInFlight[fid] || enrollMintFailed[fid])) return;
    enrollMintInFlight[fid] = true;
    apiFetch('/api/v1/fleet/enroll-token', 'POST', {
      label: isManualRotate ? 'console-rotated' : 'console-auto'
    }).then(function (res) {
      return res.json().then(function (body) { return { ok: res.ok, body: body }; });
    }).then(function (out) {
      enrollMintInFlight[fid] = false;
      if (!out.ok || !out.body || !out.body.ok || !out.body.write_token) {
        enrollMintFailed[fid] = true;
        if (isManualRotate) {
          showToast((out.body && out.body.error) || 'Could not mint node token', 'error');
        }
        renderEnrollmentPanel();
        return;
      }
      delete enrollMintFailed[fid];
      upsertWorkspace({
        fleet_id: fleetData.fleet_id,
        name: fleetData.name,
        auth_key: fleetKey,
        role: fleetData.role || 'operator',
        enroll_token: out.body.write_token
      });
      renderEnrollmentPanel();
      if (isManualRotate) {
        showToast('Minted new node enrollment token.', 'ok');
      }
    }).catch(function () {
      enrollMintInFlight[fid] = false;
      enrollMintFailed[fid] = true;
      if (isManualRotate) {
        showToast('Network error minting node token', 'error');
      }
      renderEnrollmentPanel();
    });
  }

  function createLiveFleet(requestedName, opts) {
    var silentFallback = Boolean(opts && opts.silentFallback);
    var expectedSeq = opts && opts.expectedSeq;
    if (!silentFallback) {
      manualActionSeq += 1;
      setExplicitSampleMode(false);
    }
    var cleanName = String(requestedName || '').trim() || 'Production GPU Fleet';
    fetch('/api/v1/fleet/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ name: cleanName })
    }).then(function (res) {
      return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
    }).then(function (out) {
      if (expectedSeq !== undefined && manualActionSeq !== expectedSeq) return;
      if (!out.ok || !out.body || !out.body.ok) {
        if (!silentFallback) {
          showToast((out.body && out.body.error) || 'Could not create fleet', 'error');
        }
        return;
      }
      var reg = out.body;
      var activeAuthKey = reg.operator_key || reg.view_key;
      upsertWorkspace({
        fleet_id: reg.fleet_id,
        name: reg.name,
        auth_key: activeAuthKey,
        view_key: reg.view_key || '',
        operator_key: reg.operator_key || '',
        enroll_token: reg.write_token || '',
        role: reg.operator_key ? 'operator' : 'view'
      });
      if (!silentFallback) {
        closeModal(byId('connect-modal'));
        showToast('Created live fleet "' + reg.name + '". Copy the enrollment command or send a verification heartbeat.', 'ok');
      }
      startOrResetMode(activeAuthKey);
    }).catch(function () {
      if (!silentFallback) {
        showToast('Network error while creating fleet', 'error');
      }
    });
  }

  function autoProvisionIfNeeded() {
    if (autoProvisionAttempted || fleetKey || isExplicitSampleMode()) return;
    autoProvisionAttempted = true;
    createLiveFleet('default-fleet', { silentFallback: true, expectedSeq: manualActionSeq });
  }

  function seedVerificationNode() {
    if (fleetData && fleetData.is_demo) {
      showToast('Sample fleet already includes 3 preview nodes. Click "Create Live Fleet" to test persistent storage.', 'warn');
      return;
    }
    apiFetch('/api/v1/fleet/test-node', 'POST', {}).then(function (res) {
      return res.json();
    }).then(function (body) {
      if (!body || !body.ok) {
        showToast((body && body.error) || 'Unable to create simulated node', 'error');
        return;
      }
      expandedGpus['verify-h100-node-01::0'] = true;
      showToast('Added simulated test host verify-h100-node-01 (2x H100 80GB). Connect a physical GPU host anytime in Enroll.', 'ok');
      setViewTab('gpus');
      fetchLiveFleet();
    }).catch(function () {
      showToast('Network error while creating simulated node', 'error');
    });
  }

  function removeAllSimulatedNodes() {
    if (!isOperatorCapable()) return;
    var nodes = (fleetData && fleetData.nodes) || [];
    var simNodes = nodes.filter(isSimulatedNode);
    if (simNodes.length === 0) return;
    Promise.all(simNodes.map(function (nd) {
      return apiFetch('/api/v1/fleet/nodes/' + encodeURIComponent(nd.node_id), 'DELETE');
    })).then(function () {
      showToast('Removed simulated test host.', 'ok');
      fetchLiveFleet();
    }).catch(function () {
      showToast('Network error removing simulated host', 'error');
    });
  }

  function updateNodeSchedulable(nodeId, nextState) {
    if (!isOperatorCapable()) {
      showToast('Read-only view key cannot modify nodes. Connect with an operator key.', 'warn');
      return;
    }
    if (fleetData && fleetData.is_demo) {
      var nodes = fleetData.nodes || [];
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].node_id === nodeId) {
          nodes[i].schedulable = nextState;
          fleetData.events.unshift({
            event_id: fleetData.events.length + 1,
            kind: 'node.' + nextState,
            severity: nextState === 'active' ? 'info' : 'warn',
            actor: 'sample',
            subject: nodes[i].hostname,
            detail: 'Scheduling state updated to ' + nextState,
            created_at: Math.floor(Date.now() / 1000)
          });
          break;
        }
      }
      recomputeDemoSummary(fleetData);
      renderFleet();
      showToast('Node ' + nodeId + ' set to ' + nextState + ' (sample preview).', 'ok');
      return;
    }

    apiFetch('/api/v1/fleet/nodes/' + encodeURIComponent(nodeId), 'PATCH', { schedulable: nextState })
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (!body || !body.ok) {
          showToast((body && body.error) || 'Failed to update node', 'error');
          return;
        }
        showToast('Node ' + nodeId + ' marked ' + nextState + '.', 'ok');
        fetchLiveFleet();
      }).catch(function () {
        showToast('Network error updating node', 'error');
      });
  }

  function removeFleetNode(nodeId) {
    if (!isOperatorCapable()) {
      showToast('Read-only view key cannot remove nodes.', 'warn');
      return;
    }
    if (fleetData && fleetData.is_demo) {
      fleetData.nodes = (fleetData.nodes || []).filter(function (n) { return n.node_id !== nodeId; });
      fleetData.events.unshift({
        event_id: fleetData.events.length + 1,
        kind: 'node.removed',
        severity: 'info',
        actor: 'sample',
        subject: nodeId,
        detail: 'Removed node from sample inventory',
        created_at: Math.floor(Date.now() / 1000)
      });
      recomputeDemoSummary(fleetData);
      renderFleet();
      showToast('Removed node ' + nodeId + ' from sample preview.', 'ok');
      return;
    }

    apiFetch('/api/v1/fleet/nodes/' + encodeURIComponent(nodeId), 'DELETE')
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (!body || !body.ok) {
          showToast((body && body.error) || 'Failed to remove node', 'error');
          return;
        }
        showToast('Removed node ' + nodeId + '.', 'ok');
        fetchLiveFleet();
      }).catch(function () {
        showToast('Network error removing node', 'error');
      });
  }

  function releaseWorkload(sliceId, nodeId, gpuIndex, forceClear) {
    if (!isOperatorCapable()) {
      showToast('Read-only view key cannot release slices.', 'warn');
      return;
    }
    if (fleetData && fleetData.is_demo) {
      var nodes = fleetData.nodes || [];
      for (var n = 0; n < nodes.length; n++) {
        if (nodeId && nodes[n].node_id !== nodeId) continue;
        var gpus = nodes[n].gpus || [];
        for (var g = 0; g < gpus.length; g++) {
          if (gpuIndex !== undefined && Number(gpus[g].index) !== Number(gpuIndex)) continue;
          gpus[g].slices = (gpus[g].slices || []).filter(function (s) {
            return (s.slice_id || s.id || s.name) !== sliceId;
          });
        }
      }
      fleetData.events.unshift({
        event_id: fleetData.events.length + 1,
        kind: 'workload.terminated',
        severity: 'info',
        actor: 'sample',
        subject: sliceId,
        detail: 'Released fractional slice reservation',
        created_at: Math.floor(Date.now() / 1000)
      });
      recomputeDemoSummary(fleetData);
      renderFleet();
      showToast('Released slice ' + sliceId + '.', 'ok');
      return;
    }

    var delPath = '/api/v1/fleet/workloads/' + encodeURIComponent(sliceId);
    var qParts = [];
    if (nodeId) qParts.push('node_id=' + encodeURIComponent(nodeId));
    if (forceClear) qParts.push('force=1');
    if (qParts.length > 0) delPath += '?' + qParts.join('&');
    apiFetch(delPath, 'DELETE')
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (!body || !body.ok) {
          showToast((body && body.error) || 'Could not release workload', 'error');
          return;
        }
        showToast(body.pruned_immediately ? ('Cleared slice ' + sliceId + '.') : ('Stop signal queued for ' + sliceId + '.'), 'ok');
        fetchLiveFleet();
      }).catch(function () {
        showToast('Network error releasing workload', 'error');
      });
  }

  function getReferenceGpuSpec() {
    var nodes = (fleetData && fleetData.nodes) || [];
    for (var n = 0; n < nodes.length; n++) {
      var gpus = nodes[n].gpus || [];
      if (gpus.length > 0) {
        var g0 = gpus[0];
        return {
          total_mb: Math.max(4096, Number(g0.allocatable_mb || g0.total_mb || 81920)),
          model: shortGpuModel(g0.name)
        };
      }
    }
    return { total_mb: 81920, model: 'H100 80GB' };
  }

  function syncPolicyInputsFromFleet() {
    if (policyDirty) return;
    var pol = getFleetPolicy();
    var ref = getReferenceGpuSpec();
    var memSlider = byId('policy-mem-slider');
    var smSlider = byId('policy-sm-slider');
    var headSlider = byId('policy-headroom-slider');
    var maxSlSlider = byId('policy-max-slices-slider');
    var sel = byId('policy-default-select');
    var enfBox = byId('policy-enforce-sm-checkbox');

    if (sel) sel.value = pol.default_policy;
    if (memSlider) {
      memSlider.max = String(Math.max(24576, ref.total_mb));
      memSlider.value = String(Math.min(Number(memSlider.max), Math.max(2048, pol.default_mem_mb)));
    }
    if (smSlider) smSlider.value = String(Math.min(100, Math.max(10, pol.default_sm_pct)));
    if (headSlider) headSlider.value = String(Math.min(16384, Math.max(0, pol.headroom_mb)));
    if (maxSlSlider) maxSlSlider.value = String(Math.min(16, Math.max(1, pol.max_slices_per_gpu)));
    if (enfBox) enfBox.checked = pol.enforce_sm_cap;
    if (byId('save-policy-btn')) byId('save-policy-btn').disabled = !isOperatorCapable();
    updatePolicyPreviewLive();
  }

  function buildPolicyOrchestratorCode(kind, cfg) {
    var memMb = cfg.memMb;
    var smPct = cfg.smPct;
    var policy = cfg.policy;
    var memGib = Math.max(1, Math.round(memMb / 1024));
    var gpuFrac = Math.max(0.1, Math.min(1, Math.round((1 / Math.max(1, cfg.packCount)) * 100) / 100));

    if (kind === 'skypilot') {
      return [
        '# SkyPilot automated fractional packing task',
        'name: open-vgpu-auto-slice',
        'resources:',
        '  accelerators: H100:' + gpuFrac,
        'run: |',
        '  open-vgpu run -g 0 -m ' + memGib + 'g --sm ' + smPct + '% -- python3 serve.py'
      ].join('\\n');
    }
    if (kind === 'docker') {
      return [
        '# Docker & vLLM (cuMemGetInfo reports exact ' + memGib + ' GiB slice)',
        'docker run --rm --gpus all \\\\',
        '  -v /usr/local/lib/libopenvgpu.so:/usr/local/lib/libopenvgpu.so:ro \\\\',
        '  -e LD_PRELOAD=/usr/local/lib/libopenvgpu.so \\\\',
        '  -e CUDA_DEVICE_MEMORY_LIMIT_0=' + memGib + 'g \\\\',
        '  -e CUDA_DEVICE_SM_LIMIT=' + smPct + ' \\\\',
        '  vllm/vllm-openai:latest --model Qwen/Qwen3-8B'
      ].join('\\n');
    }
    if (kind === 'cli') {
      return [
        '# Synced hosts inherit ' + memGib + ' GiB / ' + smPct + '% SM automatically without flags',
        'open-vgpu run -- python3 serve.py',
        '',
        '# Or override explicitly per job',
        'open-vgpu run -g 0 -m ' + memGib + 'g --sm ' + smPct + '% -- python3 serve.py'
      ].join('\\n');
    }
    var lines = [
      '# MutatingWebhook injects fleet defaults (' + memGib + ' GiB / ' + smPct + '% SM) when omitted',
      'apiVersion: v1',
      'kind: Pod',
      'metadata:',
      '  name: inference-worker'
    ];
    if (policy === 'binpack' || policy === 'spread') {
      lines.push('  annotations:');
      lines.push('    open-vgpu.ai/scheduler-policy: "' + policy + '"');
    }
    lines.push(
      'spec:',
      '  containers:',
      '    - name: worker',
      '      image: vllm/vllm-openai:latest',
      '      resources:',
      '        limits:',
      '          open-vgpu.ai/gpu: "1"',
      '          open-vgpu.ai/gpumem: "' + memMb + '"',
      '          open-vgpu.ai/gpucores: "' + smPct + '"'
    );
    return lines.join('\\n');
  }

  function updatePolicyPreviewLive() {
    var memSlider = byId('policy-mem-slider');
    var smSlider = byId('policy-sm-slider');
    var headSlider = byId('policy-headroom-slider');
    var maxSlSlider = byId('policy-max-slices-slider');
    var sel = byId('policy-default-select');
    var enfBox = byId('policy-enforce-sm-checkbox');
    if (!memSlider || !smSlider) return;

    syncRangeProgress(memSlider);
    syncRangeProgress(smSlider);
    syncRangeProgress(headSlider);
    syncRangeProgress(maxSlSlider);

    var memMb = Number(memSlider.value || 12288);
    var smPct = Number(smSlider.value || 50);
    var headMb = Number((headSlider && headSlider.value) || 0);
    var maxSlices = Number((maxSlSlider && maxSlSlider.value) || 8);
    var policy = (sel && sel.value) || 'binpack';
    var enforceSm = enfBox ? Boolean(enfBox.checked) : true;

    if (byId('policy-mem-val')) byId('policy-mem-val').textContent = fmtGibShort(memMb);
    if (byId('policy-sm-val')) byId('policy-sm-val').textContent = smPct + '%';
    if (byId('policy-headroom-val')) byId('policy-headroom-val').textContent = fmtGibShort(headMb);
    if (byId('policy-max-slices-val')) byId('policy-max-slices-val').textContent = String(maxSlices);

    var ref = getReferenceGpuSpec();
    var effectiveTotalMb = policy === 'vmm-balloon' ? Math.round(ref.total_mb * 1.35) : Math.max(1024, ref.total_mb - headMb);
    var fitByVram = Math.max(0, Math.floor(effectiveTotalMb / Math.max(1024, memMb)));
    var fitBySm = (enforceSm && policy !== 'green-context' && policy !== 'vmm-balloon')
      ? Math.max(0, Math.floor(100 / Math.max(5, smPct)))
      : maxSlices;
    var packCount = Math.max(1, Math.min(maxSlices, fitByVram, fitBySm));
    if (memMb > effectiveTotalMb) packCount = 0;

    if (byId('policy-gpu-title')) {
      byId('policy-gpu-title').textContent = ref.model + ' · ' + fmtGibShort(ref.total_mb);
    }
    if (byId('policy-pack-badge')) {
      byId('policy-pack-badge').textContent = packCount + '.0× / GPU';
    }

    var vBar = byId('policy-vram-bar');
    if (vBar) {
      clearChildren(vBar);
      var denomMb = Math.max(ref.total_mb, packCount * memMb + headMb);
      for (var i = 0; i < packCount; i++) {
        var seg = el('div', 'live-gpu-seg');
        seg.style.width = ((memMb / denomMb) * 100).toFixed(2) + '%';
        seg.style.background = SEG_COLORS[i % SEG_COLORS.length];
        seg.title = 'Auto-slice ' + (i + 1) + ' · ' + fmtGibShort(memMb);
        vBar.appendChild(seg);
      }
      if (headMb > 0) {
        var hSeg = el('div', 'live-gpu-seg live-gpu-seg-headroom');
        hSeg.style.width = ((headMb / denomMb) * 100).toFixed(2) + '%';
        hSeg.title = 'CUDA headroom · ' + fmtGibShort(headMb);
        vBar.appendChild(hSeg);
      }
    }

    var usedAutoMb = packCount * memMb;
    var freeAutoMb = Math.max(0, ref.total_mb - headMb - usedAutoMb);
    if (byId('policy-vram-caption')) {
      byId('policy-vram-caption').textContent = packCount > 0
        ? (packCount + ' × ' + fmtGibShort(memMb) + (headMb > 0 ? (' + ' + fmtGibShort(headMb) + ' guard') : '') + ' · ' + fmtGibShort(freeAutoMb) + ' free')
        : 'Slice exceeds allocatable GPU VRAM';
    }

    var smBar = byId('policy-sm-bar');
    var totalAutoSm = packCount * smPct;
    var smDenom = Math.max(100, totalAutoSm);
    if (smBar) {
      clearChildren(smBar);
      for (var s = 0; s < packCount; s++) {
        var sSeg = el('div', 'live-gpu-seg');
        sSeg.style.width = ((smPct / smDenom) * 100).toFixed(2) + '%';
        sSeg.style.background = SEG_COLORS[s % SEG_COLORS.length];
        smBar.appendChild(sSeg);
      }
    }
    if (byId('policy-sm-caption')) {
      byId('policy-sm-caption').textContent = packCount + ' × ' + smPct + '% = ' + totalAutoSm + '% SM' + (enforceSm ? ' (100% cap)' : ' (shared)');
    }

    var pTabs = ['k8s', 'skypilot', 'docker', 'cli'];
    for (var t = 0; t < pTabs.length; t++) {
      var tb = byId('policy-tab-' + pTabs[t]);
      if (tb) tb.className = pTabs[t] === activePolicyCodeTab ? 'btn btn-xs btn-primary' : 'btn btn-xs';
    }
    var langType = (activePolicyCodeTab === 'k8s' || activePolicyCodeTab === 'skypilot') ? 'yaml' : 'sh';
    if (byId('policy-code-lang')) {
      byId('policy-code-lang').textContent = langType === 'yaml' ? 'YAML' : 'Shell';
    }
    var snippet = buildPolicyOrchestratorCode(activePolicyCodeTab, {
      memMb: memMb,
      smPct: smPct,
      policy: policy,
      packCount: packCount
    });
    renderCodeSnippet(byId('policy-code-well'), byId('policy-code-lint'), snippet, langType);
  }

  function resolveLauncherTargetContext(targetVal) {
    var nodes = (fleetData && fleetData.nodes) || [];
    var pol = getFleetPolicy();
    var parts = String(targetVal || '::0').split('::');
    var nodeId = parts[0] || '';
    var gpuIdx = Number(parts[1] || 0);

    if (nodeId) {
      for (var n = 0; n < nodes.length; n++) {
        if (nodes[n].node_id === nodeId) {
          var gpus = nodes[n].gpus || [];
          for (var g = 0; g < gpus.length; g++) {
            if (Number(gpus[g].index) === gpuIdx) {
              return { node: nodes[n], gpu: gpus[g], isAuto: false, policy: pol };
            }
          }
        }
      }
    }

    var best = null;
    for (var i = 0; i < nodes.length; i++) {
      var nd = nodes[i];
      if (nd.schedulable && nd.schedulable !== 'active') continue;
      if (nd.online === false && !isSimulatedNode(nd)) continue;
      var mode = getNodeExecMode(nd);
      if (mode === 'k8s' || mode === 'telemetry_only') continue;
      var ng = nd.gpus || [];
      for (var j = 0; j < ng.length; j++) {
        if (ng[j].healthy === false) continue;
        var fMb = Number(ng[j].free_mb || 0);
        if (!best || fMb > best.freeMb) {
          best = { node: nd, gpu: ng[j], freeMb: fMb, isAuto: true, policy: pol };
        }
      }
    }
    return best || { node: null, gpu: null, isAuto: true, policy: pol };
  }

  function populateLauncherTargets(preselectKey) {
    var sel = byId('launcher-target-select');
    if (!sel) return;
    clearChildren(sel);

    var pol = getFleetPolicy();
    var nodes = (fleetData && fleetData.nodes) || [];
    var maxFleetAllocMb = 0;
    var maxFleetFreeMb = 0;
    for (var p = 0; p < nodes.length; p++) {
      var pGpus = nodes[p].gpus || [];
      for (var pg = 0; pg < pGpus.length; pg++) {
        var pgAlloc = Number(pGpus[pg].allocatable_mb || pGpus[pg].total_mb || 0);
        var pgFree = Number(pGpus[pg].free_mb || 0);
        if (pgAlloc > maxFleetAllocMb) maxFleetAllocMb = pgAlloc;
        if ((!nodes[p].schedulable || nodes[p].schedulable === 'active') && (nodes[p].online !== false || isSimulatedNode(nodes[p])) && pgFree > maxFleetFreeMb) {
          maxFleetFreeMb = pgFree;
        }
      }
    }

    var queueOpt = el('option', '', 'Next available GPU (' + pol.default_policy + ')');
    queueOpt.value = '::0';
    queueOpt.setAttribute('data-max-mb', String(maxFleetAllocMb || 81920));
    queueOpt.setAttribute('data-free-mb', String(maxFleetFreeMb || maxFleetAllocMb || 81920));
    if (!preselectKey) queueOpt.selected = true;
    sel.appendChild(queueOpt);

    var matchedPreselect = false;
    for (var n = 0; n < nodes.length; n++) {
      var nd = nodes[n];
      var mode = getNodeExecMode(nd);
      var modeTag = mode === 'simulated' ? ' · Simulated' : (mode === 'k8s' ? ' · K8s YAML' : (mode === 'telemetry_only' ? ' · Telemetry' : ''));
      var gpus = nd.gpus || [];
      for (var g = 0; g < gpus.length; g++) {
        var gpu = gpus[g];
        var key = nd.node_id + '::' + gpu.index;
        var schedNote = (nd.schedulable && nd.schedulable !== 'active') ? ' [' + nd.schedulable + ']' : '';
        var label = shortHost(nd.hostname) + ' / GPU ' + gpu.index + ' · ' + shortGpuModel(gpu.name) + ' · ' + fmtGibShort(gpu.free_mb) + ' free' + modeTag + schedNote;
        var opt = el('option', '', label);
        opt.value = key;
        opt.setAttribute('data-max-mb', String(gpu.allocatable_mb || gpu.total_mb || 81920));
        opt.setAttribute('data-free-mb', String(gpu.free_mb || 24576));
        if (preselectKey && preselectKey === key) {
          opt.selected = true;
          matchedPreselect = true;
        }
        sel.appendChild(opt);
      }
    }
    sel.value = matchedPreselect ? preselectKey : '::0';

    if (byId('launcher-mem-slider')) {
      byId('launcher-mem-slider').value = String(pol.default_mem_mb || 12288);
    }
    if (byId('launcher-sm-slider')) {
      byId('launcher-sm-slider').value = String(pol.default_sm_pct || 50);
    }
    if (byId('launcher-policy-select') && pol.default_policy) {
      byId('launcher-policy-select').value = pol.default_policy;
    }

    syncLauncherSliderBounds();
    updateLauncherCode();
  }

  function syncLauncherSliderBounds() {
    var sel = byId('launcher-target-select');
    var memSlider = byId('launcher-mem-slider');
    if (!sel || !memSlider) return;
    var ctx = resolveLauncherTargetContext(sel.value);
    var policy = byId('launcher-policy-select').value;
    var maxMb = (ctx.gpu && Number(ctx.gpu.allocatable_mb || ctx.gpu.total_mb)) || 81920;
    var capMb = policy === 'vmm-balloon' ? Math.round(maxMb * 1.35) : Math.max(2048, maxMb);
    memSlider.max = String(Math.max(2048, capMb));
    if (Number(memSlider.value) > capMb) {
      memSlider.value = String(Math.max(1024, Math.floor(capMb / 1024) * 1024));
    }
  }

  function updateLauncherCode() {
    var sel = byId('launcher-target-select');
    var targetVal = (sel && sel.value) || '::0';
    var parts = targetVal.split('::');
    var gpuIdx = Number(parts[1] || 0);
    var memSlider = byId('launcher-mem-slider');
    var smSlider = byId('launcher-sm-slider');
    syncRangeProgress(memSlider);
    syncRangeProgress(smSlider);

    var memMb = Number((memSlider && memSlider.value) || 12288);
    var smPct = Number((smSlider && smSlider.value) || 50);
    var name = (byId('launcher-name-input').value || 'vllm-worker').trim().replace(/[^A-Za-z0-9._-]/g, '-');
    var policy = byId('launcher-policy-select').value || 'hard_cap';
    var cmd = (byId('launcher-cmd-input').value || 'python3 serve.py').trim();

    var memFlag = (memMb % 1024 === 0) ? (memMb / 1024) + 'g' : memMb + 'm';
    byId('launcher-mem-label').textContent = fmtGibShort(memMb);
    byId('launcher-sm-label').textContent = smPct + '%';

    var cliCode = 'open-vgpu run -g ' + gpuIdx + ' -m ' + memFlag + ' --sm ' + smPct + '% -- ' + cmd;
    renderCodeSnippet(byId('launcher-cli-code'), byId('launcher-cli-lint'), cliCode, 'sh');

    var k8sLines = [
      'apiVersion: v1',
      'kind: Pod',
      'metadata:',
      '  name: ' + name.toLowerCase()
    ];
    if (policy === 'binpack' || policy === 'spread') {
      k8sLines.push('  annotations:');
      k8sLines.push('    open-vgpu.ai/scheduler-policy: "' + policy + '"');
    }
    k8sLines.push(
      'spec:',
      '  containers:',
      '    - name: workload',
      '      image: nvcr.io/nvidia/pytorch:25.01-py3',
      '      command: ["sh", "-lc", ' + JSON.stringify(cmd) + ']',
      '      resources:',
      '        limits:',
      '          open-vgpu.ai/gpu: "1"',
      '          open-vgpu.ai/gpumem: "' + memMb + '"',
      '          open-vgpu.ai/gpucores: "' + smPct + '"'
    );
    renderCodeSnippet(byId('launcher-k8s-code'), byId('launcher-k8s-lint'), k8sLines.join('\\n'), 'yaml');

    // Live 60fps Target-GPU VRAM & SM Bar Preview
    var ctx = resolveLauncherTargetContext(targetVal);
    var fleetPol = ctx.policy;
    var gpu = ctx.gpu;
    var nd = ctx.node;
    var totalMb = gpu ? Math.max(1024, Number(gpu.allocatable_mb || gpu.total_mb || 81920)) : 81920;
    var slices = (gpu && gpu.slices) || [];
    var existingMb = 0;
    var existingSm = 0;
    for (var i = 0; i < slices.length; i++) {
      existingMb += Number(slices[i].reserved_mb || slices[i].mem_limit_mb || 0);
      existingSm += Number(slices[i].compute_pct || 0);
    }
    if (gpu && Number(gpu.reserved_mb || 0) > existingMb) existingMb = Number(gpu.reserved_mb || 0);
    if (gpu && Number(gpu.compute_reserved_pct || 0) > existingSm) existingSm = Number(gpu.compute_reserved_pct || 0);

    var headMb = policy === 'vmm-balloon' ? 0 : Number(fleetPol.headroom_mb || 0);
    var maxAllowedMb = policy === 'vmm-balloon' ? Math.round(totalMb * 1.35) : Math.max(0, totalMb - headMb);
    var vramOver = gpu ? (existingMb + memMb > maxAllowedMb) : false;
    var smEnforced = fleetPol.enforce_sm_cap && policy !== 'green-context' && policy !== 'vmm-balloon';
    var smOver = gpu ? (smEnforced && (existingSm + smPct > 100)) : false;
    var countOver = gpu ? (slices.length >= Number(fleetPol.max_slices_per_gpu || 8)) : false;

    var vBar = byId('launcher-vram-bar');
    if (vBar) {
      clearChildren(vBar);
      var vDenom = Math.max(totalMb, existingMb + memMb + headMb);
      for (var s = 0; s < slices.length; s++) {
        var sMb = Number(slices[s].reserved_mb || slices[s].mem_limit_mb || 0);
        var seg = el('div', 'live-gpu-seg');
        seg.style.width = ((sMb / vDenom) * 100).toFixed(2) + '%';
        seg.style.background = SEG_COLORS[s % SEG_COLORS.length];
        seg.title = (slices[s].name || slices[s].slice_id) + ' · ' + fmtGibShort(sMb);
        vBar.appendChild(seg);
      }
      var propSeg = el('div', vramOver ? 'live-gpu-seg live-gpu-seg-over' : 'live-gpu-seg live-gpu-seg-proposed');
      propSeg.style.width = ((memMb / vDenom) * 100).toFixed(2) + '%';
      propSeg.title = 'Proposed slice · ' + fmtGibShort(memMb);
      vBar.appendChild(propSeg);
      if (headMb > 0) {
        var hSeg = el('div', 'live-gpu-seg live-gpu-seg-headroom');
        hSeg.style.width = ((headMb / vDenom) * 100).toFixed(2) + '%';
        hSeg.title = 'CUDA headroom · ' + fmtGibShort(headMb);
        vBar.appendChild(hSeg);
      }
    }

    var remFreeMb = Math.max(0, maxAllowedMb - existingMb - memMb);
    if (byId('launcher-vram-summary')) {
      byId('launcher-vram-summary').textContent = existingMb > 0
        ? (fmtGibShort(existingMb) + ' + ' + fmtGibShort(memMb) + ' / ' + fmtGibShort(totalMb) + ' (' + fmtGibShort(remFreeMb) + ' left)')
        : (fmtGibShort(memMb) + ' / ' + fmtGibShort(totalMb) + ' (' + fmtGibShort(remFreeMb) + ' left)');
    }

    var smBar = byId('launcher-sm-bar');
    if (smBar) {
      clearChildren(smBar);
      var smDenom = Math.max(100, existingSm + smPct);
      if (existingSm > 0) {
        var exSmSeg = el('div', 'live-gpu-seg');
        exSmSeg.style.width = ((existingSm / smDenom) * 100).toFixed(2) + '%';
        exSmSeg.style.background = '#211c29';
        smBar.appendChild(exSmSeg);
      }
      var propSmSeg = el('div', smOver ? 'live-gpu-seg live-gpu-seg-over' : 'live-gpu-seg live-gpu-seg-proposed');
      propSmSeg.style.width = ((smPct / smDenom) * 100).toFixed(2) + '%';
      smBar.appendChild(propSmSeg);
    }
    if (byId('launcher-sm-summary')) {
      byId('launcher-sm-summary').textContent = (existingSm > 0 ? (existingSm + '% + ' + smPct + '%') : (smPct + '%')) + ' / 100% SM';
    }

    var hintEl = byId('launcher-exec-hint');
    var yamlDetails = byId('launcher-yaml-disclosure');
    var blockReason = '';
    var warnKind = 'info';

    if (nd && !ctx.isAuto && !(fleetData && fleetData.is_demo)) {
      var execMode = getNodeExecMode(nd);
      if (execMode === 'k8s') {
        blockReason = 'Kubernetes node · Apply the Pod YAML below instead of remote shell launch';
        warnKind = 'warn';
        if (yamlDetails) yamlDetails.open = true;
      } else if (execMode === 'telemetry_only') {
        blockReason = 'Host linked telemetry-only · Copy CLI below or re-link host with --allow-remote-exec';
        warnKind = 'warn';
        if (yamlDetails) yamlDetails.open = true;
      } else if (nd.online === false && !isSimulatedNode(nd)) {
        blockReason = 'Host is offline (last heartbeat > 180s ago)';
        warnKind = 'error';
      }
    }
    if (!blockReason && countOver) {
      blockReason = 'GPU reached policy cap (' + fleetPol.max_slices_per_gpu + ' slices / GPU)';
      warnKind = 'error';
    } else if (!blockReason && vramOver) {
      blockReason = 'Exceeds available VRAM (' + fmtGibShort(Math.max(0, maxAllowedMb - existingMb)) + ' free)';
      warnKind = 'error';
    } else if (!blockReason && smOver) {
      blockReason = 'Exceeds 100% SM cap (' + Math.max(0, 100 - existingSm) + '% SM free)';
      warnKind = 'error';
    }

    if (hintEl) {
      if (blockReason) {
        hintEl.textContent = blockReason;
        hintEl.setAttribute('data-kind', warnKind);
        hintEl.hidden = false;
      } else if (nd && isSimulatedNode(nd)) {
        hintEl.textContent = 'Simulated test host · Slice updates control-plane state without running a physical process';
        hintEl.setAttribute('data-kind', 'warn');
        hintEl.hidden = false;
      } else {
        hintEl.hidden = true;
      }
    }

    var submitBtn = byId('submit-slice-btn');
    if (submitBtn) {
      submitBtn.disabled = !isOperatorCapable() || Boolean(blockReason);
      submitBtn.textContent = (nd && isSimulatedNode(nd)) ? 'Simulate Slice' : 'Schedule';
    }
  }

  function openSliceLauncher(nodeId, gpuIdx) {
    var key = nodeId !== undefined && gpuIdx !== undefined ? (nodeId + '::' + gpuIdx) : '';
    populateLauncherTargets(key);
    openModal(byId('launcher-modal'));
  }

  function buildSiliconBar(gpu) {
    var wrap = el('div', 'vram-inline');
    var totalMb = Math.max(1, Number(gpu.allocatable_mb || gpu.total_mb || 1));
    var reservedMb = Number(gpu.reserved_mb || 0);
    var slices = gpu.slices || [];

    var bar = el('div', 'vram-track silicon-bar');
    for (var i = 0; i < slices.length; i++) {
      var sl = slices[i];
      var sMb = Number(sl.reserved_mb || sl.mem_limit_mb || 0);
      var wPct = Math.max(2, Math.min(100, (sMb / totalMb) * 100));
      var seg = el('div', 'vram-seg silicon-seg');
      seg.style.width = wPct.toFixed(2) + '%';
      seg.style.background = SEG_COLORS[i % SEG_COLORS.length];
      seg.setAttribute('title', (sl.name || sl.slice_id) + ' · ' + fmtGibShort(sMb));
      bar.appendChild(seg);
    }
    wrap.appendChild(bar);
    wrap.appendChild(el('span', 'vram-ratio', fmtGibShort(reservedMb) + ' / ' + fmtGibShort(totalMb)));
    return wrap;
  }

  function makeStatusChip(online, schedulable, healthy, isSim) {
    if (healthy === false) return el('span', 'chip chip-crit', 'Fault');
    if (schedulable === 'cordoned') return el('span', 'chip chip-warn', 'Cordoned');
    if (schedulable === 'draining') return el('span', 'chip chip-warn', 'Draining');
    if (isSim) return el('span', 'chip chip-warn', 'Simulated');
    if (!online) return el('span', 'chip chip-crit', 'Offline');
    return el('span', 'chip chip-ok', 'Online');
  }

  function renderFleet() {
    if (!fleetData) return;
    var sum = fleetData.summary || {};
    var nodes = fleetData.nodes || [];
    var events = fleetData.events || [];
    var isDemo = Boolean(fleetData.is_demo);

    renderWorkspaceSelect();

    byId('fleet-title').textContent = fleetData.name || 'GPU Fleet';
    var badge = byId('cluster-mode-badge');
    if (isDemo) {
      badge.className = 'chip';
      badge.textContent = 'Preview';
      if (byId('sample-bar-badge')) byId('sample-bar-badge').textContent = 'Sample Fleet';
    } else {
      var opMode = isOperatorCapable();
      badge.className = opMode ? 'chip chip-ok' : 'chip';
      badge.textContent = opMode ? 'Live' : 'Read-only';
    }

    byId('sample-onboarding-bar').hidden = !isDemo;
    var simCount = nodes.filter(isSimulatedNode).length;
    var realCount = nodes.length - simCount;
    if (byId('simulated-fleet-bar')) {
      byId('simulated-fleet-bar').hidden = isDemo || simCount === 0;
      if (simCount > 0 && byId('simulated-fleet-text')) {
        byId('simulated-fleet-text').textContent = realCount === 0
          ? 'Simulated verification host active · No physical GPU daemon connected yet'
          : (simCount + ' simulated host active alongside ' + realCount + ' real GPU ' + (realCount === 1 ? 'host' : 'hosts'));
      }
    }
    byId('empty-fleet-quickstart').hidden = isDemo || nodes.length > 0;
    byId('disconnect-key-btn').hidden = isDemo;
    if (byId('connect-modal-footer')) byId('connect-modal-footer').hidden = isDemo;
    byId('copy-share-link-btn').hidden = isDemo;

    // 4 KPI Cards + 13-Bar Canonical Nodus Vertical Tick Utilization Meters
    var totalVramMb = Number(sum.total_vram_mb || 0);
    var reservedVramMb = Number(sum.reserved_vram_mb || 0);
    byId('m-vram').textContent = fmtGibShort(reservedVramMb) + ' / ' + fmtGibShort(totalVramMb);
    var vramTicks = totalVramMb > 0 ? Math.round((reservedVramMb / totalVramMb) * 13) : 0;
    renderKpiTicks('ticks-vram', vramTicks, '#654a7d');

    var physGpus = Number(sum.physical_gpus || 0);
    var healthyGpus = Number(sum.healthy_gpus !== undefined ? sum.healthy_gpus : physGpus);
    byId('m-gpus').textContent = String(physGpus);
    var gpuTicks = physGpus > 0 ? Math.round((healthyGpus / physGpus) * 13) : 0;
    renderKpiTicks('ticks-gpus', gpuTicks, '#211c29');

    var actSlices = Number(sum.active_slices || 0);
    var densityVal = Number(sum.packing_ratio || 0);
    byId('m-slices').textContent = String(actSlices);
    byId('m-density').textContent = densityVal.toFixed(2) + '×';
    var sliceTicks = actSlices > 0 ? Math.min(13, Math.max(2, Math.round((densityVal / 4.5) * 13))) : 0;
    renderKpiTicks('ticks-slices', sliceTicks, '#654a7d');

    var nodesTotal = Number(sum.nodes_total || 0);
    var nodesOnline = Number(sum.nodes_online || 0);
    var nodesCordoned = Number(sum.nodes_cordoned || 0);
    byId('m-nodes').textContent = nodesOnline + ' / ' + nodesTotal;
    var nodesHealthy = nodesOnline > 0 && nodesCordoned === 0 && nodesOnline >= nodesTotal;
    var nodesTickColor = (nodesCordoned > 0 || (nodesTotal > 0 && nodesOnline < nodesTotal)) ? '#b45309' : '#1f6f43';
    var nodesDot = byId('m-nodes-dot');
    if (nodesDot) {
      nodesDot.style.background = nodesOnline > 0 ? (nodesHealthy ? '#1f6f43' : '#b45309') : '#8f8699';
    }
    var nodeTicks = nodesTotal > 0 ? Math.round((nodesOnline / nodesTotal) * 13) : 0;
    renderKpiTicks('ticks-nodes', nodeTicks, nodesTickColor);

    byId('tab-count-gpus').textContent = String(physGpus);
    byId('tab-count-slices').textContent = String(actSlices);
    byId('tab-count-nodes').textContent = String(nodes.length);
    byId('tab-count-events').textContent = String(events.length);
    if (byId('nav-count-gpus')) byId('nav-count-gpus').textContent = String(physGpus);
    if (byId('nav-count-slices')) byId('nav-count-slices').textContent = String(actSlices);
    if (byId('nav-count-nodes')) byId('nav-count-nodes').textContent = String(nodes.length);
    if (byId('nav-count-events')) byId('nav-count-events').textContent = String(events.length);

    var poolCounts = {};
    var poolOrder = [];
    for (var n = 0; n < nodes.length; n++) {
      var ng = nodes[n].gpus || [];
      for (var g = 0; g < ng.length; g++) {
        var model = shortGpuModel(ng[g].name);
        if (!poolCounts[model]) {
          poolCounts[model] = 0;
          poolOrder.push(model);
        }
        poolCounts[model] += 1;
      }
    }
    var poolStrip = byId('gpu-pool-strip');
    clearChildren(poolStrip);
    poolOrder.forEach(function (modelName) {
      var pill = el('button', 'pool-pill');
      pill.type = 'button';
      pill.setAttribute('data-active', activePoolModel === modelName ? 'true' : 'false');
      pill.appendChild(el('strong', '', modelName));
      pill.appendChild(el('span', 'pool-count', String(poolCounts[modelName])));
      pill.addEventListener('click', function () {
        activePoolModel = activePoolModel === modelName ? 'all' : modelName;
        renderFleet();
      });
      poolStrip.appendChild(pill);
    });
    if (byId('reset-pool-filter-btn')) {
      byId('reset-pool-filter-btn').hidden = activePoolModel === 'all';
    }

    var hostSel = byId('table-node-filter');
    var prevHost = hostSel ? hostSel.value : 'all';
    if (hostSel) {
      clearChildren(hostSel);
      var optAll = el('option', '', 'All Hosts');
      optAll.value = 'all';
      hostSel.appendChild(optAll);
      for (var h = 0; h < nodes.length; h++) {
        var ho = el('option', '', shortHost(nodes[h].hostname));
        ho.value = nodes[h].node_id;
        if (nodes[h].node_id === prevHost) ho.selected = true;
        hostSel.appendChild(ho);
      }
    }

    var searchQ = ((byId('fleet-search') && byId('fleet-search').value) || '').toLowerCase().trim();
    var availFilter = (byId('node-filter') && byId('node-filter').value) || 'all';
    var hostFilter = (hostSel && hostSel.value) || 'all';

    // 1. Expandable GPUs & Nested Per-Slice Rows (6 single-line columns)
    var gpusTbody = byId('gpus-tbody');
    clearChildren(gpusTbody);
    var renderedGpuRows = 0;
    var flatSlices = [];

    nodes.forEach(function (nd) {
      var gpus = nd.gpus || [];
      gpus.forEach(function (gpu) {
        var slices = gpu.slices || [];
        var modelShort = shortGpuModel(gpu.name);
        for (var s = 0; s < slices.length; s++) {
          flatSlices.push({ node: nd, gpu: gpu, slice: slices[s], color: SEG_COLORS[s % SEG_COLORS.length] });
        }

        if (hostFilter !== 'all' && nd.node_id !== hostFilter) return;
        if (activePoolModel !== 'all' && modelShort !== activePoolModel) return;
        if (availFilter === 'online' && !nd.online) return;
        if (availFilter === 'free' && Number(gpu.free_mb || 0) < 4096) return;
        var allocMb = Math.max(1, Number(gpu.allocatable_mb || gpu.total_mb || 1));
        var loadRatio = Number(gpu.reserved_mb || 0) / allocMb;
        if (availFilter === 'pressure' && loadRatio < 0.8) return;

        var blob = (nd.hostname + ' ' + nd.node_id + ' ' + gpu.name + ' ' + gpu.uuid + ' gpu ' + gpu.index + ' ' +
          slices.map(function (sl) { return (sl.name || '') + ' ' + (sl.owner || ''); }).join(' ')).toLowerCase();
        if (searchQ && blob.indexOf(searchQ) === -1) return;

        renderedGpuRows += 1;
        var rowKey = nd.node_id + '::' + gpu.index;
        var isExpanded = Boolean(expandedGpus[rowKey]);

        var tr = el('tr', 'gpu-parent-row');
        tr.tabIndex = 0;
        tr.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
        tr.addEventListener('click', function () {
          expandedGpus[rowKey] = !expandedGpus[rowKey];
          renderFleet();
        });
        tr.addEventListener('keydown', function (ev) {
          if (ev.target !== tr) return;
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            expandedGpus[rowKey] = !expandedGpus[rowKey];
            renderFleet();
          }
        });

        var tdGpu = el('td');
        tdGpu.setAttribute('data-label', 'GPU');
        var primaryLine = el('div', 'gpu-row-primary');
        var chev = el('span', 'row-chevron', isExpanded ? '▾' : '▸');
        chev.setAttribute('aria-hidden', 'true');
        primaryLine.appendChild(chev);
        var hostGpuTitle = el('strong', 'mono-title', shortHost(nd.hostname) + ' / GPU ' + gpu.index);
        hostGpuTitle.setAttribute('title', nd.hostname);
        primaryLine.appendChild(hostGpuTitle);
        if (slices.length > 0) {
          primaryLine.appendChild(el('span', 'row-count-pill', String(slices.length)));
        }
        tdGpu.appendChild(primaryLine);
        tr.appendChild(tdGpu);

        var tdModel = el('td');
        tdModel.setAttribute('data-label', 'Model');
        tdModel.appendChild(el('span', 'cell-muted', modelShort));
        tr.appendChild(tdModel);

        var tdVram = el('td');
        tdVram.setAttribute('data-label', 'VRAM');
        tdVram.appendChild(buildSiliconBar(gpu));
        tr.appendChild(tdVram);

        var smAlloc = Math.round(Number(gpu.compute_reserved_pct || gpu.utilization_pct || 0));
        var tdSm = el('td', 'num-cell mono', smAlloc + '%');
        tdSm.setAttribute('data-label', 'SM');
        tr.appendChild(tdSm);

        var tdStatus = el('td');
        tdStatus.setAttribute('data-label', 'Status');
        tdStatus.appendChild(makeStatusChip(nd.online !== false, nd.schedulable || 'active', gpu.healthy, isSimulatedNode(nd)));
        tr.appendChild(tdStatus);

        var tdAct = el('td', 'action-col');
        var actWrap = el('div', 'row-actions');
        var addBtn = el('button', 'btn btn-xs', '+ Slice');
        addBtn.type = 'button';
        addBtn.disabled = !isOperatorCapable() || Boolean(nd.schedulable && nd.schedulable !== 'active');
        addBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          openSliceLauncher(nd.node_id, gpu.index);
        });
        actWrap.appendChild(addBtn);
        tdAct.appendChild(actWrap);
        tr.appendChild(tdAct);

        gpusTbody.appendChild(tr);

        if (isExpanded) {
          if (slices.length === 0) {
            var emptyChildTr = el('tr', 'slice-child-row');
            var emptyChildTd = el('td');
            emptyChildTd.colSpan = 6;
            var emptyInner = el('div', 'slice-child-indent');
            emptyInner.appendChild(el('span', 'cell-muted', 'Idle · ' + fmtGibShort(gpu.free_mb) + ' free'));
            var inlineSchedBtn = el('button', 'btn btn-xs', '+ Slice');
            inlineSchedBtn.type = 'button';
            inlineSchedBtn.disabled = !isOperatorCapable() || Boolean(nd.schedulable && nd.schedulable !== 'active');
            inlineSchedBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              openSliceLauncher(nd.node_id, gpu.index);
            });
            emptyInner.appendChild(inlineSchedBtn);
            emptyChildTd.appendChild(emptyInner);
            emptyChildTr.appendChild(emptyChildTd);
            gpusTbody.appendChild(emptyChildTr);
          } else {
            slices.forEach(function (sl, idx) {
              var sTr = el('tr', 'slice-child-row');
              var sMb = Number(sl.reserved_mb || sl.mem_limit_mb || 0);

              var sTdName = el('td');
              sTdName.setAttribute('data-label', 'Slice');
              var indent = el('div', 'slice-child-indent');
              var sw = el('span', 'slice-color-dot');
              sw.style.background = SEG_COLORS[idx % SEG_COLORS.length];
              indent.appendChild(sw);
              indent.appendChild(el('strong', 'mono', sl.name || sl.slice_id));
              sTdName.appendChild(indent);
              sTr.appendChild(sTdName);

              var sTdOwner = el('td');
              sTdOwner.setAttribute('data-label', 'Namespace');
              sTdOwner.appendChild(el('span', 'slice-owner-muted', sl.owner || '—'));
              sTr.appendChild(sTdOwner);

              var sTdVram = el('td', 'mono', fmtGibShort(sMb));
              sTdVram.setAttribute('data-label', 'VRAM');
              sTr.appendChild(sTdVram);

              var sTdSm = el('td', 'num-cell mono', (sl.compute_pct || 0) + '%');
              sTdSm.setAttribute('data-label', 'SM');
              sTr.appendChild(sTdSm);

              var sStateLabel = sl.state === 'scheduled' ? 'Scheduled' : (sl.state === 'stopping' ? 'Stopping' : 'Running');
              var sTdState = el('td', 'cell-muted', sStateLabel);
              sTdState.setAttribute('data-label', 'Status');
              sTr.appendChild(sTdState);

              var sTdAct = el('td', 'action-col');
              var sActRow = el('div', 'row-actions');
              var copySliceBtn = el('button', 'btn btn-xs', 'Copy');
              copySliceBtn.type = 'button';
              copySliceBtn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var memFlag = (sMb % 1024 === 0 && sMb > 0) ? (sMb / 1024) + 'g' : sMb + 'm';
                var cliStr = 'open-vgpu run -g ' + gpu.index + ' -m ' + memFlag + ' --sm ' + (sl.compute_pct || 50) + '% -- ' + (sl.command || 'python3 serve.py');
                copyWithFeedback(cliStr, copySliceBtn, 'Copy');
              });
              sActRow.appendChild(copySliceBtn);

              if (isOperatorCapable()) {
                var canForceClear = sl.state === 'stopping' && (nd.online === false || isSimulatedNode(nd));
                var relBtn = el('button', 'btn btn-xs text-danger', canForceClear ? 'Force Clear' : 'Release');
                relBtn.type = 'button';
                relBtn.disabled = sl.state === 'stopping' && !canForceClear;
                relBtn.addEventListener('click', function (ev) {
                  ev.stopPropagation();
                  releaseWorkload(sl.slice_id || sl.workload_id || sl.id || sl.name, nd.node_id, gpu.index, canForceClear);
                });
                sActRow.appendChild(relBtn);
              }
              sTdAct.appendChild(sActRow);
              sTr.appendChild(sTdAct);

              gpusTbody.appendChild(sTr);
            });
          }
        }
      });
    });

    if (renderedGpuRows === 0) {
      var emptyTr = el('tr');
      var emptyTd = el('td', 'empty-cell', nodes.length === 0 ? 'No GPUs enrolled' : 'No matching GPUs');
      emptyTd.colSpan = 6;
      emptyTr.appendChild(emptyTd);
      gpusTbody.appendChild(emptyTr);
    }

    // 2. Workloads & Slices Table
    var slicesTbody = byId('slices-tbody');
    clearChildren(slicesTbody);
    var extraQueued = (fleetData.workloads || []).filter(function (w) { return !w.node_id; });
    extraQueued.forEach(function (w) {
      flatSlices.unshift({
        node: { node_id: '', hostname: 'Pending' },
        gpu: { index: w.gpu_index || 0, name: 'Any GPU' },
        slice: {
          slice_id: w.workload_id,
          workload_id: w.workload_id,
          name: w.name,
          owner: w.owner,
          reserved_mb: w.mem_limit_mb,
          used_mb: 0,
          compute_pct: w.compute_pct,
          policy: w.policy,
          command: w.command,
          state: w.state || 'scheduled',
          source: 'console'
        },
        color: SEG_COLORS[0]
      });
    });

    var renderedSlices = 0;
    flatSlices.forEach(function (item) {
      var sl = item.slice;
      var nd = item.node;
      var gpu = item.gpu;
      if (hostFilter !== 'all' && nd.node_id !== hostFilter) return;
      var sBlob = ((sl.name || '') + ' ' + (sl.owner || '') + ' ' + (nd.hostname || '') + ' ' + (sl.policy || '')).toLowerCase();
      if (searchQ && sBlob.indexOf(searchQ) === -1) return;

      renderedSlices += 1;
      var tr = el('tr');

      var tdName = el('td');
      tdName.setAttribute('data-label', 'Workload');
      var wWrap = el('div', 'gpu-row-primary');
      var wDot = el('span', 'slice-color-dot');
      wDot.style.background = item.color || SEG_COLORS[0];
      wWrap.appendChild(wDot);
      wWrap.appendChild(el('strong', 'mono', sl.name || sl.slice_id));
      tdName.appendChild(wWrap);
      tr.appendChild(tdName);

      var tdNs = el('td', 'cell-muted', sl.owner || '—');
      tdNs.setAttribute('data-label', 'Namespace');
      tr.appendChild(tdNs);

      var tdTarget = el('td', 'mono', shortHost(nd.hostname) + ' / GPU ' + gpu.index);
      tdTarget.setAttribute('data-label', 'GPU');
      tr.appendChild(tdTarget);

      var resMb = Number(sl.reserved_mb || sl.mem_limit_mb || 0);
      var tdMem = el('td', 'mono', fmtGibShort(resMb));
      tdMem.setAttribute('data-label', 'VRAM');
      tr.appendChild(tdMem);

      var tdWSm = el('td', 'num-cell mono', (sl.compute_pct || 0) + '%');
      tdWSm.setAttribute('data-label', 'SM');
      tr.appendChild(tdWSm);

      var tdPol = el('td');
      tdPol.setAttribute('data-label', 'Status');
      var isWarnSlice = sl.state === 'scheduled' || sl.state === 'stopping';
      var stText = sl.state === 'scheduled' ? 'Scheduled' : (sl.state === 'stopping' ? 'Stopping' : 'Running');
      var stChip = el('span', isWarnSlice ? 'chip chip-warn' : 'chip chip-ok', stText);
      tdPol.appendChild(stChip);
      tr.appendChild(tdPol);

      var tdSAct = el('td', 'action-col');
      var copyCmdBtn = el('button', 'btn btn-xs', 'Copy');
      copyCmdBtn.type = 'button';
      copyCmdBtn.addEventListener('click', function () {
        var memFlag = (resMb % 1024 === 0 && resMb > 0) ? (resMb / 1024) + 'g' : resMb + 'm';
        var cliStr = 'open-vgpu run -g ' + gpu.index + ' -m ' + memFlag + ' --sm ' + (sl.compute_pct || 50) + '% -- ' + (sl.command || 'python3 train.py');
        copyWithFeedback(cliStr, copyCmdBtn, 'Copy');
      });
      tdSAct.appendChild(copyCmdBtn);

      if (isOperatorCapable()) {
        var canForceStop = sl.state === 'stopping' && (nd.online === false || isSimulatedNode(nd));
        var stopBtn = el('button', 'btn btn-xs text-danger', canForceStop ? 'Force Clear' : 'Release');
        stopBtn.type = 'button';
        stopBtn.disabled = sl.state === 'stopping' && !canForceStop;
        stopBtn.style.marginLeft = '6px';
        stopBtn.addEventListener('click', function () {
          releaseWorkload(sl.slice_id || sl.workload_id || sl.id || sl.name, nd.node_id, gpu.index, canForceStop);
        });
        tdSAct.appendChild(stopBtn);
      }
      tr.appendChild(tdSAct);
      slicesTbody.appendChild(tr);
    });

    if (renderedSlices === 0) {
      var emptySTr = el('tr');
      var emptySTd = el('td', 'empty-cell', 'No active workloads');
      emptySTd.colSpan = 7;
      emptySTr.appendChild(emptySTd);
      slicesTbody.appendChild(emptySTr);
    }

    // 3. Host Nodes & Silicon Cards
    var nodesContainer = byId('nodes-container');
    clearChildren(nodesContainer);
    if (nodes.length === 0) {
      var emptyNodeCard = el('div', 'panel', 'No nodes enrolled');
      emptyNodeCard.style.color = 'var(--nd-text-muted)';
      nodesContainer.appendChild(emptyNodeCard);
    } else {
      nodes.forEach(function (nd) {
        if (hostFilter !== 'all' && nd.node_id !== hostFilter) return;
        var card = el('article', 'node-card');
        var head = el('div', 'node-card-head');

        var meta = el('div', 'node-head-meta');
        meta.appendChild(el('strong', 'mono-title', nd.hostname));
        meta.appendChild(makeStatusChip(nd.online !== false, nd.schedulable || 'active', true, isSimulatedNode(nd)));
        if (!isSimulatedNode(nd)) {
          meta.appendChild(makeExecModeChip(nd));
        }
        var gpuCount = (nd.gpus || []).length;
        meta.appendChild(el('span', 'cell-muted', gpuCount + (gpuCount === 1 ? ' GPU' : ' GPUs')));
        head.appendChild(meta);

        var actions = el('div', 'node-head-actions');
        var isCord = nd.schedulable === 'cordoned';
        var cordBtn = el('button', 'btn btn-xs', isCord ? 'Uncordon' : 'Cordon');
        cordBtn.type = 'button';
        cordBtn.disabled = !isOperatorCapable();
        cordBtn.addEventListener('click', function () {
          updateNodeSchedulable(nd.node_id, isCord ? 'active' : 'cordoned');
        });
        actions.appendChild(cordBtn);

        var drainBtn = el('button', 'btn btn-xs', nd.schedulable === 'draining' ? 'Resume' : 'Drain');
        drainBtn.type = 'button';
        drainBtn.disabled = !isOperatorCapable();
        drainBtn.addEventListener('click', function () {
          updateNodeSchedulable(nd.node_id, nd.schedulable === 'draining' ? 'active' : 'draining');
        });
        actions.appendChild(drainBtn);

        var rmBtn = el('button', 'btn btn-xs text-danger', 'Remove');
        rmBtn.type = 'button';
        rmBtn.disabled = !isOperatorCapable();
        rmBtn.addEventListener('click', function () {
          removeFleetNode(nd.node_id);
        });
        actions.appendChild(rmBtn);

        head.appendChild(actions);
        card.appendChild(head);

        var grid = el('div', 'gpu-cards-grid');
        (nd.gpus || []).forEach(function (gpu) {
          var tile = el('div', 'gpu-tile');
          var tHead = el('div', 'gpu-tile-head');
          var tTitle = el('div', 'gpu-row-primary');
          tTitle.appendChild(el('strong', 'mono-title', 'GPU ' + gpu.index));
          tTitle.appendChild(el('span', 'cell-muted', shortGpuModel(gpu.name)));
          tHead.appendChild(tTitle);

          var tBtn = el('button', 'btn btn-xs', '+ Slice');
          tBtn.type = 'button';
          tBtn.disabled = !isOperatorCapable() || Boolean(nd.schedulable && nd.schedulable !== 'active');
          tBtn.addEventListener('click', function () {
            openSliceLauncher(nd.node_id, gpu.index);
          });
          tHead.appendChild(tBtn);
          tile.appendChild(tHead);

          tile.appendChild(buildSiliconBar(gpu));

          var leg = el('div', 'legend-pills');
          var gSlices = gpu.slices || [];
          if (gSlices.length === 0) {
            leg.appendChild(el('span', 'legend-pill', fmtGibShort(gpu.free_mb) + ' free'));
          } else {
            gSlices.forEach(function (sl, idx) {
              var lp = el('span', 'legend-pill');
              var dot = el('span', 'slice-color-dot');
              dot.style.background = SEG_COLORS[idx % SEG_COLORS.length];
              lp.appendChild(dot);
              lp.appendChild(el('span', '', (sl.name || sl.slice_id) + ' · ' + fmtGibShort(sl.reserved_mb || sl.mem_limit_mb)));
              leg.appendChild(lp);
            });
          }
          tile.appendChild(leg);
          grid.appendChild(tile);
        });
        card.appendChild(grid);
        nodesContainer.appendChild(card);
      });
    }

    // 4. Enrollment, Keys & Auto-Slicing Policy Studio
    renderEnrollmentPanel();
    syncPolicyInputsFromFleet();

    // 5. Audit & Events Timeline
    var eventsTbody = byId('events-tbody');
    clearChildren(eventsTbody);
    if (events.length === 0) {
      var evEmptyTr = el('tr');
      var evEmptyTd = el('td', 'empty-cell', 'No events');
      evEmptyTd.colSpan = 4;
      evEmptyTr.appendChild(evEmptyTd);
      eventsTbody.appendChild(evEmptyTr);
    } else {
      events.forEach(function (ev) {
        var tr = el('tr');
        var tdTime = el('td', 'cell-muted', fmtRelativeAge(ev.created_at));
        tdTime.setAttribute('data-label', 'Time');
        tr.appendChild(tdTime);

        var tdKind = el('td');
        tdKind.setAttribute('data-label', 'Event');
        var kCls = ev.severity === 'warn' ? 'chip chip-warn' : ev.severity === 'error' ? 'chip chip-crit' : 'chip';
        tdKind.appendChild(el('span', kCls, fmtEventKind(ev.kind)));
        tr.appendChild(tdKind);

        var tdSub = el('td');
        tdSub.setAttribute('data-label', 'Target');
        tdSub.appendChild(el('strong', 'mono', ev.subject || '—'));
        tr.appendChild(tdSub);

        var tdDet = el('td', 'detail-cell', ev.detail || '');
        tdDet.setAttribute('data-label', 'Detail');
        tr.appendChild(tdDet);
        eventsTbody.appendChild(tr);
      });
    }
  }

  function fetchLiveFleet() {
    if (!fleetKey) return;
    apiFetch('/api/v1/fleet/state', 'GET').then(function (res) {
      return res.json().then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
    }).then(function (out) {
      if (!out.ok || !out.body || !out.body.ok) {
        byId('error-banner-text').textContent = (out.body && out.body.error) || ('Unable to load fleet (HTTP ' + out.status + ').');
        byId('error-banner').hidden = false;
        return;
      }
      byId('error-banner').hidden = true;
      fleetData = out.body;
      lastFetchedMs = Date.now();
      upsertWorkspace({
        fleet_id: fleetData.fleet_id,
        name: fleetData.name,
        auth_key: fleetKey,
        role: fleetData.role
      });
      var wsAfter = findActiveWorkspace(fleetKey, fleetData.fleet_id);
      if (isOperatorCapable() && (!wsAfter || !wsAfter.enroll_token)) {
        mintEnrollToken(false);
      }
      updateFreshnessLabel();
      renderFleet();
    }).catch(function () {
      byId('error-banner-text').textContent = 'Transient network error while polling /api/v1/fleet/state.';
      byId('error-banner').hidden = false;
    });
  }

  function startOrResetMode(explicitKey) {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    var resolved = consumeHashOrStoredKey(explicitKey);
    fleetKey = resolved.key;

    if (resolved.rejectedWriteToken) {
      fleetData = makeDemoState();
      byId('error-banner-text').textContent = 'Write tokens (ovgpu_wt_) are host-only credentials and cannot be used in browser URLs. Paste an ovgpu_op_ operator key or ovgpu_vk_ view key.';
      byId('error-banner').hidden = false;
      updateFreshnessLabel();
      renderFleet();
      return;
    }

    if (fleetKey) {
      byId('error-banner').hidden = true;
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
      if (explicitKey === undefined && !resolved.explicitSample) {
        autoProvisionIfNeeded();
      }
    }
  }

  function renderCmdkList() {
    var listEl = byId('cmdk-list');
    if (!listEl) return;
    clearChildren(listEl);
    var q = ((byId('cmdk-input') && byId('cmdk-input').value) || '').toLowerCase().trim();

    var items = [
      { label: 'New Slice', hint: 'Action', run: function () { openSliceLauncher(); } },
      { label: 'Auto-Slicing Policy', hint: 'View', run: function () { setViewTab('policy'); } },
      { label: 'Connect Fleet', hint: 'Action', run: function () { openModal(byId('connect-modal')); } },
      { label: 'GPUs', hint: 'View', run: function () { setViewTab('gpus'); } },
      { label: 'Workloads', hint: 'View', run: function () { setViewTab('workloads'); } },
      { label: 'Nodes', hint: 'View', run: function () { setViewTab('topology'); } },
      { label: 'Enroll', hint: 'View', run: function () { setViewTab('enroll'); } },
      { label: 'Events', hint: 'View', run: function () { setViewTab('events'); } }
    ];

    var nodes = (fleetData && fleetData.nodes) || [];
    nodes.forEach(function (nd) {
      items.push({
        label: nd.hostname,
        hint: 'Node',
        run: function () {
          setViewTab('topology');
          if (byId('table-node-filter')) byId('table-node-filter').value = nd.node_id;
          renderFleet();
        }
      });
      (nd.gpus || []).forEach(function (gpu) {
        items.push({
          label: shortHost(nd.hostname) + ' / GPU ' + gpu.index + ' · ' + shortGpuModel(gpu.name),
          hint: fmtGibShort(gpu.free_mb) + ' free',
          run: function () { openSliceLauncher(nd.node_id, gpu.index); }
        });
      });
    });

    var shown = 0;
    items.forEach(function (it) {
      if (q && (it.label.toLowerCase().indexOf(q) === -1 && it.hint.toLowerCase().indexOf(q) === -1)) return;
      if (shown >= 14) return;
      shown += 1;
      var btn = el('button', 'cmdk-item');
      btn.type = 'button';
      btn.appendChild(el('span', '', it.label));
      btn.appendChild(el('span', 'cmdk-item-hint', it.hint));
      btn.addEventListener('click', function () {
        closeModal(byId('cmdk-modal'));
        it.run();
      });
      listEl.appendChild(btn);
    });

    if (shown === 0) {
      var none = el('div', 'cmdk-item-hint', 'No matching commands, hosts, or GPUs.');
      none.style.padding = '12px';
      listEl.appendChild(none);
    }
  }

  byId('reset-pool-filter-btn').addEventListener('click', function () {
    activePoolModel = 'all';
    renderFleet();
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

  ['gpus', 'workloads', 'policy', 'topology', 'enroll', 'events'].forEach(function (t) {
    if (byId('tab-' + t)) byId('tab-' + t).addEventListener('click', function () { setViewTab(t); });
    if (byId('nav-' + t)) {
      byId('nav-' + t).addEventListener('click', function () {
        setViewTab(t);
        var shell = byId('nd-app-shell');
        if (shell && shell.classList) shell.classList.remove('mobile-nav-open');
      });
    }
  });

  byId('fleet-workspace-select').addEventListener('change', function () {
    var val = this.value;
    if (val === '__create__') {
      renderWorkspaceSelect();
      openModal(byId('connect-modal'));
      return;
    }
    manualActionSeq += 1;
    policyDirty = false;
    if (val === '__sample__') {
      setExplicitSampleMode(true);
      writeStoredKey('');
      fleetKey = '';
      scrubLocationHash();
      startOrResetMode('');
      return;
    }
    setExplicitSampleMode(false);
    startOrResetMode(val);
  });

  byId('quick-create-fleet-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    createLiveFleet(byId('quick-fleet-name').value || 'prod-gpu-fleet');
  });

  byId('modal-create-fleet-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    createLiveFleet(byId('modal-new-fleet-name').value || 'prod-hopper-west');
  });

  byId('seed-test-node-btn').addEventListener('click', seedVerificationNode);
  byId('enroll-seed-test-btn').addEventListener('click', seedVerificationNode);
  byId('empty-view-all-enroll-btn').addEventListener('click', function () { setViewTab('enroll'); });
  if (byId('empty-sample-preview-btn')) {
    byId('empty-sample-preview-btn').addEventListener('click', function () {
      manualActionSeq += 1;
      policyDirty = false;
      setExplicitSampleMode(true);
      writeStoredKey('');
      fleetKey = '';
      scrubLocationHash();
      startOrResetMode('');
    });
  }
  if (byId('remove-simulated-btn')) {
    byId('remove-simulated-btn').addEventListener('click', removeAllSimulatedNodes);
  }
  if (byId('connect-real-gpu-btn')) {
    byId('connect-real-gpu-btn').addEventListener('click', function () { setViewTab('enroll'); });
  }
  if (byId('open-policy-studio-btn')) {
    byId('open-policy-studio-btn').addEventListener('click', function () { setViewTab('policy'); });
  }

  byId('copy-empty-install-btn').addEventListener('click', function () {
    copyWithFeedback(getRawCode(byId('empty-install-snippet')), this, 'Copy');
  });

  ['linux', 'cli', 'docker', 'k8s'].forEach(function (kind) {
    byId('enroll-tab-' + kind).addEventListener('click', function () {
      activeEnrollTab = kind;
      renderEnrollmentPanel();
    });
  });

  byId('copy-enroll-snippet-btn').addEventListener('click', function () {
    copyWithFeedback(getRawCode(byId('enroll-code-well')), this, 'Copy');
  });

  [
    { id: 'preset-llm', policy: 'binpack', mem: 24576, sm: 40, head: 2048, maxSl: 4, enf: true },
    { id: 'preset-embed', policy: 'binpack', mem: 12288, sm: 20, head: 0, maxSl: 8, enf: true },
    { id: 'preset-ray', policy: 'spread', mem: 16384, sm: 25, head: 0, maxSl: 6, enf: true },
    { id: 'preset-dev', policy: 'binpack', mem: 8192, sm: 15, head: 0, maxSl: 10, enf: true },
    { id: 'preset-fabric', policy: 'green-context', mem: 32768, sm: 50, head: 0, maxSl: 6, enf: false }
  ].forEach(function (pr) {
    var b = byId(pr.id);
    if (!b) return;
    b.addEventListener('click', function () {
      policyDirty = true;
      if (byId('policy-default-select')) byId('policy-default-select').value = pr.policy;
      if (byId('policy-mem-slider')) byId('policy-mem-slider').value = String(pr.mem);
      if (byId('policy-sm-slider')) byId('policy-sm-slider').value = String(pr.sm);
      if (byId('policy-headroom-slider')) byId('policy-headroom-slider').value = String(pr.head);
      if (byId('policy-max-slices-slider')) byId('policy-max-slices-slider').value = String(pr.maxSl);
      if (byId('policy-enforce-sm-checkbox')) byId('policy-enforce-sm-checkbox').checked = pr.enf;
      updatePolicyPreviewLive();
    });
  });

  ['policy-mem-slider', 'policy-sm-slider', 'policy-headroom-slider', 'policy-max-slices-slider'].forEach(function (sid) {
    var s = byId(sid);
    if (!s) return;
    s.addEventListener('input', function () {
      policyDirty = true;
      updatePolicyPreviewLive();
    });
  });
  if (byId('policy-default-select')) {
    byId('policy-default-select').addEventListener('change', function () {
      policyDirty = true;
      updatePolicyPreviewLive();
    });
  }
  if (byId('policy-enforce-sm-checkbox')) {
    byId('policy-enforce-sm-checkbox').addEventListener('change', function () {
      policyDirty = true;
      updatePolicyPreviewLive();
    });
  }
  ['k8s', 'skypilot', 'docker', 'cli'].forEach(function (pk) {
    var pb = byId('policy-tab-' + pk);
    if (!pb) return;
    pb.addEventListener('click', function () {
      activePolicyCodeTab = pk;
      updatePolicyPreviewLive();
    });
  });
  if (byId('copy-policy-code-btn')) {
    byId('copy-policy-code-btn').addEventListener('click', function () {
      copyWithFeedback(getRawCode(byId('policy-code-well')), this, 'Copy');
    });
  }
  if (byId('policy-form')) {
    byId('policy-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (!isOperatorCapable()) {
        showToast('Read-only view key cannot modify auto-slicing policy.', 'warn');
        return;
      }
      var nextPayload = {
        default_policy: byId('policy-default-select').value || 'binpack',
        default_mem_mb: Number(byId('policy-mem-slider').value || 12288),
        default_sm_pct: Number(byId('policy-sm-slider').value || 50),
        headroom_mb: Number(byId('policy-headroom-slider').value || 0),
        max_slices_per_gpu: Number(byId('policy-max-slices-slider').value || 8),
        enforce_sm_cap: Boolean(byId('policy-enforce-sm-checkbox').checked)
      };

      if (fleetData && fleetData.is_demo) {
        policyDirty = false;
        fleetData.default_policy = nextPayload.default_policy;
        fleetData.policy = nextPayload;
        fleetData.events.unshift({
          event_id: fleetData.events.length + 1,
          kind: 'fleet.settings_updated',
          severity: 'info',
          actor: 'sample',
          subject: fleetData.name,
          detail: 'Auto-slicing policy: ' + fmtGibShort(nextPayload.default_mem_mb) + ' · ' + nextPayload.default_sm_pct + '% SM (' + nextPayload.default_policy + ')',
          created_at: Math.floor(Date.now() / 1000)
        });
        renderFleet();
        showToast('Applied auto-slicing policy in sample preview.', 'ok');
        return;
      }

      apiFetch('/api/v1/fleet/settings', 'PATCH', nextPayload)
        .then(function (r) { return r.json(); })
        .then(function (body) {
          if (!body || !body.ok) {
            showToast((body && body.error) || 'Failed to update auto-slicing policy', 'error');
            return;
          }
          policyDirty = false;
          showToast('Saved auto-slicing policy. Syncing to linked hosts and K8s webhooks.', 'ok');
          fetchLiveFleet();
        }).catch(function () {
          showToast('Network error saving auto-slicing policy', 'error');
        });
    });
  }

  byId('copy-view-url-btn').addEventListener('click', function () {
    copyWithFeedback(byId('share-view-url-input').value, this, 'Copy');
  });

  byId('copy-share-link-btn').addEventListener('click', function () {
    copyWithFeedback(byId('share-view-url-input').value, this, 'Share');
  });

  byId('copy-operator-key-btn').addEventListener('click', function () {
    copyWithFeedback(byId('operator-key-display').value, this, 'Copy');
  });

  if (byId('copy-enroll-token-btn')) {
    byId('copy-enroll-token-btn').addEventListener('click', function () {
      copyWithFeedback(byId('enroll-token-display').value, this, 'Copy');
    });
  }

  if (byId('rotate-enroll-token-btn')) {
    byId('rotate-enroll-token-btn').addEventListener('click', function () {
      mintEnrollToken(true);
    });
  }

  if (byId('enroll-allow-remote-exec')) {
    byId('enroll-allow-remote-exec').addEventListener('change', function () {
      renderEnrollmentPanel();
    });
  }

  byId('fleet-settings-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var nextName = (byId('settings-fleet-name').value || '').trim();
    var nextPolicy = byId('settings-default-policy').value;
    if (!nextName) return;

    if (fleetData && fleetData.is_demo) {
      fleetData.name = nextName;
      fleetData.default_policy = nextPolicy;
      if (fleetData.policy) fleetData.policy.default_policy = nextPolicy;
      policyDirty = false;
      renderFleet();
      showToast('Updated sample fleet settings.', 'ok');
      return;
    }

    apiFetch('/api/v1/fleet/settings', 'PATCH', { name: nextName, default_policy: nextPolicy })
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (!body || !body.ok) {
          showToast((body && body.error) || 'Failed to update settings', 'error');
          return;
        }
        policyDirty = false;
        upsertWorkspace({ fleet_id: body.fleet_id, name: body.name, auth_key: fleetKey });
        showToast('Saved fleet settings.', 'ok');
        fetchLiveFleet();
      }).catch(function () {
        showToast('Network error saving settings', 'error');
      });
  });

  byId('dismiss-toast-btn').addEventListener('click', function () {
    byId('toast-feedback').hidden = true;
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
      renderFleet();
    }
  });

  byId('disconnect-key-btn').addEventListener('click', function () {
    manualActionSeq += 1;
    setExplicitSampleMode(true);
    writeStoredKey('');
    fleetKey = '';
    closeModal(byId('connect-modal'));
    scrubLocationHash();
    startOrResetMode('');
  });

  byId('fallback-demo-btn').addEventListener('click', function () {
    manualActionSeq += 1;
    setExplicitSampleMode(true);
    writeStoredKey('');
    fleetKey = '';
    scrubLocationHash();
    startOrResetMode('');
  });

  byId('open-link-modal-btn').addEventListener('click', function () {
    openModal(byId('connect-modal'));
  });
  byId('retry-key-btn').addEventListener('click', function () {
    openModal(byId('connect-modal'));
  });
  byId('close-connect-modal').addEventListener('click', function () {
    closeModal(byId('connect-modal'));
  });

  byId('copy-link-cmd-btn').addEventListener('click', function () {
    copyWithFeedback(getRawCode(byId('link-cli-snippet')), this, 'Copy');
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
    manualActionSeq += 1;
    setExplicitSampleMode(false);
    closeModal(byId('connect-modal'));
    scrubLocationHash();
    startOrResetMode(val);
  });

  byId('open-new-slice-btn').addEventListener('click', function () {
    openSliceLauncher();
  });
  byId('close-launcher-modal').addEventListener('click', function () {
    closeModal(byId('launcher-modal'));
  });
  byId('cancel-launcher-btn').addEventListener('click', function () {
    closeModal(byId('launcher-modal'));
  });
  byId('launcher-target-select').addEventListener('change', function () {
    syncLauncherSliderBounds();
    updateLauncherCode();
  });
  byId('launcher-mem-slider').addEventListener('input', updateLauncherCode);
  byId('launcher-sm-slider').addEventListener('input', updateLauncherCode);
  byId('launcher-name-input').addEventListener('input', updateLauncherCode);
  byId('launcher-policy-select').addEventListener('change', function () {
    syncLauncherSliderBounds();
    updateLauncherCode();
  });
  byId('launcher-cmd-input').addEventListener('input', updateLauncherCode);

  byId('copy-launcher-cli').addEventListener('click', function () {
    copyWithFeedback(getRawCode(byId('launcher-cli-code')), this, 'Copy');
  });
  byId('copy-launcher-k8s').addEventListener('click', function () {
    copyWithFeedback(getRawCode(byId('launcher-k8s-code')), this, 'Copy');
  });

  byId('schedule-slice-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (!isOperatorCapable()) {
      showToast('Read-only view key cannot schedule slices.', 'warn');
      return;
    }
    var targetVal = byId('launcher-target-select').value || '::0';
    var parts = targetVal.split('::');
    var nodeId = parts[0] || '';
    var gpuIdx = Number(parts[1] || 0);
    var name = (byId('launcher-name-input').value || 'slice-workload').trim();
    var owner = (byId('launcher-owner-input').value || 'console/default').trim();
    var memMb = Number(byId('launcher-mem-slider').value || 12288);
    var smPct = Number(byId('launcher-sm-slider').value || 50);
    var policy = byId('launcher-policy-select').value || 'hard_cap';
    var cmd = (byId('launcher-cmd-input').value || 'python3 serve.py').trim();

    if (fleetData && fleetData.is_demo) {
      var nodes = fleetData.nodes || [];
      if (!nodeId) {
        var bestDemo = null;
        for (var dn = 0; dn < nodes.length; dn++) {
          if (nodes[dn].schedulable && nodes[dn].schedulable !== 'active') continue;
          if (nodes[dn].online === false) continue;
          var dGpus = nodes[dn].gpus || [];
          for (var dg = 0; dg < dGpus.length; dg++) {
            var dFree = Number(dGpus[dg].free_mb || 0);
            if (dFree < memMb) continue;
            if (!bestDemo || (policy === 'spread' ? dFree > bestDemo.free : dFree < bestDemo.free)) {
              bestDemo = { node_id: nodes[dn].node_id, gpu_index: Number(dGpus[dg].index || 0), free: dFree };
            }
          }
        }
        if (bestDemo) {
          nodeId = bestDemo.node_id;
          gpuIdx = bestDemo.gpu_index;
        }
      }
      for (var n = 0; n < nodes.length; n++) {
        if (nodes[n].node_id === nodeId) {
          var gpus = nodes[n].gpus || [];
          for (var g = 0; g < gpus.length; g++) {
            if (Number(gpus[g].index) === gpuIdx) {
              var newId = 'slc_demo_' + Math.floor(Math.random() * 90000 + 10000);
              gpus[g].slices.push({
                slice_id: newId,
                workload_id: newId,
                name: name,
                owner: owner,
                reserved_mb: memMb,
                mem_limit_mb: memMb,
                used_mb: 0,
                compute_pct: smPct,
                policy: policy,
                command: cmd,
                state: 'scheduled',
                source: 'console'
              });
              expandedGpus[nodeId + '::' + gpuIdx] = true;
            }
          }
        }
      }
      fleetData.events.unshift({
        event_id: fleetData.events.length + 1,
        kind: 'workload.scheduled',
        severity: 'info',
        actor: 'sample',
        subject: name,
        detail: 'Scheduled ' + fmtGib(memMb) + ' VRAM · ' + smPct + '% SM (' + policy + ') on ' + (nodeId || 'pool') + ' GPU ' + gpuIdx,
        created_at: Math.floor(Date.now() / 1000)
      });
      recomputeDemoSummary(fleetData);
      closeModal(byId('launcher-modal'));
      renderFleet();
      showToast('Scheduled "' + name + '" (' + fmtGib(memMb) + ' · ' + smPct + '% SM) in sample preview.', 'ok');
      return;
    }

    apiFetch('/api/v1/fleet/workloads', 'POST', {
      name: name,
      owner: owner,
      node_id: nodeId,
      gpu_index: gpuIdx,
      mem_limit_mb: memMb,
      compute_pct: smPct,
      policy: policy,
      command: cmd
    }).then(function (r) {
      return r.json();
    }).then(function (body) {
      if (!body || !body.ok) {
        showToast((body && body.error) || 'Unable to schedule slice', 'error');
        return;
      }
      var placedNode = (body.workload && body.workload.node_id) || nodeId;
      var placedGpu = (body.workload && body.workload.gpu_index !== undefined) ? body.workload.gpu_index : gpuIdx;
      if (placedNode) expandedGpus[placedNode + '::' + placedGpu] = true;
      closeModal(byId('launcher-modal'));
      showToast('Scheduled "' + name + '" (' + fmtGib(memMb) + ' · ' + smPct + '% SM).', 'ok');
      fetchLiveFleet();
    }).catch(function () {
      showToast('Network error scheduling slice', 'error');
    });
  });

  byId('open-cmdk-btn').addEventListener('click', function () {
    byId('cmdk-input').value = '';
    renderCmdkList();
    openModal(byId('cmdk-modal'));
    if (typeof byId('cmdk-input').focus === 'function') byId('cmdk-input').focus();
  });

  byId('cmdk-input').addEventListener('input', renderCmdkList);

  document.addEventListener('keydown', function (ev) {
    if ((ev.metaKey || ev.ctrlKey) && String(ev.key || '').toLowerCase() === 'k') {
      ev.preventDefault();
      byId('cmdk-input').value = '';
      renderCmdkList();
      openModal(byId('cmdk-modal'));
      if (typeof byId('cmdk-input').focus === 'function') byId('cmdk-input').focus();
      return;
    }
    if (ev.key === 'Escape') {
      closeModal(byId('connect-modal'));
      closeModal(byId('launcher-modal'));
      closeModal(byId('cmdk-modal'));
    }
  });

  wireDialogBackdropDismiss(byId('connect-modal'));
  wireDialogBackdropDismiss(byId('launcher-modal'));
  wireDialogBackdropDismiss(byId('cmdk-modal'));

  window.addEventListener('hashchange', function () {
    startOrResetMode();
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
  <meta name="description" content="open-vgpu Anonymous Telemetry & Zero-PII Privacy Specification — Zero client IP storage, CI isolation, and 1-variable opt-out.">
  <title>Telemetry &amp; Zero-PII Privacy · open-vgpu | Nodus Compute</title>
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/instrument-sans.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/inter.woff2">
  <link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/jetbrains-mono.woff2">
  <link rel="preload" as="image" type="image/svg+xml" href="/marks/nodus.svg">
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
  --ink: #211c29;
  --purple: #654a7d;
  --active: var(--purple);
  --lav: #b9a0cf;
  --tint: #e8dbf0;
  --pick: #eae4f6;
  --white: #fbfafa;
  --wash: #fcfbfd;
  --surface: #ffffff;
  --band: #efedf3;
  --line: #dfdae2;
  --line-strong: #d4cbd9;
  --quiet: #625b69;
  --face: Instrument, "Inter Variable", Arial, sans-serif;
  --mono: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
}
* { box-sizing: border-box; }
::selection { background: var(--tint); color: var(--ink); }
html { scroll-behavior: smooth; background: var(--white); color: var(--ink); }
body {
  margin: 0;
  font: 15.5px/1.52 var(--face);
  background: var(--white);
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
  display: flex;
  min-height: 100dvh;
  flex-direction: column;
}
main { flex: 1; padding-bottom: 72px; }
p, h1, h2, h3 { margin: 0; }
h1, h2, h3 {
  font-family: Instrument, Arial, sans-serif;
  font-weight: 540;
  letter-spacing: -0.045em;
  color: var(--ink);
  text-wrap: balance;
}
em { font-style: normal; color: var(--purple); }
p, li { text-wrap: pretty; }
:focus-visible { outline: 2px solid #8462c0; outline-offset: 3px; }
a { color: inherit; text-decoration: none; }
button { font: inherit; color: inherit; cursor: pointer; border-radius: 0; }
code, pre { font-family: var(--mono); font-variant-numeric: tabular-nums; }
p code, li code {
  font-size: 0.86em;
  background: #f5f2f8;
  border: 1px solid var(--line);
  border-radius: 0;
  padding: 1px 6px;
  color: var(--ink);
}
.frame {
  max-width: 1180px;
  width: 100%;
  margin-inline: auto;
  padding-inline: 32px;
}
.skip {
  position: fixed;
  z-index: 30;
  left: 16px;
  top: -60px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 0;
  padding: 8px 14px;
  font-size: 13px;
}
.skip:focus { top: 10px; }

/* Canonical 72px Sticky Nodus Masthead */
header.mast-header {
  background: var(--white);
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid var(--line);
}
.mast {
  min-height: 72px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  position: relative;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  font: 620 20px/1 Instrument, Arial, sans-serif;
  letter-spacing: -0.055em;
  color: var(--ink);
  white-space: nowrap;
}
.nodus {
  width: 31px;
  height: 18px;
  display: inline-block;
  background: currentColor;
  -webkit-mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
  mask: url("/marks/nodus.svg") center / 100% auto no-repeat;
}
.brand-sub { color: var(--purple); font-weight: 450; }
.nav-group { display: flex; align-items: center; gap: 28px; }
.mast nav {
  display: flex;
  align-items: center;
  gap: 24px;
  font-size: 14px;
  font-weight: 500;
  color: var(--quiet);
}
.mast nav a:hover { color: var(--ink); text-decoration: underline; text-underline-offset: 4px; }
.mast nav a[aria-current="page"] { color: var(--ink); font-weight: 600; }
.action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 18px;
  border-radius: 0;
  background: var(--ink);
  color: #ffffff;
  font-weight: 560;
  font-size: 14px;
  border: 1px solid var(--ink);
  transition: background 120ms ease-out, border-color 120ms ease-out;
}
.action:hover { background: var(--purple); border-color: var(--purple); }
.menu { display: none; }

/* Architectural Wash Hero Band */
.hero-band {
  background: var(--wash);
  border-bottom: 1px solid var(--line);
  padding: 28px 0 36px;
}
.breadcrumb {
  display: flex;
  align-items: center;
  gap: 8px;
  font: 500 12px/1.4 var(--mono);
  color: var(--quiet);
  margin-bottom: 16px;
}
.breadcrumb a:hover { text-decoration: underline; color: var(--ink); }
.eyebrow {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  border-radius: 0;
  background: var(--tint);
  border: 1px solid var(--line-strong);
  font: 580 11px/1.4 var(--mono);
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--ink);
  margin-bottom: 14px;
}
.hero-band h1 {
  font-size: clamp(34px, 3.8vw, 48px);
  line-height: 1.04;
  letter-spacing: -0.055em;
  margin-bottom: 12px;
}
.hero-band p {
  color: var(--quiet);
  max-width: 60ch;
  font-size: 16.5px;
}

.stats-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  margin: 28px 0 22px;
}
.stat-box {
  padding: 20px 22px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 0;
}
.stat-num {
  font: 580 28px/1.1 Instrument, Arial, sans-serif;
  letter-spacing: -0.035em;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.stat-lbl {
  font-size: 13px;
  color: var(--quiet);
  margin-top: 6px;
}

.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-bottom: 16px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 0;
  padding: 22px 24px;
}
.card h2 {
  font-size: 21px;
  line-height: 1.2;
  letter-spacing: -0.035em;
  margin-bottom: 8px;
}
.card ul {
  margin: 10px 0 0;
  padding-left: 18px;
  color: var(--quiet);
  font-size: 14.5px;
}
.card li { margin-bottom: 7px; }
.card li strong { color: var(--ink); font-weight: 580; }

details.schema-drawer {
  margin-top: 14px;
  border: 1px solid var(--line-strong);
  border-radius: 0;
  background: var(--wash);
}
details.schema-drawer summary {
  padding: 11px 14px;
  font: 550 12.5px/1.2 var(--mono);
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
details.schema-drawer[open] summary { background: var(--pick); box-shadow: inset 3px 0 var(--purple); }
details.schema-drawer[open] summary::after { content: "−"; }
pre.schema {
  background: #f5f2f8;
  border: 1px solid var(--line-strong);
  border-radius: 0;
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

/* Canonical #25202e Nodus Interior Footer */
footer.site-footer {
  background: #25202e;
  color: #ffffff;
  border-top: 1px solid #352e42;
}
.foot {
  padding-block: 36px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  flex-wrap: wrap;
}
.foot-brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font: 560 15px/1.3 Instrument, Arial, sans-serif;
  color: #ffffff;
}
.foot-brand .nodus { width: 25px; height: 15px; background: #d6bfe7; }
.foot-meta { color: #d6bfe7; font-weight: 450; }
.foot nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 22px;
  font-size: 14px;
  font-weight: 500;
  color: #d6bfe7;
}
.foot nav a:hover { color: #ffffff; text-decoration: underline; text-underline-offset: 4px; }

@media (max-width: 860px) {
  .stats-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .two-col { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
  .frame { padding-inline: 20px; }
  .mast { min-height: 62px; }
  .menu {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 0;
    border: 1px solid var(--line);
    background: var(--surface);
  }
  .menu i { height: 8px; width: 16px; border-block: 1.5px solid var(--ink); }
  .mast nav {
    display: none;
    position: absolute;
    top: 100%;
    inset-inline: 0;
    flex-direction: column;
    align-items: flex-start;
    gap: 0;
    background: var(--white);
    border-bottom: 1px solid var(--line);
    padding: 8px 20px 14px;
  }
  .mast nav.open { display: flex; }
  .mast nav a { padding: 9px 0; width: 100%; }
}
  </style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="mast-header">
  <div class="frame mast">
    <a href="/" class="brand" aria-label="Nodus Compute open-vgpu home">
      <i class="nodus" aria-hidden="true"></i>Nodus <span class="brand-sub">/</span> open-vgpu
    </a>
    <div class="nav-group">
      <nav id="navigation" aria-label="Main">
        <a href="/guides">Migration Guides</a>
        <a href="https://github.com/nodus-compute/open-vgpu/blob/main/docs/cli.md" target="_blank" rel="noreferrer">CLI</a>
        <a href="/#comparison">Comparison</a>
        <a aria-current="page" href="/telemetry">Privacy</a>
        <a href="https://github.com/nodus-compute/open-vgpu" target="_blank" rel="noreferrer">GitHub</a>
      </nav>
      <a class="action" href="/fleet">Fleet Console</a>
      <button class="menu" id="mobile-menu-btn" aria-expanded="false" aria-controls="navigation" aria-label="Open navigation" type="button"><i></i></button>
    </div>
  </div>
</header>

<section class="hero-band">
  <div class="frame">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <a href="/">open-vgpu</a>
      <span aria-hidden="true">/</span>
      <span style="color:var(--ink)">Privacy</span>
    </nav>
    <div class="eyebrow">Privacy</div>
    <h1><em>Zero-IP</em> telemetry</h1>
    <p>Air-gapped by default. Zero client IPs stored. One-variable opt-out.</p>
  </div>
</section>

<main id="main" class="frame">
  <section class="stats-grid" aria-label="Public non-CI community aggregates">
    <div class="stat-box">
      <div class="stat-num" id="t-installs">${escapeHtml(String(stats.human_installs_total))}</div>
      <div class="stat-lbl">Clusters</div>
    </div>
    <div class="stat-box">
      <div class="stat-num" id="t-gpus">${escapeHtml(String(stats.physical_gpus_7d))}</div>
      <div class="stat-lbl">GPUs (7d)</div>
    </div>
    <div class="stat-box">
      <div class="stat-num" id="t-slices">${escapeHtml(String(stats.active_slices_7d))}</div>
      <div class="stat-lbl">Slices (7d)</div>
    </div>
    <div class="stat-box">
      <div class="stat-num" id="t-downloads">${escapeHtml(String(stats.install_sh_downloads))}</div>
      <div class="stat-lbl">Installs · ${escapeHtml(String(stats.fleets_registered))} Fleets</div>
    </div>
  </section>

  <div class="two-col">
    <section class="card">
      <h2>Collected</h2>
      <p style="color:var(--quiet);font-size:14px">Anonymous GPU count, model, and CLI version.</p>
      <details class="schema-drawer">
        <summary>Schema (open_vgpu.telemetry.v1)</summary>
        <pre class="schema">{
  "schema": "open_vgpu.telemetry.v1",
  "install_id": "a1b2c3d4e5f60718",
  "version": "0.4.0",
  "surface": "cli | k8s_plugin | daemon | ui | fleet_link",
  "command": "run",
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
      <h2>Never collected</h2>
      <ul>
        <li><strong>Zero Client IP Addresses:</strong> Discarded at the edge.</li>
        <li><strong>Zero Hostnames:</strong> No hostnames, users, or paths.</li>
        <li><strong>Zero Workload Data:</strong> Weights and prompts stay local.</li>
        <li><strong>CI Excluded:</strong> Automated runs never count.</li>
        <li><strong>Offline Safe:</strong> Never blocks startup.</li>
      </ul>
    </section>
  </div>

  <section class="card">
    <h2>Opt-out</h2>
    <pre class="schema">export OPEN_VGPU_NO_TELEMETRY=1
export DO_NOT_TRACK=1</pre>
  </section>
</main>

<footer class="site-footer">
  <div class="frame foot">
    <span class="foot-brand">
      <i class="nodus" aria-hidden="true"></i>
      <span>Nodus Compute <span class="foot-meta">· open-vgpu · Apache-2.0</span></span>
    </span>
    <nav aria-label="Footer">
      <a href="/">Home</a>
      <a href="/guides">Migration Guides</a>
      <a href="/fleet">Fleet Console</a>
      <a href="/telemetry">Privacy</a>
      <a href="/api/v1/telemetry/public">Public JSON API</a>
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
