// GET /fleet & GET /telemetry — Live Fractional-GPU Fleet Management Console & Zero-PII Telemetry Docs
// Canonical nodus-compute-hub design system:
//   - /fleet matches sites/nodus-console (--nd-* tokens, Inter Variable + JetBrains Mono Variable,
//     strict 12/13/15/24px type scale, #141517 / #f4f4f5 monochrome primary actions, quiet .overview-summary strip,
//     collapsible rail, Cmd+K command palette, native <dialog> modals, and real SQLite Durable Object control plane).
//   - /telemetry matches sites/nodus-landing (Instrument Sans + JetBrains Mono Variable, Nodus masthead & footer).
// Pure zero-dependency ESM with strict DOM createElement/textContent rendering (never innerHTML) and zero external CDNs.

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
  <meta name="description" content="Nodus open-vgpu Fleet Console — Manage multi-node NVIDIA GPU fleets, schedule memory-fenced fractional slices, cordon hosts, and monitor live VRAM packing.">
  <title>Fleet Console · open-vgpu | Nodus Compute</title>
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
  /* Canonical 4-size Nodus Console type scale (weights 400, 500, 600 only) */
  --nd-size-caption: 12px;
  --nd-size-body: 13px;
  --nd-size-heading: 15px;
  --nd-size-title: 24px;
  --nd-leading-title: 1.25;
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
  --nd-bg-canvas: #0f1012;
  --nd-bg-shell: #141518;
  --nd-bg-subtle: #18191d;
  --nd-bg-muted: #1c1e22;
  --nd-bg-hover: #1d1f24;
  --nd-bg-selected: #23262d;
  --nd-bg-nav-active: #202228;
  --nd-bg-badge: #23262d;
  --nd-bg-overlay: rgba(0, 0, 0, 0.65);

  --nd-surface-card: #15171a;
  --nd-surface-raised: #1b1d22;
  --nd-surface-sunken: #121316;

  --nd-border-default: #282b31;
  --nd-border-subtle: #202329;
  --nd-border-shell: #1e2026;
  --nd-border-strong: #3a3e47;
  --nd-border-control: #3a3e47;

  --nd-text-primary: #f4f4f5;
  --nd-text-body: #d4d4d8;
  --nd-text-secondary: #b4b7c0;
  --nd-text-muted: #8b8f99;
  --nd-text-faint: #656973;

  --nd-action-primary: #f4f4f5;
  --nd-action-primary-hover: #e4e4e7;
  --nd-action-primary-fg: #111215;
  --nd-action-primary-border: #f4f4f5;

  --nd-action-secondary: #15171a;
  --nd-action-secondary-hover: #1d1f24;
  --nd-action-secondary-border: #2e323a;
  --nd-action-secondary-fg: #f4f4f5;

  --nd-action-ghost-hover: #1e2026;
  --nd-action-ghost-fg: #a1a5b0;

  --nd-accent: #f4f4f5;
  --nd-control-accent: #818cf8;
  --nd-success-fg: #6ee787;
  --nd-success-dot: #4ade80;
  --nd-success-bg: #122418;
  --nd-success-border: #1e3d28;
  --nd-danger-fg: #f87171;
  --nd-danger-dot: #ef4444;
  --nd-danger-bg: #2a1516;
  --nd-danger-border: #4a2325;
  --nd-warning-fg: #fbbf24;
  --nd-warning-dot: #f59e0b;
  --nd-warning-bg: #2a2010;
  --nd-warning-border: #4a3a1c;
  --nd-neutral-dot: #71717a;

  --nd-focus-color: #d4d4d8;
  --nd-shadow-dialog: 0 16px 48px rgba(0, 0, 0, 0.65);

  --seg-0: #818cf8;
  --seg-1: #2dd4bf;
  --seg-2: #a78bfa;
  --seg-3: #60a5fa;
  --seg-4: #f472b6;
  --seg-5: #94a3b8;
}

:root,
:root[data-theme="light"] {
  color-scheme: light;
  --nd-bg-canvas: #ffffff;
  --nd-bg-shell: #fafafa;
  --nd-bg-subtle: #fafafa;
  --nd-bg-muted: #f4f4f5;
  --nd-bg-hover: #f5f5f6;
  --nd-bg-selected: #f1f2f4;
  --nd-bg-nav-active: #efefef;
  --nd-bg-badge: #f1f2f4;
  --nd-bg-overlay: rgba(10, 10, 10, 0.4);

  --nd-surface-card: #ffffff;
  --nd-surface-raised: #ffffff;
  --nd-surface-sunken: #fafafa;

  --nd-border-default: #e5e7eb;
  --nd-border-subtle: #eff0f3;
  --nd-border-shell: #ececec;
  --nd-border-strong: #c7cbd1;
  --nd-border-control: #9ca3af;

  --nd-text-primary: #111315;
  --nd-text-body: #26272b;
  --nd-text-secondary: #45484f;
  --nd-text-muted: #6b7078;
  --nd-text-faint: #9ca3af;

  --nd-action-primary: #141517;
  --nd-action-primary-hover: #2a2c30;
  --nd-action-primary-fg: #ffffff;
  --nd-action-primary-border: #141517;

  --nd-action-secondary: #ffffff;
  --nd-action-secondary-hover: #f4f4f5;
  --nd-action-secondary-border: #dcdedf;
  --nd-action-secondary-fg: #141517;

  --nd-action-ghost-hover: #f1f2f4;
  --nd-action-ghost-fg: #52555c;

  --nd-accent: #141517;
  --nd-control-accent: #4f46e5;
  --nd-success-fg: #15803d;
  --nd-success-dot: #16a34a;
  --nd-success-bg: #f0fdf4;
  --nd-success-border: #bbf7d0;
  --nd-danger-fg: #b91c1c;
  --nd-danger-dot: #dc2626;
  --nd-danger-bg: #fef2f2;
  --nd-danger-border: #fecaca;
  --nd-warning-fg: #92400e;
  --nd-warning-dot: #d97706;
  --nd-warning-bg: #fffbeb;
  --nd-warning-border: #fde68a;
  --nd-neutral-dot: #9ca3af;

  --nd-focus-color: #141517;
  --nd-shadow-dialog: 0 2px 4px rgba(0, 0, 0, 0.05), 0 16px 48px rgba(0, 0, 0, 0.14);

  --seg-0: #334155;
  --seg-1: #4f46e5;
  --seg-2: #0d9488;
  --seg-3: #7c3aed;
  --seg-4: #2563eb;
  --seg-5: #64748b;
}

*, *::before, *::after { box-sizing: border-box; border-color: var(--nd-border-default); }
[hidden] { display: none !important; }

body {
  margin: 0;
  min-height: 100dvh;
  font-family: var(--nd-font-sans);
  font-feature-settings: "cv11", "ss03";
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
h1, h2, h3, h4 { font-weight: 600; letter-spacing: var(--nd-tracking-display); color: var(--nd-text-primary); }
h1 { font-size: var(--nd-size-title); line-height: var(--nd-leading-title); }
h2 { font-size: var(--nd-size-heading); }
h3, h4 { font-size: var(--nd-size-body); }
b, strong, th { font-weight: 600; }
ul, ol { list-style: none; }
a { color: inherit; text-decoration: none; }
button, input, select, textarea { font: inherit; font-variant-numeric: tabular-nums; color: inherit; }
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

/* App Shell */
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
  .rail-collapsed .nd-sidebar .nd-rail-label,
  .rail-collapsed .nd-sidebar .nd-rail-search-wrap,
  .rail-collapsed .nd-sidebar .nd-nav-badge { display: none; }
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
  justify-content: space-between;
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
  font-weight: 600;
  font-size: var(--nd-size-heading);
  letter-spacing: var(--nd-tracking-display);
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
  gap: 7px;
  color: var(--nd-text-primary);
  font-weight: 600;
  font-size: var(--nd-size-heading);
  letter-spacing: var(--nd-tracking-display);
}
[data-theme="light"] .theme-sun,
[data-theme="dark"] .theme-moon { display: none; }

.nd-rail-search-wrap {
  padding: 12px 6px 0;
}

.nd-rail-search {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  background: var(--nd-bg-canvas);
  color: var(--nd-text-muted);
  font-size: var(--nd-size-body);
}
.nd-rail-search:hover { color: var(--nd-text-primary); border-color: var(--nd-border-strong); }
.nd-rail-search-left { display: inline-flex; align-items: center; gap: 7px; }
.nd-rail-search svg { width: 14px; height: 14px; flex-shrink: 0; }

.nd-kbd {
  font-family: var(--nd-font-sans);
  font-size: var(--nd-size-caption);
  padding: 0 5px;
  border-radius: 3px;
  background: var(--nd-bg-subtle);
  border: 1px solid var(--nd-border-default);
  color: var(--nd-text-muted);
}

.nd-rail-scroll {
  margin-top: 18px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 6px 12px;
}

.nd-nav-caption {
  margin: 0 10px 6px;
  font-size: var(--nd-size-caption);
  font-weight: 500;
  color: var(--nd-text-muted);
}

.nd-nav-list { display: flex; flex-direction: column; gap: 2px; }
.nd-nav-secondary { margin-top: 18px; padding-top: 4px; }

.nd-nav-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  height: var(--nd-nav-item-height);
  padding: 0 10px;
  border-radius: var(--nd-radius-md);
  font-size: var(--nd-size-body);
  font-weight: 400;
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
.nd-nav-badge {
  margin-left: auto;
  font-size: var(--nd-size-caption);
  color: var(--nd-text-muted);
  font-variant-numeric: tabular-nums;
}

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
  font-size: var(--nd-size-caption);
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

/* Framed Console Surface (matches sites/nodus-console) */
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
}

.nd-context-left, .nd-context-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.nd-crumb-org { color: var(--nd-text-muted); font-size: var(--nd-size-body); }
.nd-crumb-sep { color: var(--nd-text-faint); }

.nd-project-select {
  height: 30px;
  max-width: 240px;
  padding: 0 8px;
  border-radius: var(--nd-radius-md);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-bg-subtle);
  color: var(--nd-text-primary);
  font-size: var(--nd-size-body);
  font-weight: 500;
  cursor: pointer;
}
.nd-project-select:hover { background: var(--nd-bg-hover); border-color: var(--nd-border-strong); }

.freshness-txt {
  font-size: var(--nd-size-caption);
  color: var(--nd-text-muted);
  white-space: nowrap;
  margin-right: 4px;
}

/* Main Page Container */
.nd-page {
  width: 100%;
  max-width: 1160px;
  margin: 0 auto;
  padding: 26px clamp(20px, 2.4vw, 34px) 64px;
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

.fleet-sub {
  margin-top: 4px;
  color: var(--nd-text-muted);
  font-size: var(--nd-size-body);
}

.nd-page-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

/* Buttons */
.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: var(--nd-control-height);
  padding: 0 12px;
  border-radius: var(--nd-radius-md);
  border: 1px solid var(--nd-action-secondary-border);
  background: var(--nd-action-secondary);
  color: var(--nd-action-secondary-fg);
  font-size: var(--nd-size-body);
  font-weight: 500;
  white-space: nowrap;
  transition: background 100ms ease, border-color 100ms ease;
}
.btn:hover:not(:disabled) { background: var(--nd-action-secondary-hover); border-color: var(--nd-border-strong); }
.btn:disabled { opacity: 0.5; cursor: default; }
.btn-sm { height: var(--nd-control-height-sm); padding: 0 10px; font-size: var(--nd-size-body); }
.btn-xs { height: 26px; padding: 0 9px; font-size: var(--nd-size-caption); }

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

.btn-ghost {
  border-color: transparent;
  background: transparent;
  color: var(--nd-action-ghost-fg);
}
.btn-ghost:hover:not(:disabled) {
  background: var(--nd-action-ghost-hover);
  color: var(--nd-text-primary);
  border-color: transparent;
}

.text-danger { color: var(--nd-danger-fg); }
.text-danger:hover:not(:disabled) { color: var(--nd-danger-fg); border-color: var(--nd-danger-border); background: var(--nd-danger-bg); }

/* Inputs */
.input, select.input {
  max-width: 100%;
  min-width: 0;
  height: var(--nd-control-height);
  padding: 0 10px;
  border: 1px solid var(--nd-border-control);
  border-radius: var(--nd-radius-md);
  background: var(--nd-bg-canvas);
  color: var(--nd-text-primary);
  font-size: var(--nd-size-body);
}
.input-sm, select.input-sm {
  height: var(--nd-control-height-sm);
  border-color: var(--nd-border-default);
}
.input:hover, select.input:hover { border-color: var(--nd-border-strong); }

/* Status Chips */
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--nd-radius-sm);
  font-size: var(--nd-size-caption);
  font-weight: 500;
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
.chip-crit {
  background: var(--nd-danger-bg);
  color: var(--nd-danger-fg);
  border-color: var(--nd-danger-border);
}
.chip-crit::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--nd-danger-dot);
}

/* Banners & Onboarding Strip */
.toast-banner {
  margin-bottom: 18px;
  padding: 11px 14px;
  border-radius: var(--nd-radius-lg);
  border: 1px solid var(--nd-success-border);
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
  background: var(--nd-warning-bg);
  color: var(--nd-warning-fg);
}
.toast-banner[data-kind="error"] {
  border-color: var(--nd-danger-border);
  background: var(--nd-danger-bg);
  color: var(--nd-danger-fg);
}

.onboard-strip {
  margin-bottom: 22px;
  padding: 14px 18px;
  border-radius: var(--nd-radius-lg);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-surface-sunken);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.onboard-copy { min-width: 240px; flex: 1; }
.onboard-copy strong { display: block; font-size: var(--nd-size-body); color: var(--nd-text-primary); }
.onboard-copy span { display: block; margin-top: 2px; font-size: var(--nd-size-caption); color: var(--nd-text-muted); }
.onboard-form { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

/* Canonical Quiet Horizontal Summary Strip (.overview-summary from sites/nodus-console) */
.overview-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 14px 34px;
  padding: 4px 0 20px;
  border-bottom: 1px solid var(--nd-border-default);
}

.overview-summary-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 112px;
}

.overview-summary-label {
  font-size: var(--nd-size-caption);
  color: var(--nd-text-muted);
  font-weight: 500;
}

.overview-summary-value {
  color: var(--nd-text-primary);
  font-size: var(--nd-size-title);
  line-height: var(--nd-leading-title);
  font-weight: 600;
  letter-spacing: var(--nd-tracking-display);
  font-variant-numeric: tabular-nums;
}

.overview-summary-note {
  font-size: var(--nd-size-caption);
  color: var(--nd-text-muted);
}

/* Accelerator Pool Pills */
.pool-strip-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 0;
  border-bottom: 1px solid var(--nd-border-subtle);
  flex-wrap: wrap;
}
.pool-strip-label {
  font-size: var(--nd-size-caption);
  font-weight: 500;
  color: var(--nd-text-muted);
}
.pool-pills { display: flex; flex-wrap: wrap; gap: 6px; }
.pool-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--nd-radius-md);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-bg-canvas);
  color: var(--nd-text-secondary);
  font-size: var(--nd-size-caption);
}
.pool-pill:hover { background: var(--nd-bg-hover); color: var(--nd-text-primary); }
.pool-pill[data-active="true"] {
  background: var(--nd-bg-selected);
  border-color: var(--nd-border-strong);
  color: var(--nd-text-primary);
  font-weight: 500;
}

/* View Tabs & Filter Toolbar */
.instance-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 18px 0 14px;
  flex-wrap: wrap;
}

.instance-segments {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  border-bottom: 1px solid var(--nd-border-default);
}

.view-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 12px;
  font-size: var(--nd-size-body);
  font-weight: 500;
  color: var(--nd-text-muted);
  white-space: nowrap;
  flex: none;
}
.view-tab:hover { color: var(--nd-text-primary); }
.view-tab[aria-selected="true"] {
  color: var(--nd-text-primary);
}
.view-tab[aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-block-end: 2px solid var(--nd-accent);
}

.tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--nd-bg-badge);
  color: var(--nd-text-secondary);
  font-size: var(--nd-size-caption);
}

.filter-inputs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
#fleet-search { width: 230px; }

/* Responsive Data Tables (Modern Web Guidance container-query pattern) */
.panel {
  background: var(--nd-surface-card);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-lg);
  padding: 18px 20px;
  min-width: 0;
}

.panel-tight {
  padding: 0;
  overflow-x: auto;
  max-inline-size: 100%;
  container-type: inline-size;
  border-radius: var(--nd-radius-lg);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-surface-card);
}

table.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--nd-size-body);
}

.data-table th {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  height: var(--nd-table-header-height);
  padding: 0 var(--nd-cell-padding-x);
  text-align: left;
  vertical-align: middle;
  font-size: var(--nd-size-caption);
  font-weight: 500;
  color: var(--nd-text-muted);
  background: var(--nd-bg-subtle);
  border-bottom: 1px solid var(--nd-border-default);
  white-space: nowrap;
}

.data-table td {
  padding: 12px var(--nd-cell-padding-x);
  border-bottom: 1px solid var(--nd-border-subtle);
  vertical-align: middle;
  color: var(--nd-text-secondary);
}
.data-table td strong { color: var(--nd-text-primary); font-weight: 500; }
.data-table tr:last-child td { border-bottom: 0; }
.data-table tbody tr:not(.detail-expand-row):hover { background: var(--nd-bg-hover); }
.row-clickable { cursor: pointer; }
.num-col { text-align: right !important; }
.num-cell { text-align: right; white-space: nowrap; color: var(--nd-text-body); }
.action-col { text-align: right !important; white-space: nowrap; width: 1%; }
.empty-cell { text-align: center; padding: 32px 20px !important; color: var(--nd-text-muted); }

/* Segmented Silicon VRAM Bar */
.vram-cell-wrap { min-width: 210px; max-width: 300px; }
.vram-bar-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--nd-size-caption);
  margin-bottom: 5px;
}
.silicon-bar {
  display: flex;
  height: 10px;
  width: 100%;
  border-radius: 4px;
  background: var(--nd-bg-muted);
  border: 1px solid var(--nd-border-default);
  overflow: hidden;
  gap: 1px;
}
.silicon-seg {
  height: 100%;
  min-width: 3px;
  transition: width 160ms ease;
}

/* Inline GPU Expandable Slice Drawer */
.detail-expand-row td {
  background: var(--nd-surface-sunken);
  padding: 16px 20px;
}
.drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}
.drawer-slices-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 10px;
}
.slice-mini-card {
  padding: 10px 12px;
  border-radius: var(--nd-radius-md);
  border: 1px solid var(--nd-border-default);
  background: var(--nd-surface-card);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.slice-mini-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.slice-swatch {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex-shrink: 0;
}

/* Node & Silicon Topology Cards */
.nodes-stack { display: flex; flex-direction: column; gap: 16px; }
.node-card {
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-lg);
  background: var(--nd-surface-card);
  overflow: hidden;
}
.node-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--nd-border-subtle);
  background: var(--nd-bg-subtle);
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
  border-radius: var(--nd-radius-md);
  padding: 14px;
  background: var(--nd-bg-canvas);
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
  gap: 5px;
  padding: 2px 7px;
  border-radius: var(--nd-radius-sm);
  background: var(--nd-bg-subtle);
  border: 1px solid var(--nd-border-default);
  font-size: var(--nd-size-caption);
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
  background: var(--nd-surface-sunken);
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  padding: 12px 14px;
  font: 12px/1.55 var(--nd-font-mono);
  color: var(--nd-text-primary);
  overflow-x: auto;
  white-space: pre;
}
.key-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.key-row input { flex: 1; }
.field-stack {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: var(--nd-size-caption);
  color: var(--nd-text-secondary);
}

/* Disclosures */
.nd-disclosure {
  border: 1px solid var(--nd-border-default);
  border-radius: var(--nd-radius-md);
  background: var(--nd-surface-sunken);
}
.nd-disclosure > summary {
  list-style: none;
  cursor: pointer;
  padding: 10px 14px;
  font-size: var(--nd-size-caption);
  font-weight: 500;
  color: var(--nd-text-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.nd-disclosure > summary::-webkit-details-marker { display: none; }
.nd-disclosure > summary::after { content: "+"; color: var(--nd-text-muted); }
.nd-disclosure[open] > summary { border-bottom: 1px solid var(--nd-border-subtle); color: var(--nd-text-primary); }
.nd-disclosure[open] > summary::after { content: "−"; }
.disclosure-body { padding: 12px 14px; }

/* Native Modal Dialogs (Modern Web Guidance <dialog> + scroll containment) */
dialog.nd-dialog {
  padding: 0;
  border: 1px solid var(--nd-border-strong);
  border-radius: var(--nd-radius-xl);
  background: var(--nd-surface-raised);
  color: var(--nd-text-primary);
  box-shadow: var(--nd-shadow-dialog);
  width: min(560px, calc(100vw - 24px));
  max-height: calc(100dvh - 32px);
  margin: auto;
}
dialog.nd-dialog:modal {
  overscroll-behavior: contain;
}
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
  padding-top: 6px;
  border-top: 1px solid var(--nd-border-subtle);
}

/* Cmd+K Command Palette Dialog */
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
  color: var(--nd-text-muted);
}
.cmdk-input {
  width: 100%;
  height: 44px;
  border: 0;
  background: transparent;
  font-size: var(--nd-size-body);
  color: var(--nd-text-primary);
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
  border-radius: var(--nd-radius-md);
  font-size: var(--nd-size-body);
  color: var(--nd-text-secondary);
}
.cmdk-item:hover { background: var(--nd-bg-hover); color: var(--nd-text-primary); }
.cmdk-item-hint { font-size: var(--nd-size-caption); color: var(--nd-text-muted); }

/* Container-query stacked mobile data tables */
@container (width < 660px) {
  .data-table, .data-table thead, .data-table tbody, .data-table tr, .data-table th, .data-table td {
    display: block;
  }
  .data-table thead { display: none; }
  .data-table tbody tr:not(.detail-expand-row) {
    padding: 10px 14px;
    border-bottom: 1px solid var(--nd-border-default);
  }
  .data-table tbody tr:not(.detail-expand-row) td {
    padding: 5px 0;
    border-bottom: 0;
    text-align: left !important;
  }
  .data-table tbody tr:not(.detail-expand-row) td[data-label]::before {
    content: attr(data-label) ": ";
    font-size: var(--nd-size-caption);
    font-weight: 500;
    color: var(--nd-text-muted);
  }
  .vram-cell-wrap { max-width: none; }
}

@media (max-width: 920px) {
  .enroll-grid { grid-template-columns: 1fr; }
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
  .console-context { padding: 8px 14px; flex-wrap: wrap; }
  .nd-page { padding: 18px 14px 48px; }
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
            <span class="nd-rail-label">Nodus</span>
          </a>
          <button type="button" class="nd-icon-btn nd-mobile-close" id="mobile-nav-close" aria-label="Close navigation">&times;</button>
        </div>

        <div class="nd-rail-search-wrap">
          <button type="button" class="nd-rail-search" id="open-cmdk-btn" aria-label="Search fleet or run action">
            <span class="nd-rail-search-left">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
              <span>Search…</span>
            </span>
            <kbd class="nd-kbd">⌘K</kbd>
          </button>
        </div>

        <div class="nd-rail-scroll">
          <p class="nd-nav-caption nd-rail-label">Fleet Management</p>
          <ul class="nd-nav-list" aria-label="Fleet views">
            <li>
              <button type="button" class="nd-nav-item" id="nav-gpus" aria-current="page" title="GPUs &amp; Nodes">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.5"/><rect x="3" y="14" width="18" height="6" rx="1.5"/><circle cx="7" cy="7" r="1"/><circle cx="7" cy="17" r="1"/></svg>
                <span class="nd-rail-label">GPUs &amp; Nodes</span>
                <span class="nd-nav-badge" id="nav-badge-gpus">8</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-workloads" title="Workloads &amp; Slices">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg>
                <span class="nd-rail-label">Workloads &amp; Slices</span>
                <span class="nd-nav-badge" id="nav-badge-slices">23</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-topology" title="Nodes &amp; Topology">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4"/><rect x="10" y="10" width="4" height="4"/></svg>
                <span class="nd-rail-label">Nodes &amp; Topology</span>
                <span class="nd-nav-badge" id="nav-badge-nodes">3</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-enroll" title="Enrollment &amp; Keys">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M15 7a4 4 0 1 0-4 4l-6 6v3h3l2-2v-2h2l2.1-2.1A4 4 0 0 0 15 7Z"/></svg>
                <span class="nd-rail-label">Enrollment &amp; Keys</span>
              </button>
            </li>
            <li>
              <button type="button" class="nd-nav-item" id="nav-events" title="Audit &amp; Events">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="9"/></svg>
                <span class="nd-rail-label">Audit &amp; Events</span>
                <span class="nd-nav-badge" id="nav-badge-events">0</span>
              </button>
            </li>
          </ul>

          <div class="nd-nav-secondary">
            <p class="nd-nav-caption nd-rail-label">Resources</p>
            <ul class="nd-nav-list" aria-label="Resources">
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="/#slicer" title="Interactive Memory Slicer">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z"/></svg>
                  <span class="nd-rail-label">Memory Slicer</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="/guides" title="Migration Guides">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z"/><path d="M8 7h8M8 11h8"/></svg>
                  <span class="nd-rail-label">Migration Guides</span>
                </a>
              </li>
              <li>
                <a class="nd-nav-item nd-nav-item-sm" href="/telemetry" title="Privacy &amp; Telemetry">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M12 3 4 7v6c0 5 3.4 7.8 8 9 4.6-1.2 8-4 8-9V7z"/></svg>
                  <span class="nd-rail-label">Privacy &amp; Zero-IP</span>
                </a>
              </li>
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
              <span class="nd-rail-label" id="rail-conn-label">Sample preview</span>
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
          <span class="nd-crumb-org">Fleet</span>
          <span class="nd-crumb-sep" aria-hidden="true">/</span>
          <select id="fleet-workspace-select" class="nd-project-select" aria-label="Switch fleet workspace">
            <option value="__sample__">Sample Fleet (Preview)</option>
          </select>
          <span class="chip" id="cluster-mode-badge">Sample Preview · 3 Nodes · 8 GPUs</span>
        </div>

        <div class="nd-context-right">
          <span class="freshness-txt" id="freshness-indicator">Interactive preview</span>
          <button type="button" class="btn btn-sm" id="toggle-poll-btn" hidden>Pause (5s)</button>
          <button type="button" class="btn btn-sm" id="refresh-now-btn">Refresh</button>
          <button type="button" class="btn btn-sm" id="open-link-modal-btn">Connect / Keys</button>
          <button type="button" class="btn btn-sm btn-primary" id="open-new-slice-btn" aria-label="+ New Slice on GPU">+ New Slice</button>
        </div>
      </header>

      <main id="main" class="nd-page">
        <div class="nd-page-header">
          <div>
            <h1 id="fleet-title">Sample GPU Fleet</h1>
            <p class="fleet-sub" id="fleet-subtitle">Inspect fractional VRAM allocations, schedule memory-fenced workloads, and manage host nodes across your fleet.</p>
          </div>
          <div class="nd-page-actions">
            <button type="button" class="btn btn-sm" id="copy-share-link-btn" hidden>Copy Read-Only Link</button>
            <button type="button" class="btn btn-sm" id="disconnect-key-btn" hidden>Switch to Sample</button>
          </div>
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
            <button type="button" class="btn btn-xs" id="retry-key-btn">Connect Fleet Key</button>
            <button type="button" class="btn btn-xs" id="fallback-demo-btn">Use Sample Fleet</button>
          </div>
        </div>

        <!-- Zero-Blocker 1-Click Fleet Creation Strip (shown in Sample Preview mode) -->
        <section class="onboard-strip" id="sample-onboarding-bar" aria-label="Create your live GPU fleet">
          <div class="onboard-copy">
            <strong>Create a live GPU fleet in one click</strong>
            <span>No CLI prerequisite. Provision a persistent fleet workspace right here, get pre-filled host and Kubernetes enrollment commands, or test with a simulated heartbeat.</span>
          </div>
          <form class="onboard-form" id="quick-create-fleet-form">
            <input type="text" class="input input-sm" id="quick-fleet-name" placeholder="prod-gpu-fleet" maxlength="80" aria-label="New fleet name">
            <button type="submit" class="btn btn-sm btn-primary" id="quick-create-fleet-btn">Create Live Fleet</button>
          </form>
        </section>

        <!-- Zero-Node Live Fleet Quickstart Card (shown when a live fleet has 0 nodes enrolled yet) -->
        <section class="panel" id="empty-fleet-quickstart" style="margin-bottom:22px" hidden>
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap">
            <div>
              <h2>Enroll your first GPU host or test live right now</h2>
              <p class="fleet-sub">Run the pre-filled command below on any Linux GPU server or Kubernetes node, or send a one-click verification heartbeat to test slice scheduling and node controls immediately.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn btn-sm" id="seed-test-node-btn">Send Verification Heartbeat</button>
              <button type="button" class="btn btn-sm btn-primary" id="empty-view-all-enroll-btn">All Enrollment Methods</button>
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;margin-bottom:6px">
            <span style="font-size:12px;font-weight:500;color:var(--nd-text-secondary)">1-Line Linux Install &amp; Fleet Link</span>
            <button type="button" class="btn btn-xs" id="copy-empty-install-btn">Copy Command</button>
          </div>
          <pre class="code-well" id="empty-install-snippet">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh &amp;&amp; open-vgpu link</pre>
        </section>

        <!-- Canonical Quiet Horizontal Summary Strip -->
        <section class="overview-summary" aria-label="Fleet capacity summary">
          <div class="overview-summary-item">
            <span class="overview-summary-label">Nodes Online</span>
            <strong class="overview-summary-value" id="m-nodes">—</strong>
            <span class="overview-summary-note" id="m-nodes-sub">—</span>
          </div>
          <div class="overview-summary-item">
            <span class="overview-summary-label">Physical GPUs</span>
            <strong class="overview-summary-value" id="m-gpus">—</strong>
            <span class="overview-summary-note" id="m-gpus-sub">—</span>
          </div>
          <div class="overview-summary-item">
            <span class="overview-summary-label">Active Fractional Slices</span>
            <strong class="overview-summary-value" id="m-slices">—</strong>
            <span class="overview-summary-note" id="m-slices-sub">—</span>
          </div>
          <div class="overview-summary-item">
            <span class="overview-summary-label">Packing Density</span>
            <strong class="overview-summary-value" id="m-density">—</strong>
            <span class="overview-summary-note" id="m-density-sub">Workloads per sliced GPU</span>
          </div>
          <div class="overview-summary-item">
            <span class="overview-summary-label">Stranded Allocatable VRAM</span>
            <strong class="overview-summary-value" id="m-stranded">—</strong>
            <span class="overview-summary-note" id="m-stranded-sub">Free HBM on active GPUs</span>
          </div>
          <div class="overview-summary-item">
            <span class="overview-summary-label">Est. Savings</span>
            <strong class="overview-summary-value" id="m-savings">—</strong>
            <span class="overview-summary-note" id="m-savings-sub">Avoided whole-GPU sprawl</span>
          </div>
        </section>

        <!-- Hardware Accelerator Pool Filter Pills -->
        <section class="pool-strip-wrap" aria-label="Accelerator pools by GPU model">
          <span class="pool-strip-label">Accelerator Pools</span>
          <div class="pool-pills" id="gpu-pool-strip"></div>
          <button type="button" class="btn btn-xs" id="reset-pool-filter-btn" hidden>Show All GPUs</button>
        </section>

        <!-- Quiet Capacity Optimization Callout -->
        <div class="toast-banner" id="fabric-advisor" style="margin-top:-4px;margin-bottom:16px" hidden>
          <span id="fabric-advisor-text"></span>
          <button type="button" class="btn btn-xs" id="fabric-advisor-btn">Enable Nodus Fabric</button>
        </div>

        <!-- Unified View Tabs & Search Filters -->
        <div class="instance-toolbar">
          <div class="instance-segments" role="tablist" aria-label="Fleet views">
            <button type="button" role="tab" class="view-tab" id="tab-gpus" aria-selected="true">
              GPUs &amp; Nodes <span class="tab-count" id="tab-count-gpus">8</span>
            </button>
            <button type="button" role="tab" class="view-tab" id="tab-workloads" aria-selected="false">
              Workloads &amp; Slices <span class="tab-count" id="tab-count-slices">23</span>
            </button>
            <button type="button" role="tab" class="view-tab" id="tab-topology" aria-selected="false">
              Nodes &amp; Topology <span class="tab-count" id="tab-count-nodes">3</span>
            </button>
            <button type="button" role="tab" class="view-tab" id="tab-enroll" aria-selected="false">
              Enrollment &amp; Keys
            </button>
            <button type="button" role="tab" class="view-tab" id="tab-events" aria-selected="false">
              Audit &amp; Events <span class="tab-count" id="tab-count-events">0</span>
            </button>
          </div>

          <div class="filter-inputs" id="table-filters-bar">
            <input type="search" class="input input-sm" id="fleet-search" placeholder="Filter GPU, node, or workload…" autocomplete="off" aria-label="Filter GPUs, nodes, or workloads">
            <select class="input input-sm" id="node-filter" aria-label="Filter GPU availability">
              <option value="all">All GPUs</option>
              <option value="online">Online Only</option>
              <option value="free">Free VRAM (&ge;4 GiB)</option>
              <option value="pressure">High Load (&ge;80%)</option>
            </select>
            <select class="input input-sm" id="table-node-filter" aria-label="Filter by host node">
              <option value="all">All Hosts</option>
            </select>
          </div>
        </div>

        <!-- Tab Panel 1: Operational GPU Inventory with Inline Slice Drill-Down -->
        <section role="tabpanel" id="panel-gpus" aria-labelledby="tab-gpus">
          <div class="panel-tight" tabindex="0" role="region" aria-label="Physical GPUs and fractional slices">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Accelerator</th>
                  <th>Host Node</th>
                  <th>Status</th>
                  <th>VRAM Allocation</th>
                  <th class="num-col">SM &amp; Thermals</th>
                  <th class="action-col">Actions</th>
                </tr>
              </thead>
              <tbody id="gpus-tbody"></tbody>
            </table>
          </div>
        </section>

        <!-- Tab Panel 2: Active & Scheduled Workloads / Slices -->
        <section role="tabpanel" id="panel-workloads" aria-labelledby="tab-workloads" hidden>
          <div class="panel-tight" tabindex="0" role="region" aria-label="Active and scheduled fractional slices">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Workload / Slice</th>
                  <th>Owner / Namespace</th>
                  <th>Host &amp; GPU</th>
                  <th>VRAM Fence</th>
                  <th class="num-col">SM Limit</th>
                  <th>Policy &amp; State</th>
                  <th class="action-col">Actions</th>
                </tr>
              </thead>
              <tbody id="slices-tbody"></tbody>
            </table>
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
                <div>
                  <h2>Enroll Linux Hosts, Containers &amp; Kubernetes</h2>
                  <p class="fleet-sub">Copy a pre-filled command to stream hardware and slice state from <code class="mono">open-vgpu</code> nodes every 15 seconds.</p>
                </div>
                <button type="button" class="btn btn-sm" id="enroll-seed-test-btn">Send Verification Heartbeat</button>
              </div>

              <div class="snippet-tabs" role="group" aria-label="Enrollment environment">
                <button type="button" class="btn btn-xs btn-primary" id="enroll-tab-linux">1-Line Linux Install</button>
                <button type="button" class="btn btn-xs" id="enroll-tab-cli">Existing CLI Host</button>
                <button type="button" class="btn btn-xs" id="enroll-tab-docker">Docker Run</button>
                <button type="button" class="btn btn-xs" id="enroll-tab-k8s">Kubernetes Helm</button>
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
                <span style="font-size:12px;color:var(--nd-text-muted)" id="enroll-snippet-caption">Installs libopenvgpu.so + open-vgpu CLI and links this node</span>
                <button type="button" class="btn btn-xs" id="copy-enroll-snippet-btn">Copy</button>
              </div>
              <pre class="code-well" id="enroll-code-well">curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh &amp;&amp; open-vgpu link --name prod-cluster</pre>

              <details class="nd-disclosure" style="margin-top:14px">
                <summary>Need dynamic SM switching and &gt;100% VRAM ballooning (Nodus Fabric)?</summary>
                <div class="disclosure-body">
                  <p style="font-size:12px;color:var(--nd-text-secondary);margin-bottom:8px">
                    Upgrade any linked host from static OSS fences to CUDA 12.8 Dual-Green-Context SM switching and CUDA VMM memory ballooning without restarting containers:
                  </p>
                  <pre class="code-well">open-vgpu share on --token nodus_et_YOUR_TOKEN</pre>
                </div>
              </details>
            </div>

            <div style="display:flex;flex-direction:column;gap:16px">
              <div class="panel">
                <h2>Fleet Settings</h2>
                <p class="fleet-sub" style="margin-bottom:12px">Persisted in your fleet control plane and returned to syncing nodes.</p>
                <form id="fleet-settings-form" style="display:flex;flex-direction:column;gap:10px">
                  <label class="field-stack">
                    <span>Fleet Display Name</span>
                    <input type="text" class="input input-sm" id="settings-fleet-name" maxlength="80" required>
                  </label>
                  <label class="field-stack">
                    <span>Default Slice Placement Policy</span>
                    <select class="input input-sm" id="settings-default-policy">
                      <option value="binpack">binpack (Consolidate onto active GPUs)</option>
                      <option value="spread">spread (Balance across free GPUs)</option>
                      <option value="hard_cap">hard_cap (Strict C11 VRAM + SM fence)</option>
                      <option value="green-context">green-context (Nodus Fabric dynamic SM)</option>
                      <option value="vmm-balloon">vmm-balloon (CUDA VMM overcommit)</option>
                    </select>
                  </label>
                  <div style="display:flex;justify-content:flex-end;margin-top:4px">
                    <button type="submit" class="btn btn-sm btn-primary" id="save-settings-btn">Save Settings</button>
                  </div>
                </form>
              </div>

              <div class="panel">
                <h2>Workspace Keys &amp; Sharing</h2>
                <p class="fleet-sub" style="margin-bottom:10px">Share read-only status links safely with teammates. View keys cannot modify nodes or slices.</p>
                <div class="field-stack">
                  <span>Read-Only Share URL (<code class="mono">ovgpu_vk_...</code>)</span>
                  <div class="key-row">
                    <input type="text" class="input input-sm mono" id="share-view-url-input" readonly>
                    <button type="button" class="btn btn-xs" id="copy-view-url-btn">Copy</button>
                  </div>
                </div>
                <div class="field-stack" style="margin-top:10px">
                  <span>Console Operator Key (<code class="mono">ovgpu_op_...</code>)</span>
                  <div class="key-row">
                    <input type="password" class="input input-sm mono" id="operator-key-display" readonly>
                    <button type="button" class="btn btn-xs" id="copy-operator-key-btn">Copy</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- Tab Panel 5: Real-Time Control Plane Audit & Events -->
        <section role="tabpanel" id="panel-events" aria-labelledby="tab-events" hidden>
          <div class="panel-tight" tabindex="0" role="region" aria-label="Fleet control plane audit events">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Subject</th>
                  <th>Details</th>
                  <th>Actor</th>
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
        <h2 id="connect-modal-title">Create or Connect a GPU Fleet</h2>
        <button type="button" class="nd-icon-btn" id="close-connect-modal" aria-label="Close modal">&times;</button>
      </div>

      <div class="panel" style="padding:14px 16px;background:var(--nd-surface-sunken)">
        <h3 style="margin-bottom:4px">1. Create a New Fleet Workspace</h3>
        <p style="font-size:12px;color:var(--nd-text-muted);margin-bottom:10px">
          Provisions a persistent fleet immediately with an operator key, read-only share link, and pre-filled host enrollment commands.
        </p>
        <form id="modal-create-fleet-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="text" class="input input-sm" id="modal-new-fleet-name" style="flex:1;min-width:180px" placeholder="prod-hopper-west" maxlength="80">
          <button type="submit" class="btn btn-sm btn-primary" id="modal-create-fleet-btn">Create Fleet</button>
        </form>
      </div>

      <div>
        <h3 style="margin-bottom:4px">2. Connect an Existing Fleet Key</h3>
        <p style="font-size:12px;color:var(--nd-text-muted);margin-bottom:8px">
          Paste a Console Operator Key (<code class="mono">ovgpu_op_...</code>) for full control or a Read-Only View Key (<code class="mono">ovgpu_vk_...</code>). Keys stay in <code class="mono">sessionStorage</code> and are scrubbed from URLs.
        </p>
        <form id="connect-key-form" style="display:flex;gap:8px;flex-wrap:wrap">
          <input type="password" class="input input-sm mono" id="fleet-key-input" style="flex:1;min-width:180px" placeholder="ovgpu_op_... or ovgpu_vk_..." autocomplete="off" required>
          <button type="submit" class="btn btn-sm">Connect Key</button>
        </form>
      </div>

      <details class="nd-disclosure">
        <summary>Already on a GPU server? Link from terminal via open-vgpu CLI</summary>
        <div class="disclosure-body">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
            <span style="font-size:12px;color:var(--nd-text-muted)">Registers a new fleet and prints your console link</span>
            <button type="button" class="btn btn-xs" id="copy-link-cmd-btn">Copy</button>
          </div>
          <pre class="code-well" id="link-cli-snippet">pip install -U open-vgpu &amp;&amp; open-vgpu link --name prod-cluster</pre>
        </div>
      </details>
    </div>
  </dialog>

  <!-- Schedule / Launch Fractional Slice Modal (<dialog>) -->
  <dialog class="nd-dialog" id="launcher-modal" closedby="any" aria-labelledby="launcher-title">
    <div class="dialog-inner">
      <div class="modal-head">
        <h2 id="launcher-title">Schedule Fractional GPU Slice</h2>
        <button type="button" class="nd-icon-btn" id="close-launcher-modal" aria-label="Close slice scheduler">&times;</button>
      </div>
      <p style="font-size:12px;color:var(--nd-text-muted)" id="launcher-gpu-context">Configure strict per-slice VRAM and SM compute limits.</p>

      <form id="schedule-slice-form" style="display:flex;flex-direction:column;gap:12px">
        <label class="field-stack">
          <span>Target Host &amp; Accelerator</span>
          <select class="input input-sm" id="launcher-target-select"></select>
        </label>

        <div class="form-two-col">
          <label class="field-stack">
            <span>Workload / Slice Name</span>
            <input type="text" class="input input-sm" id="launcher-name-input" value="vllm-qwen3-8b" maxlength="80" required>
          </label>
          <label class="field-stack">
            <span>Owner / Namespace</span>
            <input type="text" class="input input-sm" id="launcher-owner-input" value="serving/inference" maxlength="80">
          </label>
        </div>

        <div class="field-stack">
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <label for="launcher-mem-slider">VRAM Memory Fence</label>
            <strong class="mono" id="launcher-mem-label" style="color:var(--nd-text-primary)">12288 MiB (12.0 GiB)</strong>
          </div>
          <input type="range" id="launcher-mem-slider" min="1024" max="81920" step="1024" value="12288">
        </div>

        <div class="field-stack">
          <div style="display:flex;justify-content:space-between;align-items:baseline">
            <label for="launcher-sm-slider">SM Compute Duty-Cycle Cap</label>
            <strong class="mono" id="launcher-sm-label" style="color:var(--nd-text-primary)">50% SM</strong>
          </div>
          <input type="range" id="launcher-sm-slider" min="10" max="100" step="5" value="50">
        </div>

        <div class="form-two-col">
          <label class="field-stack">
            <span>Placement &amp; Isolation Policy</span>
            <select class="input input-sm" id="launcher-policy-select">
              <option value="hard_cap">hard_cap (Strict C11 fence)</option>
              <option value="binpack">binpack (Consolidate)</option>
              <option value="spread">spread (Balance across GPUs)</option>
              <option value="green-context">green-context (Dynamic SM)</option>
              <option value="vmm-balloon">vmm-balloon (VMM overcommit)</option>
            </select>
          </label>
          <label class="field-stack">
            <span>Entrypoint Command</span>
            <input type="text" class="input input-sm mono" id="launcher-cmd-input" value="python3 serve.py" maxlength="256">
          </label>
        </div>

        <details class="nd-disclosure">
          <summary>CLI Command &amp; Kubernetes Pod YAML (open-vgpu v0.4.0)</summary>
          <div class="disclosure-body" style="display:flex;flex-direction:column;gap:8px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:500">8-Command CLI</span>
              <button type="button" class="btn btn-xs" id="copy-launcher-cli">Copy CLI</button>
            </div>
            <pre class="code-well" id="launcher-cli-code"></pre>

            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:500">Kubernetes Pod Manifest</span>
              <button type="button" class="btn btn-xs" id="copy-launcher-k8s">Copy YAML</button>
            </div>
            <pre class="code-well" id="launcher-k8s-code"></pre>
          </div>
        </details>

        <div class="dialog-footer">
          <button type="button" class="btn btn-sm" id="cancel-launcher-btn">Cancel</button>
          <button type="submit" class="btn btn-sm btn-primary" id="submit-slice-btn">Schedule Slice</button>
        </div>
      </form>
    </div>
  </dialog>

  <!-- Cmd+K Quick Search & Action Palette (<dialog>) -->
  <dialog class="nd-dialog cmdk-modal" id="cmdk-modal" closedby="any" aria-label="Command palette">
    <div class="cmdk-search-row">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input type="search" class="cmdk-input" id="cmdk-input" placeholder="Jump to GPU, workload, node, or run an action…" autocomplete="off">
      <kbd class="nd-kbd">Esc</kbd>
    </div>
    <div class="cmdk-list" id="cmdk-list"></div>
  </dialog>

<script${nonceAttr}>
(function () {
  var SEG_COLORS = ['var(--seg-0)', 'var(--seg-1)', 'var(--seg-2)', 'var(--seg-3)', 'var(--seg-4)', 'var(--seg-5)'];
  var THEME_STORAGE_KEY = 'nd_console_theme';
  var SESSION_KEY_NAME = 'ovgpu_fleet_view_key';
  var WORKSPACES_STORAGE_KEY = 'ovgpu_saved_workspaces_v2';

  function byId(id) { return document.getElementById(id); }

  function clearChildren(el) {
    if (!el) return;
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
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

  // Fallback light-dismiss for browsers without native <dialog closedby="any">
  function wireDialogBackdropDismiss(dlg) {
    if (!dlg) return;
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

  // Saved Fleet Workspaces (keeps operator/view keys & optional local enrollment token for browser-created fleets)
  // Never stores or sends ovgpu_wt_ as a browser API bearer token.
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
        { event_id: 4, kind: 'oom.contained', severity: 'warn', actor: 'shim', subject: 'hopper-prod-01.us-west', detail: 'Contained over-limit cuMemAlloc_v2 without affecting 4 co-tenant slices on GPU 0', created_at: nowSec - 42 },
        { event_id: 3, kind: 'workload.scheduled', severity: 'info', actor: 'operator', subject: 'vllm-qwen3-32b', detail: 'Scheduled 28.0 GiB VRAM · 35% SM (green-context) on node-hopper-01 GPU 0', created_at: nowSec - 180 },
        { event_id: 2, kind: 'node.joined', severity: 'info', actor: 'node', subject: 'k8s-ampere-worker-04', detail: 'Enrolled 2 GPUs via k8s_plugin (v0.4.0)', created_at: nowSec - 540 },
        { event_id: 1, kind: 'fleet.created', severity: 'info', actor: 'operator', subject: 'Sample GPU Fleet', detail: 'Initialized sample workspace (binpack default scheduling policy)', created_at: nowSec - 900 }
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

  // Session Key & URL Fragment Scrubbing (Preserves Test #36 security contract)
  function readStoredKey() {
    try {
      if (typeof sessionStorage !== 'undefined' && sessionStorage) {
        return (sessionStorage.getItem(SESSION_KEY_NAME) || '').trim();
      }
    } catch (e) {}
    return '';
  }

  function writeStoredKey(val) {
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
        writeStoredKey(fromHash);
        return { key: fromHash, rejectedWriteToken: false };
      }
    }

    var stored = readStoredKey();
    if (stored.indexOf('ovgpu_wt_') === 0) {
      writeStoredKey('');
      return { key: '', rejectedWriteToken: true };
    }
    return { key: stored, rejectedWriteToken: false };
  }

  // Live Application State
  var fleetKey = '';
  var fleetData = makeDemoState();
  var activeTab = 'gpus';
  var activePoolModel = 'all';
  var activeEnrollTab = 'linux';
  var expandedGpus = { 'node-hopper-01::0': true };
  var pollingEnabled = true;
  var pollTimer = null;
  var tickTimer = null;
  var lastFetchedMs = 0;
  var toastTimer = null;

  function fmtGib(mb) {
    return (Number(mb || 0) / 1024).toFixed(1) + ' GiB';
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

  function fmtRelativeAge(epochSec) {
    var nowSec = Math.floor(Date.now() / 1000);
    var diff = Math.max(0, nowSec - Number(epochSec || nowSec));
    if (diff < 5) return 'just now';
    if (diff < 60) return diff + 's ago';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    return Math.floor(diff / 86400) + 'd ago';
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

  function setViewTab(tabName) {
    var tabs = ['gpus', 'workloads', 'topology', 'enroll', 'events'];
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
      filterBar.hidden = activeTab === 'enroll' || activeTab === 'events';
    }
  }

  function updateFreshnessLabel() {
    var ind = byId('freshness-indicator');
    var railConn = byId('rail-conn-line');
    var railLabel = byId('rail-conn-label');
    if (!fleetKey) {
      if (ind) ind.textContent = 'Interactive preview';
      if (railConn) railConn.setAttribute('data-live', 'false');
      if (railLabel) railLabel.textContent = 'Sample preview';
      return;
    }
    if (railConn) railConn.setAttribute('data-live', 'true');
    if (railLabel) railLabel.textContent = isOperatorCapable() ? 'Live · Operator' : 'Live · Read-only';
    if (!lastFetchedMs) {
      if (ind) ind.textContent = 'Syncing…';
      return;
    }
    var sec = Math.max(0, Math.floor((Date.now() - lastFetchedMs) / 1000));
    if (ind) {
      ind.textContent = (pollingEnabled ? 'Live · ' : 'Paused · ') + (sec <= 1 ? 'just now' : sec + 's ago');
    }
  }

  function renderWorkspaceSelect() {
    var sel = byId('fleet-workspace-select');
    if (!sel) return;
    clearChildren(sel);

    var list = loadWorkspaces();
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      var opt = el('option', '', w.name + (w.role === 'operator' ? ' (Operator)' : ' (Read-only)'));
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

    var sampleOpt = el('option', '', 'Sample Fleet (Preview)');
    sampleOpt.value = '__sample__';
    if (!fleetKey) sampleOpt.selected = true;
    sel.appendChild(sampleOpt);

    var createOpt = el('option', '', '+ Create New Fleet…');
    createOpt.value = '__create__';
    sel.appendChild(createOpt);
  }

  function buildEnrollCommand(kind) {
    var ws = findActiveWorkspace(fleetKey, fleetData && fleetData.fleet_id);
    var wt = ws && ws.enroll_token ? ws.enroll_token : '';
    var fleetName = (fleetData && !fleetData.is_demo && fleetData.name) ? fleetData.name : 'prod-gpu-fleet';
    var safeName = fleetName.replace(/[^A-Za-z0-9._-]/g, '-');
    var origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : 'https://vgpu.nodus-compute.ai';

    if (kind === 'cli') {
      return wt
        ? 'pip install -U open-vgpu && open-vgpu link --token ' + wt
        : 'pip install -U open-vgpu && open-vgpu link --name ' + safeName;
    }
    if (kind === 'docker') {
      return wt
        ? 'docker run --rm --gpus all -e OPEN_VGPU_HUB_URL=' + origin + ' ghcr.io/nodus-compute/open-vgpu:latest open-vgpu link --token ' + wt
        : 'docker run --rm --gpus all ghcr.io/nodus-compute/open-vgpu:latest open-vgpu link --name ' + safeName;
    }
    if (kind === 'k8s') {
      return [
        'helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu \\\\',
        '  --namespace kube-system \\\\',
        '  --set fleetLink.enabled=true \\\\',
        '  --set fleetLink.writeToken=' + (wt || 'ovgpu_wt_YOUR_FLEET_TOKEN')
      ].join('\\n');
    }
    return wt
      ? 'curl -fsSL ' + origin + '/install.sh | sh && open-vgpu link --token ' + wt
      : 'curl -fsSL ' + origin + '/install.sh | sh && open-vgpu link --name ' + safeName;
  }

  function renderEnrollmentPanel() {
    var tabs = ['linux', 'cli', 'docker', 'k8s'];
    var captions = {
      linux: 'Installs libopenvgpu.so + open-vgpu CLI on Linux and links this host',
      cli: 'Links an existing Python 3.10+ host running open-vgpu',
      docker: 'Streams GPU telemetry from a Docker container with NVIDIA Container Toolkit',
      k8s: 'Enrolls every GPU worker node in Kubernetes via the official Helm chart'
    };
    for (var i = 0; i < tabs.length; i++) {
      var btn = byId('enroll-tab-' + tabs[i]);
      if (btn) {
        btn.className = tabs[i] === activeEnrollTab ? 'btn btn-xs btn-primary' : 'btn btn-xs';
      }
    }
    byId('enroll-snippet-caption').textContent = captions[activeEnrollTab] || captions.linux;
    byId('enroll-code-well').textContent = buildEnrollCommand(activeEnrollTab);
    byId('empty-install-snippet').textContent = buildEnrollCommand('linux');

    var ws = findActiveWorkspace(fleetKey, fleetData && fleetData.fleet_id);
    var origin = (typeof window !== 'undefined' && window.location && window.location.origin) ? window.location.origin : 'https://vgpu.nodus-compute.ai';
    var vk = (ws && ws.view_key) ? ws.view_key : (fleetKey.indexOf('ovgpu_vk_') === 0 ? fleetKey : '');
    var op = (ws && ws.operator_key) ? ws.operator_key : (fleetKey.indexOf('ovgpu_op_') === 0 ? fleetKey : '');

    byId('share-view-url-input').value = vk ? (origin + '/fleet#key=' + vk) : 'Sample mode (create a live fleet to get a shareable URL)';
    byId('operator-key-display').value = op || (fleetData.is_demo ? 'ovgpu_op_sample_preview_mode' : '');
    byId('settings-fleet-name').value = (fleetData && fleetData.name) ? fleetData.name : '';
    byId('settings-default-policy').value = (fleetData && fleetData.default_policy) ? fleetData.default_policy : 'binpack';
    byId('save-settings-btn').disabled = !isOperatorCapable();
    byId('enroll-seed-test-btn').disabled = !isOperatorCapable();
  }

  // API Mutations & Fetching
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

  function createLiveFleet(requestedName) {
    var cleanName = String(requestedName || '').trim() || 'Production GPU Fleet';
    fetch('/api/v1/fleet/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ name: cleanName })
    }).then(function (res) {
      return res.json().then(function (body) { return { status: res.status, body: body }; });
    }).then(function (out) {
      if (!out.body || !out.body.ok) {
        showToast((out.body && out.body.error) || 'Could not create fleet', 'error');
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
      closeModal(byId('connect-modal'));
      showToast('Created live fleet "' + reg.name + '". Copy the enrollment command or send a verification heartbeat.', 'ok');
      startOrResetMode(activeAuthKey);
    }).catch(function () {
      showToast('Network error while creating fleet', 'error');
    });
  }

  function seedVerificationNode() {
    if (fleetData && fleetData.is_demo) {
      showToast('Sample fleet already includes 3 preview nodes. Click "Create Live Fleet" to test against persistent storage.', 'warn');
      return;
    }
    apiFetch('/api/v1/fleet/test-node', 'POST', {}).then(function (res) {
      return res.json();
    }).then(function (body) {
      if (!body || !body.ok) {
        showToast((body && body.error) || 'Unable to send verification heartbeat', 'error');
        return;
      }
      showToast('Enrolled verification node verify-h100-node-01 (2x H100 80GB).', 'ok');
      setViewTab('gpus');
      fetchLiveFleet();
    }).catch(function () {
      showToast('Network error while sending verification heartbeat', 'error');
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

  function releaseWorkload(sliceId, nodeId, gpuIndex) {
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
            return (s.slice_id || s.id) !== sliceId;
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

    apiFetch('/api/v1/fleet/workloads/' + encodeURIComponent(sliceId), 'DELETE')
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (!body || !body.ok) {
          showToast((body && body.error) || 'Could not release workload', 'error');
          return;
        }
        showToast('Released scheduled workload ' + sliceId + '.', 'ok');
        fetchLiveFleet();
      }).catch(function () {
        showToast('Network error releasing workload', 'error');
      });
  }

  // Slice Launcher Modal Helpers
  function populateLauncherTargets(preselectKey) {
    var sel = byId('launcher-target-select');
    if (!sel) return;
    clearChildren(sel);

    var nodes = (fleetData && fleetData.nodes) || [];
    var count = 0;
    for (var n = 0; n < nodes.length; n++) {
      var nd = nodes[n];
      var gpus = nd.gpus || [];
      for (var g = 0; g < gpus.length; g++) {
        var gpu = gpus[g];
        var key = nd.node_id + '::' + gpu.index;
        var schedNote = (nd.schedulable && nd.schedulable !== 'active') ? ' [' + nd.schedulable + ']' : '';
        var label = nd.hostname + ' · GPU ' + gpu.index + ' (' + shortGpuModel(gpu.name) + ' · ' + fmtGib(gpu.free_mb) + ' free)' + schedNote;
        var opt = el('option', '', label);
        opt.value = key;
        opt.setAttribute('data-max-mb', String(gpu.allocatable_mb || gpu.total_mb || 81920));
        opt.setAttribute('data-free-mb', String(gpu.free_mb || 24576));
        if (preselectKey && preselectKey === key) opt.selected = true;
        sel.appendChild(opt);
        count += 1;
      }
    }

    if (count === 0) {
      var queueOpt = el('option', '', 'Queue for next enrolled GPU node (GPU 0)');
      queueOpt.value = '::0';
      queueOpt.setAttribute('data-max-mb', '81920');
      queueOpt.setAttribute('data-free-mb', '81920');
      sel.appendChild(queueOpt);
    }

    syncLauncherSliderBounds();
    updateLauncherCode();
  }

  function syncLauncherSliderBounds() {
    var sel = byId('launcher-target-select');
    var memSlider = byId('launcher-mem-slider');
    if (!sel || !memSlider) return;
    var selectedOpt = sel.options && sel.options[sel.selectedIndex];
    var freeMb = selectedOpt ? Number(selectedOpt.getAttribute('data-free-mb') || 24576) : 24576;
    var maxMb = selectedOpt ? Number(selectedOpt.getAttribute('data-max-mb') || 81920) : 81920;
    var policy = byId('launcher-policy-select').value;
    var capMb = policy === 'vmm-balloon' ? Math.round(maxMb * 1.35) : Math.max(2048, freeMb || maxMb);
    memSlider.max = String(Math.max(2048, capMb));
    if (Number(memSlider.value) > capMb) {
      memSlider.value = String(Math.max(1024, Math.floor(capMb / 1024) * 1024));
    }
  }

  function updateLauncherCode() {
    var sel = byId('launcher-target-select');
    var targetVal = (sel && sel.value) || '::0';
    var parts = targetVal.split('::');
    var nodeId = parts[0] || '';
    var gpuIdx = Number(parts[1] || 0);
    var memMb = Number(byId('launcher-mem-slider').value || 12288);
    var smPct = Number(byId('launcher-sm-slider').value || 50);
    var name = (byId('launcher-name-input').value || 'vllm-worker').trim().replace(/[^A-Za-z0-9._-]/g, '-');
    var policy = byId('launcher-policy-select').value || 'hard_cap';
    var cmd = (byId('launcher-cmd-input').value || 'python3 serve.py').trim();

    var gibExact = (memMb / 1024).toFixed(1);
    var memFlag = (memMb % 1024 === 0) ? (memMb / 1024) + 'g' : memMb + 'm';
    byId('launcher-mem-label').textContent = memMb + ' MiB (' + gibExact + ' GiB)';
    byId('launcher-sm-label').textContent = smPct + '% SM';
    byId('launcher-gpu-context').textContent = nodeId
      ? ('Target: ' + nodeId + ' · GPU ' + gpuIdx + ' · Policy: ' + policy)
      : ('Target: First available GPU node · Policy: ' + policy);

    byId('launcher-cli-code').textContent =
      'open-vgpu run -g ' + gpuIdx + ' -m ' + memFlag + ' --sm ' + smPct + '% -- ' + cmd;

    byId('launcher-k8s-code').textContent = [
      'apiVersion: v1',
      'kind: Pod',
      'metadata:',
      '  name: ' + name.toLowerCase(),
      '  annotations:',
      '    open-vgpu.io/policy: "' + policy + '"',
      'spec:',
      '  containers:',
      '    - name: workload',
      '      image: nvcr.io/nvidia/pytorch:25.01-py3',
      '      command: ["sh", "-lc", ' + JSON.stringify(cmd) + ']',
      '      resources:',
      '        limits:',
      '          open-vgpu.io/vgpu: "1"',
      '          open-vgpu.io/vgpu-memory: "' + memMb + '"',
      '          open-vgpu.io/vgpu-cores: "' + smPct + '"'
    ].join('\\n');

    var submitBtn = byId('submit-slice-btn');
    if (submitBtn) {
      submitBtn.disabled = !isOperatorCapable();
      submitBtn.textContent = fleetData && fleetData.is_demo ? 'Schedule in Sample Fleet' : 'Schedule Slice';
    }
  }

  function openSliceLauncher(nodeId, gpuIdx) {
    var key = nodeId !== undefined && gpuIdx !== undefined ? (nodeId + '::' + gpuIdx) : '';
    populateLauncherTargets(key);
    openModal(byId('launcher-modal'));
  }

  // Rendering Functions (Strictly DOM createElement + textContent)
  function buildSiliconBar(gpu) {
    var wrap = el('div', 'vram-cell-wrap');
    var totalMb = Math.max(1, Number(gpu.allocatable_mb || gpu.total_mb || 1));
    var reservedMb = Number(gpu.reserved_mb || 0);
    var slices = gpu.slices || [];
    var pct = Math.min(100, Math.round((reservedMb / totalMb) * 100));

    var meta = el('div', 'vram-bar-meta');
    meta.appendChild(el('strong', '', fmtGib(reservedMb) + ' / ' + fmtGib(totalMb)));
    meta.appendChild(el('span', '', slices.length + (slices.length === 1 ? ' slice · ' : ' slices · ') + pct + '%'));
    wrap.appendChild(meta);

    var bar = el('div', 'silicon-bar');
    for (var i = 0; i < slices.length; i++) {
      var sl = slices[i];
      var sMb = Number(sl.reserved_mb || sl.mem_limit_mb || 0);
      var wPct = Math.max(2, Math.min(100, (sMb / totalMb) * 100));
      var seg = el('div', 'silicon-seg');
      seg.style.width = wPct.toFixed(2) + '%';
      seg.style.background = SEG_COLORS[i % SEG_COLORS.length];
      seg.setAttribute('title', (sl.name || sl.slice_id) + ' · ' + fmtGib(sMb));
      bar.appendChild(seg);
    }
    wrap.appendChild(bar);
    return wrap;
  }

  function makeStatusChip(online, schedulable, healthy) {
    if (healthy === false) return el('span', 'chip chip-crit', 'Fault');
    if (!online) return el('span', 'chip chip-crit', 'Stale');
    if (schedulable === 'cordoned') return el('span', 'chip chip-warn', 'Cordoned');
    if (schedulable === 'draining') return el('span', 'chip chip-warn', 'Draining');
    return el('span', 'chip chip-ok', 'Healthy');
  }

  function renderFleet() {
    if (!fleetData) return;
    var sum = fleetData.summary || {};
    var nodes = fleetData.nodes || [];
    var events = fleetData.events || [];
    var isDemo = Boolean(fleetData.is_demo);

    renderWorkspaceSelect();

    // Header & Context Badges
    byId('fleet-title').textContent = fleetData.name || 'GPU Fleet';
    var badge = byId('cluster-mode-badge');
    if (isDemo) {
      badge.className = 'chip';
      badge.textContent = 'Sample Preview · ' + (sum.nodes_total || 0) + ' Nodes · ' + (sum.physical_gpus || 0) + ' GPUs';
      byId('fleet-subtitle').textContent = 'Interactive sample fleet. Click any GPU row to inspect slices, schedule a test slice, or create a live fleet in one click.';
    } else {
      var opMode = isOperatorCapable();
      badge.className = opMode ? 'chip chip-ok' : 'chip';
      badge.textContent = (opMode ? 'Live · Operator' : 'Live · Read-Only') + ' · ' + (sum.nodes_online || 0) + '/' + (sum.nodes_total || 0) + ' Nodes';
      byId('fleet-subtitle').textContent = 'Fleet ID ' + fleetData.fleet_id + ' · Default policy: ' + (fleetData.default_policy || 'binpack');
    }

    byId('sample-onboarding-bar').hidden = !isDemo;
    byId('empty-fleet-quickstart').hidden = isDemo || nodes.length > 0;
    byId('disconnect-key-btn').hidden = isDemo;
    byId('copy-share-link-btn').hidden = isDemo;
    byId('toggle-poll-btn').hidden = isDemo;

    // Quiet Horizontal Summary Metrics
    byId('m-nodes').textContent = String(sum.nodes_online || 0) + '/' + String(sum.nodes_total || 0);
    byId('m-nodes-sub').textContent = sum.nodes_cordoned ? (sum.nodes_cordoned + ' cordoned') : 'Active heartbeats';
    byId('m-gpus').textContent = String(sum.physical_gpus || 0);
    byId('m-gpus-sub').textContent = fmtGib(sum.total_vram_mb || 0) + ' total HBM';
    byId('m-slices').textContent = String(sum.active_slices || 0);
    byId('m-slices-sub').textContent = fmtGib(sum.reserved_vram_mb || 0) + ' reserved';
    byId('m-density').textContent = Number(sum.packing_ratio || 0).toFixed(2) + '×';
    byId('m-stranded').textContent = fmtGib(sum.stranded_vram_mb || 0);
    byId('m-savings').textContent = '$' + Number(sum.estimated_hourly_savings_usd || 0).toFixed(2) + '/hr';
    byId('m-savings-sub').textContent = (sum.contained_denials || 0) + ' OOMs fenced';

    // Tab & Sidebar Counts
    byId('tab-count-gpus').textContent = String(sum.physical_gpus || 0);
    byId('tab-count-slices').textContent = String(sum.active_slices || 0);
    byId('tab-count-nodes').textContent = String(nodes.length);
    byId('tab-count-events').textContent = String(events.length);
    byId('nav-badge-gpus').textContent = String(sum.physical_gpus || 0);
    byId('nav-badge-slices').textContent = String(sum.active_slices || 0);
    byId('nav-badge-nodes').textContent = String(nodes.length);
    byId('nav-badge-events').textContent = String(events.length);

    // Accelerator Pools Strip
    var poolCounts = {};
    var poolFreeMb = {};
    var poolOrder = [];
    for (var n = 0; n < nodes.length; n++) {
      var ng = nodes[n].gpus || [];
      for (var g = 0; g < ng.length; g++) {
        var model = shortGpuModel(ng[g].name);
        if (!poolCounts[model]) {
          poolCounts[model] = 0;
          poolFreeMb[model] = 0;
          poolOrder.push(model);
        }
        poolCounts[model] += 1;
        poolFreeMb[model] += Number(ng[g].free_mb || 0);
      }
    }
    var poolStrip = byId('gpu-pool-strip');
    clearChildren(poolStrip);
    poolOrder.forEach(function (modelName) {
      var pill = el('button', 'pool-pill');
      pill.type = 'button';
      pill.setAttribute('data-active', activePoolModel === modelName ? 'true' : 'false');
      pill.appendChild(el('strong', '', modelName));
      pill.appendChild(el('span', 'mono', ' · ' + poolCounts[modelName] + '× · ' + fmtGib(poolFreeMb[modelName]) + ' free'));
      pill.addEventListener('click', function () {
        activePoolModel = activePoolModel === modelName ? 'all' : modelName;
        renderFleet();
      });
      poolStrip.appendChild(pill);
    });
    if (byId('reset-pool-filter-btn')) {
      byId('reset-pool-filter-btn').hidden = activePoolModel === 'all';
    }

    // Quiet Stranded VRAM / Dynamic SM Capacity Callout
    var advisor = byId('fabric-advisor');
    if (advisor) {
      var strandedMb = Number(sum.stranded_vram_mb || 0);
      var activeSlices = Number(sum.active_slices || 0);
      if (strandedMb > 0 || activeSlices >= 4) {
        advisor.hidden = false;
        byId('fabric-advisor-text').textContent =
          fmtGib(strandedMb) + ' of stranded HBM across active GPUs can be reclaimed via Nodus Fabric CUDA VMM ballooning and Dual-Green-Context SM switching.';
      } else {
        advisor.hidden = true;
      }
    }

    // Host Node Filter Options
    var hostSel = byId('table-node-filter');
    var prevHost = hostSel ? hostSel.value : 'all';
    if (hostSel) {
      clearChildren(hostSel);
      var optAll = el('option', '', 'All Hosts');
      optAll.value = 'all';
      hostSel.appendChild(optAll);
      for (var h = 0; h < nodes.length; h++) {
        var ho = el('option', '', nodes[h].hostname);
        ho.value = nodes[h].node_id;
        if (nodes[h].node_id === prevHost) ho.selected = true;
        hostSel.appendChild(ho);
      }
    }

    var searchQ = ((byId('fleet-search') && byId('fleet-search').value) || '').toLowerCase().trim();
    var availFilter = (byId('node-filter') && byId('node-filter').value) || 'all';
    var hostFilter = (hostSel && hostSel.value) || 'all';

    // 1. Render GPUs & Nodes Table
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

        var tr = el('tr', 'row-clickable');
        tr.addEventListener('click', function () {
          expandedGpus[rowKey] = !expandedGpus[rowKey];
          renderFleet();
        });

        var tdGpu = el('td');
        tdGpu.setAttribute('data-label', 'Accelerator');
        tdGpu.appendChild(el('strong', '', 'GPU ' + gpu.index + ' · ' + modelShort));
        var uuidSub = el('div', 'mono', String(gpu.uuid || '').slice(0, 22));
        uuidSub.style.color = 'var(--nd-text-muted)';
        tdGpu.appendChild(uuidSub);
        tr.appendChild(tdGpu);

        var tdHost = el('td');
        tdHost.setAttribute('data-label', 'Host Node');
        tdHost.appendChild(el('strong', '', nd.hostname));
        var surfSub = el('div', '', nd.surface + ' · v' + nd.version + (nd.label ? ' · ' + nd.label : ''));
        surfSub.style.fontSize = '12px';
        surfSub.style.color = 'var(--nd-text-muted)';
        tdHost.appendChild(surfSub);
        tr.appendChild(tdHost);

        var tdStatus = el('td');
        tdStatus.setAttribute('data-label', 'Status');
        tdStatus.appendChild(makeStatusChip(nd.online !== false, nd.schedulable || 'active', gpu.healthy));
        tr.appendChild(tdStatus);

        var tdVram = el('td');
        tdVram.setAttribute('data-label', 'VRAM Allocation');
        tdVram.appendChild(buildSiliconBar(gpu));
        tr.appendChild(tdVram);

        var tdTherm = el('td', 'num-cell');
        tdTherm.setAttribute('data-label', 'SM & Thermals');
        tdTherm.appendChild(el('strong', '', Math.round(Number(gpu.utilization_pct || 0)) + '% util'));
        var tempLine = el('div', '', (gpu.temperature_c ? Math.round(gpu.temperature_c) + '°C' : '—') + (gpu.power_w ? ' · ' + Math.round(gpu.power_w) + 'W' : ''));
        tempLine.style.fontSize = '12px';
        tempLine.style.color = 'var(--nd-text-muted)';
        tdTherm.appendChild(tempLine);
        tr.appendChild(tdTherm);

        var tdAct = el('td', 'action-col');
        var addBtn = el('button', 'btn btn-xs', '+ Slice');
        addBtn.type = 'button';
        addBtn.disabled = nd.schedulable && nd.schedulable !== 'active';
        addBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          openSliceLauncher(nd.node_id, gpu.index);
        });
        tdAct.appendChild(addBtn);
        tr.appendChild(tdAct);

        gpusTbody.appendChild(tr);

        if (isExpanded) {
          var expTr = el('tr', 'detail-expand-row');
          var expTd = el('td');
          expTd.colSpan = 6;

          var dHead = el('div', 'drawer-head');
          dHead.appendChild(el('strong', '', 'Fractional Slices on ' + nd.hostname + ' · GPU ' + gpu.index + ' (' + fmtGib(gpu.free_mb) + ' free HBM)'));
          var dActions = el('div', '');
          dActions.style.display = 'flex';
          dActions.style.gap = '6px';

          var nextSched = nd.schedulable === 'cordoned' ? 'active' : 'cordoned';
          var cordonBtn = el('button', 'btn btn-xs', nd.schedulable === 'cordoned' ? 'Uncordon Host' : 'Cordon Host');
          cordonBtn.type = 'button';
          cordonBtn.disabled = !isOperatorCapable();
          cordonBtn.addEventListener('click', function () {
            updateNodeSchedulable(nd.node_id, nextSched);
          });
          dActions.appendChild(cordonBtn);

          var launchHereBtn = el('button', 'btn btn-xs btn-primary', '+ Schedule Slice on GPU ' + gpu.index);
          launchHereBtn.type = 'button';
          launchHereBtn.disabled = !isOperatorCapable() || (nd.schedulable && nd.schedulable !== 'active');
          launchHereBtn.addEventListener('click', function () {
            openSliceLauncher(nd.node_id, gpu.index);
          });
          dActions.appendChild(launchHereBtn);
          dHead.appendChild(dActions);
          expTd.appendChild(dHead);

          if (slices.length === 0) {
            expTd.appendChild(el('p', '', 'No active fractional slices on this accelerator. Click "+ Schedule Slice" to allocate a fenced partition.'));
          } else {
            var sGrid = el('div', 'drawer-slices-grid');
            slices.forEach(function (sl, idx) {
              var sCard = el('div', 'slice-mini-card');
              var sTop = el('div', 'slice-mini-top');
              var leftWrap = el('div', '');
              leftWrap.style.display = 'flex';
              leftWrap.style.alignItems = 'center';
              leftWrap.style.gap = '7px';
              var sw = el('span', 'slice-swatch');
              sw.style.background = SEG_COLORS[idx % SEG_COLORS.length];
              leftWrap.appendChild(sw);
              leftWrap.appendChild(el('strong', '', sl.name || sl.slice_id));
              sTop.appendChild(leftWrap);
              sTop.appendChild(el('span', 'chip', sl.state || 'running'));
              sCard.appendChild(sTop);

              var sMeta = el('div', '', fmtGib(sl.reserved_mb || sl.mem_limit_mb) + ' VRAM · ' + (sl.compute_pct || 0) + '% SM · ' + (sl.policy || 'hard_cap'));
              sMeta.style.fontSize = '12px';
              sMeta.style.color = 'var(--nd-text-secondary)';
              sCard.appendChild(sMeta);

              var sFoot = el('div', 'slice-mini-top');
              var ownerTxt = el('span', 'mono', sl.owner || 'local');
              ownerTxt.style.color = 'var(--nd-text-muted)';
              sFoot.appendChild(ownerTxt);

              if (isOperatorCapable() && (isDemo || sl.source === 'console' || sl.state === 'scheduled')) {
                var relBtn = el('button', 'btn btn-xs text-danger', 'Release');
                relBtn.type = 'button';
                relBtn.addEventListener('click', function () {
                  releaseWorkload(sl.workload_id || sl.slice_id || sl.id, nd.node_id, gpu.index);
                });
                sFoot.appendChild(relBtn);
              }
              sCard.appendChild(sFoot);
              sGrid.appendChild(sCard);
            });
            expTd.appendChild(sGrid);
          }

          expTr.appendChild(expTd);
          gpusTbody.appendChild(expTr);
        }
      });
    });

    if (renderedGpuRows === 0) {
      var emptyTr = el('tr');
      var emptyTd = el('td', 'empty-cell', nodes.length === 0 ? 'No GPU hosts enrolled yet. Run open-vgpu link or click "Send Verification Heartbeat" above.' : 'No accelerators match your current filter.');
      emptyTd.colSpan = 6;
      emptyTr.appendChild(emptyTd);
      gpusTbody.appendChild(emptyTr);
    }

    // 2. Render Workloads & Slices Table (including any queued console workloads waiting for first node)
    var slicesTbody = byId('slices-tbody');
    clearChildren(slicesTbody);
    var extraQueued = (fleetData.workloads || []).filter(function (w) { return !w.node_id; });
    extraQueued.forEach(function (w) {
      flatSlices.unshift({
        node: { node_id: '', hostname: 'Pending first host' },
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
      tdName.appendChild(el('strong', '', sl.name || sl.slice_id));
      var idLine = el('div', 'mono', sl.slice_id || sl.id || '');
      idLine.style.color = 'var(--nd-text-muted)';
      tdName.appendChild(idLine);
      tr.appendChild(tdName);

      var tdOwner = el('td', 'mono', sl.owner || 'local');
      tdOwner.setAttribute('data-label', 'Owner');
      tr.appendChild(tdOwner);

      var tdTarget = el('td', '', nd.hostname + ' · GPU ' + gpu.index);
      tdTarget.setAttribute('data-label', 'Host & GPU');
      tr.appendChild(tdTarget);

      var resMb = Number(sl.reserved_mb || sl.mem_limit_mb || 0);
      var usedMb = Number(sl.used_mb || sl.mem_used_mb || 0);
      var tdMem = el('td', '', fmtGib(resMb) + (usedMb > 0 ? ' (' + fmtGib(usedMb) + ' used)' : ' reserved'));
      tdMem.setAttribute('data-label', 'VRAM Fence');
      tr.appendChild(tdMem);

      var tdSm = el('td', 'num-cell', (sl.compute_pct || 0) + '%');
      tdSm.setAttribute('data-label', 'SM Limit');
      tr.appendChild(tdSm);

      var tdPol = el('td');
      tdPol.setAttribute('data-label', 'Policy & State');
      var stChip = el('span', sl.state === 'scheduled' ? 'chip chip-warn' : 'chip chip-ok', (sl.state || 'running') + ' · ' + (sl.policy || 'hard_cap'));
      tdPol.appendChild(stChip);
      tr.appendChild(tdPol);

      var tdSAct = el('td', 'action-col');
      var copyCmdBtn = el('button', 'btn btn-xs', 'Copy CLI');
      copyCmdBtn.type = 'button';
      copyCmdBtn.addEventListener('click', function () {
        var memFlag = (resMb % 1024 === 0 && resMb > 0) ? (resMb / 1024) + 'g' : resMb + 'm';
        var cliStr = 'open-vgpu run -g ' + gpu.index + ' -m ' + memFlag + ' --sm ' + (sl.compute_pct || 50) + '% -- ' + (sl.command || 'python3 train.py');
        copyWithFeedback(cliStr, copyCmdBtn, 'Copy CLI');
      });
      tdSAct.appendChild(copyCmdBtn);

      if (isOperatorCapable() && (isDemo || sl.source === 'console' || sl.state === 'scheduled')) {
        var stopBtn = el('button', 'btn btn-xs text-danger', 'Release');
        stopBtn.type = 'button';
        stopBtn.style.marginLeft = '6px';
        stopBtn.addEventListener('click', function () {
          releaseWorkload(sl.workload_id || sl.slice_id || sl.id, nd.node_id, gpu.index);
        });
        tdSAct.appendChild(stopBtn);
      }
      tr.appendChild(tdSAct);
      slicesTbody.appendChild(tr);
    });

    if (renderedSlices === 0) {
      var emptySTr = el('tr');
      var emptySTd = el('td', 'empty-cell', 'No workloads or slices active. Click "+ New Slice" in the top bar to schedule a fractional GPU workload.');
      emptySTd.colSpan = 7;
      emptySTr.appendChild(emptySTd);
      slicesTbody.appendChild(emptySTr);
    }

    // 3. Render Nodes & Topology Cards
    var nodesContainer = byId('nodes-container');
    clearChildren(nodesContainer);
    if (nodes.length === 0) {
      var emptyNodeCard = el('div', 'panel', 'No hosts enrolled in this fleet yet. Switch to Enrollment & Keys or click "Send Verification Heartbeat" to add a host.');
      emptyNodeCard.style.color = 'var(--nd-text-muted)';
      nodesContainer.appendChild(emptyNodeCard);
    } else {
      nodes.forEach(function (nd) {
        if (hostFilter !== 'all' && nd.node_id !== hostFilter) return;
        var card = el('article', 'node-card');
        var head = el('div', 'node-card-head');

        var meta = el('div', 'node-head-meta');
        meta.appendChild(el('strong', '', nd.hostname));
        meta.appendChild(makeStatusChip(nd.online !== false, nd.schedulable || 'active', true));
        meta.appendChild(el('span', 'chip', nd.surface + ' · v' + nd.version));
        if (nd.tier === 'fabric_shared' || nd.tier === 'fabric_enterprise') {
          meta.appendChild(el('span', 'chip', 'Nodus Fabric'));
        }
        if (nd.label) {
          meta.appendChild(el('span', 'chip', nd.label));
        }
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
          var tTitle = el('div', '');
          tTitle.appendChild(el('strong', '', 'GPU ' + gpu.index + ' · ' + shortGpuModel(gpu.name)));
          var numaTxt = el('div', 'mono', 'NUMA ' + (gpu.numa_node || 0) + ' · ' + Math.round(gpu.utilization_pct || 0) + '% SM');
          numaTxt.style.color = 'var(--nd-text-muted)';
          tTitle.appendChild(numaTxt);
          tHead.appendChild(tTitle);

          var tBtn = el('button', 'btn btn-xs', '+ Slice');
          tBtn.type = 'button';
          tBtn.disabled = !isOperatorCapable() || (nd.schedulable && nd.schedulable !== 'active');
          tBtn.addEventListener('click', function () {
            openSliceLauncher(nd.node_id, gpu.index);
          });
          tHead.appendChild(tBtn);
          tile.appendChild(tHead);

          tile.appendChild(buildSiliconBar(gpu));

          var leg = el('div', 'legend-pills');
          var gSlices = gpu.slices || [];
          if (gSlices.length === 0) {
            leg.appendChild(el('span', 'legend-pill', fmtGib(gpu.free_mb) + ' unallocated'));
          } else {
            gSlices.forEach(function (sl, idx) {
              var lp = el('span', 'legend-pill');
              var dot = el('span', 'slice-swatch');
              dot.style.background = SEG_COLORS[idx % SEG_COLORS.length];
              lp.appendChild(dot);
              lp.appendChild(el('span', '', (sl.name || sl.slice_id) + ' (' + fmtGib(sl.reserved_mb || sl.mem_limit_mb) + ')'));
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

    // 4. Render Enrollment & Keys
    renderEnrollmentPanel();

    // 5. Render Audit & Events Timeline
    var eventsTbody = byId('events-tbody');
    clearChildren(eventsTbody);
    if (events.length === 0) {
      var evEmptyTr = el('tr');
      var evEmptyTd = el('td', 'empty-cell', 'No control-plane events recorded yet.');
      evEmptyTd.colSpan = 5;
      evEmptyTr.appendChild(evEmptyTd);
      eventsTbody.appendChild(evEmptyTr);
    } else {
      events.forEach(function (ev) {
        var tr = el('tr');
        var tdTime = el('td', 'mono', fmtRelativeAge(ev.created_at));
        tdTime.setAttribute('data-label', 'Time');
        tr.appendChild(tdTime);

        var tdKind = el('td');
        tdKind.setAttribute('data-label', 'Event');
        var kCls = ev.severity === 'warn' ? 'chip chip-warn' : ev.severity === 'error' ? 'chip chip-crit' : 'chip';
        tdKind.appendChild(el('span', kCls, ev.kind));
        tr.appendChild(tdKind);

        var tdSub = el('td');
        tdSub.setAttribute('data-label', 'Subject');
        tdSub.appendChild(el('strong', '', ev.subject || '—'));
        tr.appendChild(tdSub);

        var tdDet = el('td', '', ev.detail || '');
        tdDet.setAttribute('data-label', 'Details');
        tr.appendChild(tdDet);

        var tdAct = el('td', 'mono', ev.actor || 'system');
        tdAct.setAttribute('data-label', 'Actor');
        tr.appendChild(tdAct);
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
    }
  }

  // Command Palette (Cmd+K / Ctrl+K)
  function renderCmdkList() {
    var listEl = byId('cmdk-list');
    if (!listEl) return;
    clearChildren(listEl);
    var q = ((byId('cmdk-input') && byId('cmdk-input').value) || '').toLowerCase().trim();

    var items = [
      { label: 'Schedule Fractional GPU Slice', hint: 'Action', run: function () { openSliceLauncher(); } },
      { label: 'Create New Live Fleet Workspace', hint: 'Action', run: function () { openModal(byId('connect-modal')); } },
      { label: 'View GPUs & Nodes Inventory', hint: 'View', run: function () { setViewTab('gpus'); } },
      { label: 'View Workloads & Slices', hint: 'View', run: function () { setViewTab('workloads'); } },
      { label: 'View Host Nodes & Topology', hint: 'View', run: function () { setViewTab('topology'); } },
      { label: 'Open Enrollment Commands & Keys', hint: 'View', run: function () { setViewTab('enroll'); } },
      { label: 'Open Audit & Control-Plane Events', hint: 'View', run: function () { setViewTab('events'); } },
      { label: 'Toggle Light / Dark Console Theme', hint: 'Preference', run: function () { applyTheme(currentTheme === 'dark' ? 'light' : 'dark'); } }
    ];

    var nodes = (fleetData && fleetData.nodes) || [];
    nodes.forEach(function (nd) {
      items.push({
        label: 'Host · ' + nd.hostname + ' (' + (nd.schedulable || 'active') + ')',
        hint: 'Jump to Host',
        run: function () {
          setViewTab('topology');
          if (byId('table-node-filter')) byId('table-node-filter').value = nd.node_id;
          renderFleet();
        }
      });
      (nd.gpus || []).forEach(function (gpu) {
        items.push({
          label: 'Schedule slice on ' + nd.hostname + ' · GPU ' + gpu.index + ' (' + shortGpuModel(gpu.name) + ')',
          hint: fmtGib(gpu.free_mb) + ' free',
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

  // Event Listeners Wiring
  byId('theme-toggle-btn').addEventListener('click', function () {
    applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
  });

  byId('reset-pool-filter-btn').addEventListener('click', function () {
    activePoolModel = 'all';
    renderFleet();
  });

  byId('fabric-advisor-btn').addEventListener('click', function () {
    setViewTab('enroll');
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

  ['gpus', 'workloads', 'topology', 'enroll', 'events'].forEach(function (t) {
    byId('tab-' + t).addEventListener('click', function () { setViewTab(t); });
    byId('nav-' + t).addEventListener('click', function () {
      setViewTab(t);
      var shell = byId('nd-app-shell');
      if (shell && shell.classList) shell.classList.remove('mobile-nav-open');
    });
  });

  byId('fleet-workspace-select').addEventListener('change', function () {
    var val = this.value;
    if (val === '__create__') {
      renderWorkspaceSelect();
      openModal(byId('connect-modal'));
      return;
    }
    if (val === '__sample__') {
      writeStoredKey('');
      fleetKey = '';
      scrubLocationHash();
      startOrResetMode('');
      return;
    }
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

  byId('copy-empty-install-btn').addEventListener('click', function () {
    copyWithFeedback(byId('empty-install-snippet').textContent, this, 'Copy Command');
  });

  ['linux', 'cli', 'docker', 'k8s'].forEach(function (kind) {
    byId('enroll-tab-' + kind).addEventListener('click', function () {
      activeEnrollTab = kind;
      renderEnrollmentPanel();
    });
  });

  byId('copy-enroll-snippet-btn').addEventListener('click', function () {
    copyWithFeedback(byId('enroll-code-well').textContent, this, 'Copy');
  });

  byId('copy-view-url-btn').addEventListener('click', function () {
    copyWithFeedback(byId('share-view-url-input').value, this, 'Copy');
  });

  byId('copy-share-link-btn').addEventListener('click', function () {
    copyWithFeedback(byId('share-view-url-input').value, this, 'Copy Read-Only Link');
  });

  byId('copy-operator-key-btn').addEventListener('click', function () {
    copyWithFeedback(byId('operator-key-display').value, this, 'Copy');
  });

  byId('fleet-settings-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var nextName = (byId('settings-fleet-name').value || '').trim();
    var nextPolicy = byId('settings-default-policy').value;
    if (!nextName) return;

    if (fleetData && fleetData.is_demo) {
      fleetData.name = nextName;
      fleetData.default_policy = nextPolicy;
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
    writeStoredKey('');
    fleetKey = '';
    scrubLocationHash();
    startOrResetMode('');
  });

  byId('fallback-demo-btn').addEventListener('click', function () {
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
    closeModal(byId('connect-modal'));
    scrubLocationHash();
    startOrResetMode(val);
  });

  // Slice Scheduler Modal Listeners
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
    copyWithFeedback(byId('launcher-cli-code').textContent, this, 'Copy CLI');
  });
  byId('copy-launcher-k8s').addEventListener('click', function () {
    copyWithFeedback(byId('launcher-k8s-code').textContent, this, 'Copy YAML');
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
      if (nodeId) expandedGpus[nodeId + '::' + gpuIdx] = true;
      closeModal(byId('launcher-modal'));
      showToast('Scheduled "' + name + '" (' + fmtGib(memMb) + ' · ' + smPct + '% SM).', 'ok');
      fetchLiveFleet();
    }).catch(function () {
      showToast('Network error scheduling slice', 'error');
    });
  });

  // Cmd+K Listeners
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
