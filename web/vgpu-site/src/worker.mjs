// Cloudflare Worker + SQLite Durable Object backend for https://vgpu.nodus-compute.ai
// Pure zero-dependency ES Module (.mjs). Never stores raw client IP addresses.

import { INSTALL_SH } from "./install_script.mjs";
import { NODUS_MARK_SVG, NODUS_FONTS_OFL_TXT, getFontBytes } from "./ui_assets.mjs";
import { renderLandingHTML } from "./ui_landing.mjs";
import { renderFleetHTML, renderTelemetryDocsHTML } from "./ui_fleet.mjs";
import {
  renderGuidesIndexHTML,
  renderGuideDetailHTML,
  renderGuideNotFoundHTML,
  renderRobotsTxt,
  renderSitemapXml,
  renderLlmsTxt,
  renderLlmsFullTxt,
} from "./ui_guides.mjs";

const TELEMETRY_SCHEMA = "open_vgpu.telemetry.v1";
const FLEET_NODE_SCHEMA = "open_vgpu.fleet.node.v1";

const MAX_TELEMETRY_BYTES = 32 * 1024;
const MAX_FLEET_SYNC_BYTES = 256 * 1024;
const MAX_REGISTER_BYTES = 16 * 1024;
const MAX_CONTROL_BYTES = 16 * 1024;
const MAX_NODES_PER_FLEET = 256;
const MAX_WORKLOADS_PER_FLEET = 256;
const MAX_EVENTS_PER_FLEET = 100;
const MAX_ENROLL_TOKENS_PER_FLEET = 32;
const NODE_ONLINE_WINDOW_SEC = 180;
const STALE_RETENTION_SEC = 90 * 86400;
const MODEL_SAMPLE_LIMIT = 10000;
const DEFAULT_MAX_INSTALLS_ROWS = 200000;
const DEFAULT_MAX_FLEETS_ROWS = 50000;
const DEFAULT_PING_RATE_PER_MIN = 120;
const DEFAULT_REGISTER_RATE_PER_MIN = 30;
const RATE_WINDOW_SEC = 60;
const VIEW_KEY_HMAC_DOMAIN = "open-vgpu.view-key.v1";
const OPERATOR_KEY_HMAC_DOMAIN = "open-vgpu.operator-key.v1";

const ALLOWED_FLEET_POLICIES = new Set([
  "binpack",
  "spread",
  "hard_cap",
  "green-context",
  "vmm-balloon",
]);
const ALLOWED_NODE_SCHEDULABLE = new Set(["active", "cordoned", "draining"]);

const ALLOWED_SURFACES = new Set(["cli", "k8s_plugin", "daemon", "ui", "fleet_link"]);
const ALLOWED_TIERS = new Set(["oss", "fabric_shared", "fabric_enterprise"]);
const INSTALL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;

const BOT_OR_CI_UA_RE =
  /bot|spider|crawler|slurp|bingpreview|facebookexternalhit|uptimerobot|pingdom|statuscake|datadog|prometheus|kube-probe|healthcheck|github-actions|gitlab-ci|circleci|buildkite|jenkins|travis/i;

const PUBLIC_CORS_PATHS = new Set([
  "/api/v1/telemetry/public",
  "/llms.txt",
  "/llms-full.txt",
  "/install.sh",
]);

const PUBLIC_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

const BASE_SECURITY_HEADERS = {
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function isPublicCorsPath(pathname) {
  return PUBLIC_CORS_PATHS.has(pathname);
}

function generateCspNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function buildHtmlCsp(nonce) {
  const nonceDirective = nonce ? ` 'nonce-${nonce}'` : "";
  return [
    "default-src 'self'",
    `script-src 'self'${nonceDirective} https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self' https://vgpu.nodus-compute.ai https://cloudflareinsights.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function htmlResponse(html, status = 200, extraHeaders = {}, nonce = "") {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": buildHtmlCsp(nonce),
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function randomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function sha256HexSync(input) {
  const msg = encoder.encode(String(input));
  const bitLen = msg.length * 8;
  const paddedLen = ((msg.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(msg);
  buf[msg.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => (v >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(input)));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function hmacSha256Hex(secretKey, message) {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(String(secretKey)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(String(message)));
  const bytes = new Uint8Array(sig);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function deriveViewKey(writeToken) {
  const macHex = await hmacSha256Hex(writeToken, VIEW_KEY_HMAC_DOMAIN);
  return "ovgpu_vk_" + macHex.slice(0, 48);
}

async function deriveOperatorKey(writeToken) {
  const macHex = await hmacSha256Hex(writeToken, OPERATOR_KEY_HMAC_DOMAIN);
  return "ovgpu_op_" + macHex.slice(0, 48);
}

function timingSafeEqualBytes(a, b) {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  if (typeof crypto?.subtle?.timingSafeEqual === "function") {
    return crypto.subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function constantTimeBearerMatch(authHeader, expectedSecret) {
  if (typeof expectedSecret !== "string" || expectedSecret.length === 0) {
    return false;
  }
  if (
    typeof authHeader !== "string" ||
    authHeader.length > 512 ||
    !authHeader.startsWith("Bearer ")
  ) {
    return false;
  }
  const candidate = authHeader.slice(7).trim();
  if (candidate.length === 0) {
    return false;
  }
  const [candHashBuf, expHashBuf] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(expectedSecret)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(candHashBuf), new Uint8Array(expHashBuf));
}

function extractBearerToken(request) {
  const hdr = request.headers.get("authorization") || "";
  if (!hdr.startsWith("Bearer ")) return null;
  const tok = hdr.slice(7).trim();
  return tok.length > 0 ? tok : null;
}

async function readBoundedBodyText(request, maxBytes) {
  const clHeader = request.headers.get("content-length");
  if (clHeader !== null) {
    const cl = Number(clHeader);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return { ok: false, status: 413, error: `Request body exceeds ${maxBytes} bytes` };
    }
  }
  if (!request.body) {
    return { ok: true, text: "" };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel error
          }
          return { ok: false, status: 413, error: `Request body exceeds ${maxBytes} bytes` };
        }
        chunks.push(value);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: decoder.decode(merged) };
}

async function readBoundedJson(request, maxBytes, allowEmpty = false) {
  const raw = await readBoundedBodyText(request, maxBytes);
  if (!raw.ok) return raw;
  const trimmed = raw.text.trim();
  if (trimmed.length === 0) {
    if (allowEmpty) return { ok: true, data: {} };
    return { ok: false, status: 400, error: "Empty JSON request body" };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, status: 400, error: "Malformed JSON body" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "JSON payload must be an object" };
  }
  return { ok: true, data: parsed };
}

function clampInt(val, min, max) {
  return Math.max(min, Math.min(max, Math.trunc(val)));
}

function clampNum(val, min, max) {
  return Math.max(min, Math.min(max, Number(val)));
}

function cleanString(val, maxLen, fallback = "") {
  if (val === undefined || val === null) return fallback;
  return String(val).trim().slice(0, maxLen);
}

function utcDayString(epochSec) {
  return new Date(epochSec * 1000).toISOString().slice(0, 10);
}

function estimateGpuHourlyRateUsd(modelName) {
  const upper = String(modelName || "").toUpperCase();
  if (upper.includes("B200") || upper.includes("B300")) return 4.5;
  if (upper.includes("H200")) return 2.8;
  if (upper.includes("H100")) return 2.1;
  if (upper.includes("A100")) return 1.35;
  if (upper.includes("L40S") || upper.includes("A6000") || upper.includes("PRO 6000")) return 0.95;
  if (upper.includes("4090") || upper.includes("3090")) return 0.55;
  return 1.2;
}

function isAutomatedOrCiInstallerRequest(request, url) {
  const ciParam = (url.searchParams.get("ci") || "").toLowerCase();
  if (ciParam === "1" || ciParam === "true" || ciParam === "yes") {
    return true;
  }
  const xCi = (request.headers.get("x-ci") || request.headers.get("ci") || "").toLowerCase();
  if (xCi === "1" || xCi === "true" || xCi === "yes") {
    return true;
  }
  if (request.headers.get("x-github-actions")) {
    return true;
  }
  const ua = request.headers.get("user-agent") || "";
  if (BOT_OR_CI_UA_RE.test(ua)) {
    return true;
  }
  return false;
}

function validateTelemetryPayload(body) {
  if (body.schema !== undefined && body.schema !== TELEMETRY_SCHEMA) {
    return { ok: false, error: `Unsupported telemetry schema, expected ${TELEMETRY_SCHEMA}` };
  }
  if (typeof body.install_id !== "string" || !INSTALL_ID_RE.test(body.install_id.trim())) {
    return { ok: false, error: "install_id must be an 8..128 character alphanumeric/hex identifier" };
  }
  const install_id = body.install_id.trim();

  if (body.version !== undefined && typeof body.version !== "string") {
    return { ok: false, error: "version must be a string" };
  }
  const version = cleanString(body.version, 32, "unknown") || "unknown";

  let surface = "cli";
  if (body.surface !== undefined) {
    if (typeof body.surface !== "string" || !ALLOWED_SURFACES.has(body.surface)) {
      return { ok: false, error: "surface must be one of cli, k8s_plugin, daemon, ui, fleet_link" };
    }
    surface = body.surface;
  }

  if (body.command !== undefined && typeof body.command !== "string") {
    return { ok: false, error: "command must be a string" };
  }
  const command = cleanString(body.command, 64, "");

  if (body.os !== undefined && typeof body.os !== "string") {
    return { ok: false, error: "os must be a string" };
  }
  const os = (cleanString(body.os, 32, "unknown") || "unknown").toLowerCase();

  if (body.arch !== undefined && typeof body.arch !== "string") {
    return { ok: false, error: "arch must be a string" };
  }
  const arch = (cleanString(body.arch, 32, "unknown") || "unknown").toLowerCase();

  let gpu_count = 0;
  if (body.gpu_count !== undefined && body.gpu_count !== null) {
    if (typeof body.gpu_count !== "number" || !Number.isFinite(body.gpu_count)) {
      return { ok: false, error: "gpu_count must be a finite number" };
    }
    gpu_count = clampInt(body.gpu_count, 0, 4096);
  }

  let total_vram_mib = 0;
  if (body.total_vram_mib !== undefined && body.total_vram_mib !== null) {
    if (typeof body.total_vram_mib !== "number" || !Number.isFinite(body.total_vram_mib)) {
      return { ok: false, error: "total_vram_mib must be a finite number" };
    }
    total_vram_mib = clampInt(body.total_vram_mib, 0, 1073741824);
  }

  let active_slices = 0;
  if (body.active_slices !== undefined && body.active_slices !== null) {
    if (typeof body.active_slices !== "number" || !Number.isFinite(body.active_slices)) {
      return { ok: false, error: "active_slices must be a finite number" };
    }
    active_slices = clampInt(body.active_slices, 0, 65536);
  }

  let gpu_models = [];
  if (body.gpu_models !== undefined && body.gpu_models !== null) {
    if (!Array.isArray(body.gpu_models)) {
      return { ok: false, error: "gpu_models must be an array of strings" };
    }
    for (let i = 0; i < Math.min(16, body.gpu_models.length); i++) {
      const item = body.gpu_models[i];
      if (typeof item !== "string") {
        return { ok: false, error: "gpu_models entries must be strings" };
      }
      const cleaned = item.trim().slice(0, 96);
      if (cleaned.length > 0) gpu_models.push(cleaned);
    }
  }

  let tier = "oss";
  if (body.tier !== undefined) {
    if (typeof body.tier !== "string" || !ALLOWED_TIERS.has(body.tier)) {
      return { ok: false, error: "tier must be oss, fabric_shared, or fabric_enterprise" };
    }
    tier = body.tier;
  }

  let is_ci = 0;
  if (body.ci !== undefined) {
    if (typeof body.ci !== "boolean") {
      return { ok: false, error: "ci must be a boolean" };
    }
    is_ci = body.ci ? 1 : 0;
  }

  return {
    ok: true,
    record: {
      install_id,
      version,
      surface,
      command,
      os,
      arch,
      gpu_count,
      gpu_models,
      total_vram_mib,
      active_slices,
      tier,
      is_ci,
    },
  };
}

function parseObservedEpochSec(rawObservedAt, nowSec) {
  if (rawObservedAt === undefined || rawObservedAt === null) {
    return nowSec;
  }
  if (typeof rawObservedAt === "number" && Number.isFinite(rawObservedAt) && rawObservedAt > 0) {
    const sec = rawObservedAt > 1e11 ? Math.floor(rawObservedAt / 1000) : Math.floor(rawObservedAt);
    return Math.min(sec, nowSec + 60);
  }
  if (typeof rawObservedAt === "string" && rawObservedAt.trim().length > 0) {
    const asNum = Number(rawObservedAt);
    if (Number.isFinite(asNum) && asNum > 0) {
      const sec = asNum > 1e11 ? Math.floor(asNum / 1000) : Math.floor(asNum);
      return Math.min(sec, nowSec + 60);
    }
    const parsedMs = Date.parse(rawObservedAt);
    if (Number.isFinite(parsedMs) && parsedMs > 0) {
      return Math.min(Math.floor(parsedMs / 1000), nowSec + 60);
    }
  }
  return null;
}

function buildFleetPolicySnapshot(fleet) {
  return {
    default_policy: String(fleet?.default_policy || "binpack"),
    default_mem_mb: clampInt(Number(fleet?.default_mem_mb ?? 12288), 256, 16777216),
    default_sm_pct: clampInt(Number(fleet?.default_sm_pct ?? 50), 5, 100),
    headroom_mb: clampInt(Number(fleet?.headroom_mb ?? 0), 0, 65536),
    max_slices_per_gpu: clampInt(Number(fleet?.max_slices_per_gpu ?? 8), 1, 32),
    enforce_sm_cap: Number(fleet?.enforce_sm_cap ?? 1) !== 0,
  };
}

function validateFleetSyncPayload(body, nowSec) {
  if (body.schema !== undefined && body.schema !== FLEET_NODE_SCHEMA) {
    return { ok: false, error: `Unsupported fleet sync schema, expected ${FLEET_NODE_SCHEMA}` };
  }
  if (typeof body.node_id !== "string" || body.node_id.trim().length === 0 || body.node_id.trim().length > 128) {
    return { ok: false, error: "node_id must be a non-empty string up to 128 chars" };
  }
  const node_id = body.node_id.trim();

  if (body.hostname !== undefined && typeof body.hostname !== "string") {
    return { ok: false, error: "hostname must be a string" };
  }
  const hostname = cleanString(body.hostname, 256, node_id) || node_id;

  const surface = ALLOWED_SURFACES.has(body.surface) ? body.surface : cleanString(body.surface, 32, "daemon") || "daemon";
  const version = cleanString(body.version, 32, "0.4.0") || "0.4.0";
  const tier = ALLOWED_TIERS.has(body.tier) ? body.tier : cleanString(body.tier, 32, "oss") || "oss";

  let allow_remote_exec = surface === "daemon" || surface === "fleet_link";
  if (surface === "k8s_plugin") {
    allow_remote_exec = false;
  }
  if (body.allow_remote_exec !== undefined && body.allow_remote_exec !== null) {
    if (typeof body.allow_remote_exec !== "boolean") {
      return { ok: false, error: "allow_remote_exec must be a boolean" };
    }
    allow_remote_exec = surface === "k8s_plugin" ? false : body.allow_remote_exec;
  }

  const observedSec = parseObservedEpochSec(body.observed_at, nowSec);
  if (observedSec === null) {
    return { ok: false, error: "observed_at must be a valid epoch timestamp or ISO-8601 date" };
  }

  let denials = 0;
  if (body.denials !== undefined && body.denials !== null) {
    if (typeof body.denials !== "number" || !Number.isFinite(body.denials)) {
      return { ok: false, error: "denials must be a finite number" };
    }
    denials = clampInt(body.denials, 0, 1000000000);
  }

  if (!Array.isArray(body.gpus) || body.gpus.length > 64) {
    return { ok: false, error: "gpus must be an array of up to 64 GPU descriptors" };
  }

  const gpus = [];
  for (let i = 0; i < body.gpus.length; i++) {
    const g = body.gpus[i];
    if (g === null || typeof g !== "object" || Array.isArray(g)) {
      return { ok: false, error: `gpus[${i}] must be an object` };
    }
    const index =
      typeof g.index === "number" && Number.isFinite(g.index) ? clampInt(g.index, 0, 63) : i;
    const uuid = cleanString(g.uuid, 96, `GPU-${index}`) || `GPU-${index}`;
    const name = cleanString(g.name, 128, "NVIDIA GPU") || "NVIDIA GPU";
    const rawTotal = g.total_mb ?? g.memory_total_mb;
    const total_mb =
      typeof rawTotal === "number" && Number.isFinite(rawTotal)
        ? clampInt(rawTotal, 0, 16777216)
        : 0;
    const rawAlloc = g.allocatable_mb ?? total_mb;
    const allocatable_mb =
      typeof rawAlloc === "number" && Number.isFinite(rawAlloc) && rawAlloc > 0
        ? clampInt(rawAlloc, 0, 16777216)
        : total_mb;

    if (g.slices !== undefined && !Array.isArray(g.slices)) {
      return { ok: false, error: `gpus[${i}].slices must be an array` };
    }
    const rawSlices = Array.isArray(g.slices) ? g.slices.slice(0, 256) : [];
    const slices = [];
    let sliceReservedSum = 0;

    for (let s = 0; s < rawSlices.length; s++) {
      const sl = rawSlices[s];
      if (sl === null || typeof sl !== "object" || Array.isArray(sl)) {
        return { ok: false, error: `gpus[${i}].slices[${s}] must be an object` };
      }
      const slice_id = cleanString(sl.slice_id ?? sl.id, 128, `slc_${index}_${s}`) || `slc_${index}_${s}`;
      const slName = cleanString(sl.name, 160, slice_id) || slice_id;
      const owner = cleanString(sl.owner ?? sl.pod, 160, "local") || "local";
      const rawMem = sl.mem_limit_mb ?? sl.reserved_mb ?? sl.memory_mb ?? 0;
      const reserved_mb =
        typeof rawMem === "number" && Number.isFinite(rawMem) ? clampInt(rawMem, 0, 16777216) : 0;
      const rawUsed = sl.mem_used_mb ?? sl.used_mb;
      const used_mb =
        typeof rawUsed === "number" && Number.isFinite(rawUsed)
          ? clampInt(rawUsed, 0, 16777216)
          : reserved_mb;
      const rawComp = sl.compute_pct ?? sl.compute_reserved_pct ?? 0;
      const compute_pct =
        typeof rawComp === "number" && Number.isFinite(rawComp) ? clampNum(rawComp, 0, 100) : 0;
      const policy = cleanString(sl.policy, 64, "hard_cap") || "hard_cap";
      const state = cleanString(sl.state ?? sl.status, 32, "running") || "running";

      sliceReservedSum += reserved_mb;
      slices.push({
        id: slice_id,
        slice_id,
        name: slName,
        owner,
        mem_limit_mb: reserved_mb,
        reserved_mb,
        memory_mb: reserved_mb,
        mem_used_mb: used_mb,
        used_mb,
        compute_pct,
        policy,
        state,
      });
    }

    const reserved_mb =
      typeof g.reserved_mb === "number" && Number.isFinite(g.reserved_mb)
        ? clampInt(g.reserved_mb, 0, 16777216)
        : sliceReservedSum;
    const rawGpuUsed = g.used_mb ?? g.memory_used_mb;
    const used_mb =
      typeof rawGpuUsed === "number" && Number.isFinite(rawGpuUsed)
        ? clampInt(rawGpuUsed, 0, 16777216)
        : sliceReservedSum;
    const free_mb =
      typeof g.free_mb === "number" && Number.isFinite(g.free_mb)
        ? clampInt(g.free_mb, 0, 16777216)
        : Math.max(0, allocatable_mb - reserved_mb);
    const compute_reserved_pct =
      typeof g.compute_reserved_pct === "number" && Number.isFinite(g.compute_reserved_pct)
        ? clampNum(g.compute_reserved_pct, 0, 100)
        : 0;
    const rawUtil = g.utilization_pct ?? g.utilization_gpu_pct;
    const utilization_pct =
      typeof rawUtil === "number" && Number.isFinite(rawUtil)
        ? clampNum(rawUtil, 0, 100)
        : 0;
    const temperature_c =
      typeof g.temperature_c === "number" && Number.isFinite(g.temperature_c)
        ? clampNum(g.temperature_c, 0, 150)
        : 0;
    const rawPower = g.power_w ?? g.power_draw_w;
    const power_w =
      typeof rawPower === "number" && Number.isFinite(rawPower)
        ? clampNum(rawPower, 0, 5000)
        : 0;
    const numa_node =
      typeof g.numa_node === "number" && Number.isFinite(g.numa_node)
        ? clampInt(g.numa_node, -1, 64)
        : 0;
    const healthy = g.healthy !== undefined ? Boolean(g.healthy) : true;

    gpus.push({
      index,
      uuid,
      name,
      total_mb,
      allocatable_mb,
      reserved_mb,
      used_mb,
      free_mb,
      compute_reserved_pct,
      utilization_pct,
      temperature_c,
      power_w,
      numa_node,
      healthy,
      slices,
    });
  }

  return {
    ok: true,
    node: {
      node_id,
      hostname,
      surface,
      version,
      tier,
      allow_remote_exec,
      updated_at: observedSec,
      denials,
      gpus,
    },
  };
}

export class OpenVGPUHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env || {};
    this._schemaReady = false;
    this._rateWindows = new Map();
    this._rateSalt = randomHex(16);
  }

  ensureSchema() {
    const sql = this.ctx.storage.sql;
    if (!this._schemaReady) {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS installs (
          install_id TEXT PRIMARY KEY,
          first_seen INTEGER NOT NULL,
          last_seen INTEGER NOT NULL,
          ping_count INTEGER NOT NULL DEFAULT 1,
          version TEXT NOT NULL,
          surface TEXT NOT NULL,
          last_command TEXT NOT NULL,
          os TEXT NOT NULL,
          arch TEXT NOT NULL,
          gpu_count INTEGER NOT NULL,
          gpu_models_json TEXT NOT NULL,
          total_vram_mib INTEGER NOT NULL,
          active_slices INTEGER NOT NULL,
          tier TEXT NOT NULL,
          is_ci INTEGER NOT NULL,
          country TEXT NOT NULL,
          asn_org TEXT NOT NULL
        )
      `);

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_installs_ci_last_seen
        ON installs (is_ci, last_seen DESC)
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS daily_rollups (
          day TEXT NOT NULL,
          is_ci INTEGER NOT NULL,
          pings INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day, is_ci)
        )
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS daily_active_installs (
          day TEXT NOT NULL,
          install_id TEXT NOT NULL,
          is_ci INTEGER NOT NULL,
          gpu_count INTEGER NOT NULL,
          active_slices INTEGER NOT NULL,
          PRIMARY KEY (day, install_id)
        )
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS installer_downloads_daily (
          day TEXT PRIMARY KEY,
          downloads INTEGER NOT NULL DEFAULT 0
        )
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS fleets (
          fleet_id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          write_token_sha256 TEXT NOT NULL UNIQUE,
          view_key_sha256 TEXT NOT NULL UNIQUE,
          operator_key_sha256 TEXT NOT NULL DEFAULT '',
          default_policy TEXT NOT NULL DEFAULT 'binpack',
          default_mem_mb INTEGER NOT NULL DEFAULT 12288,
          default_sm_pct INTEGER NOT NULL DEFAULT 50,
          headroom_mb INTEGER NOT NULL DEFAULT 0,
          max_slices_per_gpu INTEGER NOT NULL DEFAULT 8,
          enforce_sm_cap INTEGER NOT NULL DEFAULT 1,
          view_key TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);

      const fleetCols = new Set(
        sql
          .exec("PRAGMA table_info(fleets)")
          .toArray()
          .map((c) => String(c.name || ""))
      );
      if (!fleetCols.has("operator_key_sha256")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN operator_key_sha256 TEXT NOT NULL DEFAULT ''");
      }
      if (!fleetCols.has("default_policy")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN default_policy TEXT NOT NULL DEFAULT 'binpack'");
      }
      if (!fleetCols.has("default_mem_mb")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN default_mem_mb INTEGER NOT NULL DEFAULT 12288");
      }
      if (!fleetCols.has("default_sm_pct")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN default_sm_pct INTEGER NOT NULL DEFAULT 50");
      }
      if (!fleetCols.has("headroom_mb")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN headroom_mb INTEGER NOT NULL DEFAULT 0");
      }
      if (!fleetCols.has("max_slices_per_gpu")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN max_slices_per_gpu INTEGER NOT NULL DEFAULT 8");
      }
      if (!fleetCols.has("enforce_sm_cap")) {
        sql.exec("ALTER TABLE fleets ADD COLUMN enforce_sm_cap INTEGER NOT NULL DEFAULT 1");
      }

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleets_legacy_plaintext
        ON fleets (fleet_id)
        WHERE view_key != ''
      `);

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleets_operator_key
        ON fleets (operator_key_sha256)
        WHERE operator_key_sha256 != ''
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS fleet_nodes (
          fleet_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          hostname TEXT NOT NULL,
          surface TEXT NOT NULL,
          version TEXT NOT NULL,
          tier TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          denials INTEGER NOT NULL DEFAULT 0,
          schedulable TEXT NOT NULL DEFAULT 'active',
          label TEXT NOT NULL DEFAULT '',
          allow_remote_exec INTEGER NOT NULL DEFAULT 0,
          is_synthetic INTEGER NOT NULL DEFAULT 0,
          gpus_json TEXT NOT NULL,
          PRIMARY KEY (fleet_id, node_id)
        )
      `);

      const nodeCols = new Set(
        sql
          .exec("PRAGMA table_info(fleet_nodes)")
          .toArray()
          .map((c) => String(c.name || ""))
      );
      if (!nodeCols.has("schedulable")) {
        sql.exec("ALTER TABLE fleet_nodes ADD COLUMN schedulable TEXT NOT NULL DEFAULT 'active'");
      }
      if (!nodeCols.has("label")) {
        sql.exec("ALTER TABLE fleet_nodes ADD COLUMN label TEXT NOT NULL DEFAULT ''");
      }
      if (!nodeCols.has("allow_remote_exec")) {
        sql.exec("ALTER TABLE fleet_nodes ADD COLUMN allow_remote_exec INTEGER NOT NULL DEFAULT 0");
      }
      if (!nodeCols.has("is_synthetic")) {
        sql.exec("ALTER TABLE fleet_nodes ADD COLUMN is_synthetic INTEGER NOT NULL DEFAULT 0");
      }

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleet_nodes_updated
        ON fleet_nodes (fleet_id, updated_at DESC)
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS fleet_workloads (
          fleet_id TEXT NOT NULL,
          workload_id TEXT NOT NULL,
          name TEXT NOT NULL,
          owner TEXT NOT NULL DEFAULT 'console/default',
          node_id TEXT NOT NULL DEFAULT '',
          gpu_index INTEGER NOT NULL DEFAULT 0,
          mem_limit_mb INTEGER NOT NULL,
          compute_pct INTEGER NOT NULL DEFAULT 50,
          policy TEXT NOT NULL DEFAULT 'hard_cap',
          command TEXT NOT NULL DEFAULT '',
          state TEXT NOT NULL DEFAULT 'scheduled',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (fleet_id, workload_id)
        )
      `);

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleet_workloads_fleet
        ON fleet_workloads (fleet_id, created_at DESC)
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS fleet_events (
          event_id INTEGER PRIMARY KEY AUTOINCREMENT,
          fleet_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info',
          actor TEXT NOT NULL DEFAULT 'system',
          subject TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )
      `);

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleet_events_fleet
        ON fleet_events (fleet_id, event_id DESC)
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS fleet_enroll_tokens (
          token_sha256 TEXT PRIMARY KEY,
          fleet_id TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )
      `);

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleet_enroll_tokens_fleet
        ON fleet_enroll_tokens (fleet_id, created_at DESC)
      `);

      sql.exec(`
        CREATE TABLE IF NOT EXISTS fleet_stop_requests (
          fleet_id TEXT NOT NULL,
          slice_id TEXT NOT NULL,
          node_id TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL,
          PRIMARY KEY (fleet_id, slice_id)
        )
      `);

      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_fleet_stop_requests_fleet
        ON fleet_stop_requests (fleet_id, node_id)
      `);

      this._schemaReady = true;
    }

    // Scrub any pre-existing non-empty plaintext view_key rows after ensuring view_key_sha256 is populated
    const legacyRows = sql
      .exec("SELECT fleet_id, view_key, view_key_sha256 FROM fleets WHERE view_key != ''")
      .toArray();
    for (const row of legacyRows) {
      const existingHash = String(row.view_key_sha256 || "").trim();
      const populatedHash = existingHash || sha256HexSync(String(row.view_key));
      sql.exec(
        "UPDATE fleets SET view_key_sha256 = ?, view_key = '' WHERE fleet_id = ?",
        populatedHash,
        row.fleet_id
      );
    }
  }

  consumeRateLimit(scope, request, maxPerWindow, nowSec) {
    const limit = Number(maxPerWindow);
    if (!Number.isFinite(limit) || limit <= 0) {
      return false;
    }
    const rawBucket = request.headers.get("x-internal-rate-bucket") || "local";
    const bucket = sha256HexSync(`${this._rateSalt}:${scope}:${rawBucket}`).slice(0, 16);
    const windowId = Math.floor(nowSec / RATE_WINDOW_SEC);

    if (this._rateWindows.size > 2048) {
      for (const [k, entry] of this._rateWindows.entries()) {
        if (entry.windowId < windowId) {
          this._rateWindows.delete(k);
        }
      }
    }

    const key = `${scope}:${bucket}`;
    const cur = this._rateWindows.get(key);
    if (!cur || cur.windowId !== windowId) {
      this._rateWindows.set(key, { windowId, count: 1 });
      return true;
    }
    if (cur.count >= limit) {
      return false;
    }
    cur.count += 1;
    return true;
  }

  pruneStaleInstalls(nowSec) {
    const sql = this.ctx.storage.sql;
    const staleCutoff = nowSec - STALE_RETENTION_SEC;
    const minDay = utcDayString(staleCutoff);
    sql.exec("DELETE FROM installs WHERE last_seen < ?", staleCutoff);
    sql.exec("DELETE FROM daily_active_installs WHERE day < ?", minDay);
    sql.exec("DELETE FROM daily_rollups WHERE day < ?", minDay);
  }

  pruneStaleFleets(nowSec) {
    const sql = this.ctx.storage.sql;
    const staleCutoff = nowSec - STALE_RETENTION_SEC;
    sql.exec(
      "DELETE FROM fleet_enroll_tokens WHERE fleet_id IN (SELECT fleet_id FROM fleets WHERE updated_at < ?)",
      staleCutoff
    );
    sql.exec(
      "DELETE FROM fleet_stop_requests WHERE fleet_id IN (SELECT fleet_id FROM fleets WHERE updated_at < ?)",
      staleCutoff
    );
    sql.exec(
      "DELETE FROM fleet_workloads WHERE fleet_id IN (SELECT fleet_id FROM fleets WHERE updated_at < ?)",
      staleCutoff
    );
    sql.exec(
      "DELETE FROM fleet_events WHERE fleet_id IN (SELECT fleet_id FROM fleets WHERE updated_at < ?)",
      staleCutoff
    );
    sql.exec(
      "DELETE FROM fleet_nodes WHERE fleet_id IN (SELECT fleet_id FROM fleets WHERE updated_at < ?)",
      staleCutoff
    );
    sql.exec("DELETE FROM fleets WHERE updated_at < ?", staleCutoff);
  }

  recordFleetEvent(fleetId, kind, severity, actor, subject, detail, nowSec) {
    const sql = this.ctx.storage.sql;
    sql.exec(
      `INSERT INTO fleet_events (fleet_id, kind, severity, actor, subject, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      String(fleetId),
      cleanString(kind, 64, "fleet.event"),
      cleanString(severity, 16, "info"),
      cleanString(actor, 32, "operator"),
      cleanString(subject, 128, ""),
      cleanString(detail, 256, ""),
      Number(nowSec)
    );
    const countRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM fleet_events WHERE fleet_id = ?", String(fleetId))
      .toArray()[0];
    const total = Number(countRow?.cnt || 0);
    if (total > MAX_EVENTS_PER_FLEET) {
      const excess = total - MAX_EVENTS_PER_FLEET;
      sql.exec(
        `DELETE FROM fleet_events
         WHERE event_id IN (
           SELECT event_id FROM fleet_events
           WHERE fleet_id = ?
           ORDER BY event_id ASC
           LIMIT ?
         )`,
        String(fleetId),
        excess
      );
    }
  }

  aggregateTopGpuModels(rows, limit = 12) {
    const modelCounts = new Map();
    for (const row of rows) {
      let models = [];
      try {
        models = JSON.parse(row.gpu_models_json || "[]");
      } catch {
        models = [];
      }
      if (!Array.isArray(models) || models.length === 0) continue;
      const weight = models.length === 1 ? Math.max(1, Number(row.gpu_count || 1)) : 1;
      for (const m of models) {
        if (typeof m === "string" && m.length > 0) {
          modelCounts.set(m, (modelCounts.get(m) || 0) + weight);
        }
      }
    }
    return Array.from(modelCounts.entries())
      .map(([model, count]) => ({ model, count }))
      .sort((a, b) => b.count - a.count || a.model.localeCompare(b.model))
      .slice(0, limit);
  }

  queryPublicStats(nowSec) {
    this.ensureSchema();
    const sql = this.ctx.storage.sql;
    const cutoff7d = nowSec - 7 * 86400;
    const cutoff30d = nowSec - 30 * 86400;

    const totalRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM installs WHERE is_ci = 0")
      .toArray()[0];
    const w7Row = sql
      .exec(
        `SELECT
           COUNT(*) AS active_7d,
           COALESCE(SUM(gpu_count), 0) AS gpus_7d,
           COALESCE(SUM(active_slices), 0) AS slices_7d
         FROM installs
         WHERE is_ci = 0 AND last_seen >= ?`,
        cutoff7d
      )
      .toArray()[0];
    const w30Row = sql
      .exec("SELECT COUNT(*) AS active_30d FROM installs WHERE is_ci = 0 AND last_seen >= ?", cutoff30d)
      .toArray()[0];

    const dlRow = sql
      .exec("SELECT COALESCE(SUM(downloads), 0) AS total FROM installer_downloads_daily")
      .toArray()[0];
    const fleetsRow = sql.exec("SELECT COUNT(*) AS cnt FROM fleets").toArray()[0];

    const surfaceRows = sql
      .exec("SELECT surface, COUNT(*) AS cnt FROM installs WHERE is_ci = 0 GROUP BY surface")
      .toArray();
    const surfaces = { cli: 0, k8s_plugin: 0, daemon: 0, ui: 0, fleet_link: 0 };
    for (const r of surfaceRows) {
      if (r.surface && Object.prototype.hasOwnProperty.call(surfaces, r.surface)) {
        surfaces[r.surface] = Number(r.cnt || 0);
      }
    }

    const modelRows = sql
      .exec(
        "SELECT gpu_count, gpu_models_json FROM installs WHERE is_ci = 0 ORDER BY last_seen DESC LIMIT ?",
        MODEL_SAMPLE_LIMIT
      )
      .toArray();
    const top_gpu_models = this.aggregateTopGpuModels(modelRows, 10);

    return {
      ok: true,
      human_installs_total: Number(totalRow?.cnt || 0),
      active_installs_7d: Number(w7Row?.active_7d || 0),
      active_installs_30d: Number(w30Row?.active_30d || 0),
      physical_gpus_7d: Number(w7Row?.gpus_7d || 0),
      active_slices_7d: Number(w7Row?.slices_7d || 0),
      install_sh_downloads: Number(dlRow?.total || 0),
      fleets_registered: Number(fleetsRow?.cnt || 0),
      top_gpu_models,
      surfaces,
    };
  }

  queryAdminStats(nowSec) {
    this.ensureSchema();
    const sql = this.ctx.storage.sql;
    const cutoff1d = nowSec - 86400;
    const cutoff7d = nowSec - 7 * 86400;
    const cutoff30d = nowSec - 30 * 86400;

    const dauRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM installs WHERE is_ci = 0 AND last_seen >= ?", cutoff1d)
      .toArray()[0];
    const wauRow = sql
      .exec(
        `SELECT
           COUNT(*) AS cnt,
           COALESCE(SUM(gpu_count), 0) AS gpus_7d,
           COALESCE(SUM(active_slices), 0) AS slices_7d,
           COALESCE(SUM(total_vram_mib), 0) AS vram_mib_7d
         FROM installs
         WHERE is_ci = 0 AND last_seen >= ?`,
        cutoff7d
      )
      .toArray()[0];
    const mauRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM installs WHERE is_ci = 0 AND last_seen >= ?", cutoff30d)
      .toArray()[0];

    const humanTotals = sql
      .exec(
        `SELECT
           COUNT(*) AS installs_total,
           COALESCE(SUM(ping_count), 0) AS pings_total,
           COALESCE(SUM(gpu_count), 0) AS gpus_total
         FROM installs
         WHERE is_ci = 0`
      )
      .toArray()[0];

    const ciTotals = sql
      .exec(
        `SELECT
           COUNT(*) AS ci_installs,
           COALESCE(SUM(ping_count), 0) AS ci_pings
         FROM installs
         WHERE is_ci = 1`
      )
      .toArray()[0];

    const dlTotalRow = sql
      .exec("SELECT COALESCE(SUM(downloads), 0) AS total FROM installer_downloads_daily")
      .toArray()[0];
    const dlByDayRows = sql
      .exec("SELECT day, downloads FROM installer_downloads_daily ORDER BY day DESC LIMIT 30")
      .toArray()
      .map((r) => ({ day: String(r.day), downloads: Number(r.downloads || 0) }));

    const fleetsRow = sql.exec("SELECT COUNT(*) AS cnt FROM fleets").toArray()[0];

    const versions = {};
    for (const r of sql
      .exec("SELECT version, COUNT(*) AS cnt FROM installs WHERE is_ci = 0 GROUP BY version ORDER BY cnt DESC")
      .toArray()) {
      versions[String(r.version)] = Number(r.cnt || 0);
    }

    const surfaces = { cli: 0, k8s_plugin: 0, daemon: 0, ui: 0, fleet_link: 0 };
    for (const r of sql
      .exec("SELECT surface, COUNT(*) AS cnt FROM installs WHERE is_ci = 0 GROUP BY surface")
      .toArray()) {
      surfaces[String(r.surface)] = Number(r.cnt || 0);
    }

    const tiers = {};
    for (const r of sql
      .exec("SELECT tier, COUNT(*) AS cnt FROM installs WHERE is_ci = 0 GROUP BY tier")
      .toArray()) {
      tiers[String(r.tier)] = Number(r.cnt || 0);
    }

    const os_arch = {};
    for (const r of sql
      .exec("SELECT os, arch, COUNT(*) AS cnt FROM installs WHERE is_ci = 0 GROUP BY os, arch ORDER BY cnt DESC")
      .toArray()) {
      os_arch[`${r.os}/${r.arch}`] = Number(r.cnt || 0);
    }

    const modelRows = sql
      .exec(
        "SELECT gpu_count, gpu_models_json FROM installs WHERE is_ci = 0 ORDER BY last_seen DESC LIMIT ?",
        MODEL_SAMPLE_LIMIT
      )
      .toArray();
    const top_gpu_models = this.aggregateTopGpuModels(modelRows, 16);

    const top_asn_orgs = sql
      .exec(
        `SELECT asn_org, COUNT(*) AS cnt
         FROM installs
         WHERE is_ci = 0 AND asn_org != ''
         GROUP BY asn_org
         ORDER BY cnt DESC
         LIMIT 16`
      )
      .toArray()
      .map((r) => ({ asn_org: String(r.asn_org), count: Number(r.cnt || 0) }));

    // Build 14-day daily time series
    const days14 = [];
    for (let d = 13; d >= 0; d--) {
      days14.push(utcDayString(nowSec - d * 86400));
    }
    const minDay = days14[0];

    const rollupMap = new Map();
    for (const r of sql
      .exec("SELECT day, is_ci, pings FROM daily_rollups WHERE day >= ?", minDay)
      .toArray()) {
      rollupMap.set(`${r.day}:${r.is_ci}`, Number(r.pings || 0));
    }

    const activeDayMap = new Map();
    for (const r of sql
      .exec(
        `SELECT
           day,
           COUNT(*) AS dau,
           COALESCE(SUM(gpu_count), 0) AS gpus,
           COALESCE(SUM(active_slices), 0) AS slices
         FROM daily_active_installs
         WHERE is_ci = 0 AND day >= ?
         GROUP BY day`,
        minDay
      )
      .toArray()) {
      activeDayMap.set(String(r.day), {
        dau: Number(r.dau || 0),
        gpus: Number(r.gpus || 0),
        slices: Number(r.slices || 0),
      });
    }

    const dlDayMap = new Map();
    for (const r of dlByDayRows) {
      dlDayMap.set(r.day, r.downloads);
    }

    const daily_series_14d = days14.map((day) => {
      const act = activeDayMap.get(day) || { dau: 0, gpus: 0, slices: 0 };
      return {
        day,
        human_dau: act.dau,
        human_pings: rollupMap.get(`${day}:0`) || 0,
        ci_pings: rollupMap.get(`${day}:1`) || 0,
        physical_gpus: act.gpus,
        active_slices: act.slices,
        install_sh_downloads: dlDayMap.get(day) || 0,
      };
    });

    const recent_installs = sql
      .exec(
        `SELECT
           install_id, first_seen, last_seen, ping_count, version, surface,
           last_command, os, arch, gpu_count, gpu_models_json,
           total_vram_mib, active_slices, tier, is_ci, country, asn_org
         FROM installs
         ORDER BY last_seen DESC
         LIMIT 25`
      )
      .toArray()
      .map((r) => {
        let gpu_models = [];
        try {
          gpu_models = JSON.parse(r.gpu_models_json || "[]");
        } catch {
          gpu_models = [];
        }
        return {
          install_id: String(r.install_id),
          first_seen: Number(r.first_seen),
          last_seen: Number(r.last_seen),
          ping_count: Number(r.ping_count),
          version: String(r.version),
          surface: String(r.surface),
          last_command: String(r.last_command),
          os: String(r.os),
          arch: String(r.arch),
          gpu_count: Number(r.gpu_count),
          gpu_models,
          total_vram_mib: Number(r.total_vram_mib),
          active_slices: Number(r.active_slices),
          tier: String(r.tier),
          ci: Number(r.is_ci) === 1,
          country: String(r.country || ""),
          asn_org: String(r.asn_org || ""),
        };
      });

    const totalVramGib7d =
      Math.round((Number(wauRow?.vram_mib_7d || 0) / 1024) * 100) / 100;

    return {
      ok: true,
      dau: Number(dauRow?.cnt || 0),
      wau: Number(wauRow?.cnt || 0),
      mau: Number(mauRow?.cnt || 0),
      human_installs_total: Number(humanTotals?.installs_total || 0),
      human_pings_total: Number(humanTotals?.pings_total || 0),
      ci_installs_total: Number(ciTotals?.ci_installs || 0),
      ci_pings_total: Number(ciTotals?.ci_pings || 0),
      physical_gpus_total: Number(humanTotals?.gpus_total || 0),
      physical_gpus_7d: Number(wauRow?.gpus_7d || 0),
      active_slices_7d: Number(wauRow?.slices_7d || 0),
      total_vram_gib_7d: totalVramGib7d,
      install_sh_downloads_total: Number(dlTotalRow?.total || 0),
      install_sh_downloads_by_day: dlByDayRows,
      fleets_registered: Number(fleetsRow?.cnt || 0),
      versions,
      surfaces,
      tiers,
      os_arch,
      top_gpu_models,
      top_asn_orgs,
      daily_series_14d,
      recent_installs,
    };
  }

  async handleTelemetryPing(request, nowSec) {
    const pingRateMax = Number(this.env?.RATE_LIMIT_PING_PER_MIN ?? DEFAULT_PING_RATE_PER_MIN);
    if (!this.consumeRateLimit("telemetry_ping", request, pingRateMax, nowSec)) {
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded on /api/v1/telemetry/ping" },
        429,
        { "Cache-Control": "no-store", "Retry-After": "60" }
      );
    }

    const bodyRes = await readBoundedJson(request, MAX_TELEMETRY_BYTES, false);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }
    const validated = validateTelemetryPayload(bodyRes.data);
    if (!validated.ok) {
      return jsonResponse({ ok: false, error: validated.error }, 400);
    }

    // Extract ONLY non-PII Cloudflare edge country & ASN organization (NEVER client IP!)
    const cf = request.cf || {};
    const country = cleanString(
      cf.country || request.headers.get("x-internal-cf-country"),
      8,
      ""
    ).toUpperCase();
    const asn_org = cleanString(
      cf.asOrganization || request.headers.get("x-internal-cf-asn-org"),
      96,
      ""
    );

    const rec = validated.record;
    const day = utcDayString(nowSec);
    const gpuModelsJson = JSON.stringify(rec.gpu_models);

    this.ensureSchema();
    this.pruneStaleInstalls(nowSec);
    const sql = this.ctx.storage.sql;

    const maxInstalls = Math.max(
      1,
      Number(this.env?.MAX_INSTALLS_ROWS ?? DEFAULT_MAX_INSTALLS_ROWS)
    );
    const existingInstall = sql
      .exec("SELECT 1 AS found FROM installs WHERE install_id = ?", rec.install_id)
      .toArray();
    if (existingInstall.length === 0) {
      const countRow = sql.exec("SELECT COUNT(*) AS cnt FROM installs").toArray()[0];
      const currentCount = Number(countRow?.cnt || 0);
      if (currentCount >= maxInstalls) {
        const excess = currentCount - maxInstalls + 1;
        sql.exec(
          `DELETE FROM installs
           WHERE install_id IN (
             SELECT install_id FROM installs
             ORDER BY last_seen ASC, install_id ASC
             LIMIT ?
           )`,
          excess
        );
      }
    }

    sql.exec(
      `INSERT INTO installs (
         install_id, first_seen, last_seen, ping_count,
         version, surface, last_command, os, arch,
         gpu_count, gpu_models_json, total_vram_mib, active_slices,
         tier, is_ci, country, asn_org
       ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(install_id) DO UPDATE SET
         last_seen = excluded.last_seen,
         ping_count = installs.ping_count + 1,
         version = excluded.version,
         surface = excluded.surface,
         last_command = excluded.last_command,
         os = excluded.os,
         arch = excluded.arch,
         gpu_count = excluded.gpu_count,
         gpu_models_json = excluded.gpu_models_json,
         total_vram_mib = excluded.total_vram_mib,
         active_slices = excluded.active_slices,
         tier = excluded.tier,
         is_ci = excluded.is_ci,
         country = CASE WHEN excluded.country != '' THEN excluded.country ELSE installs.country END,
         asn_org = CASE WHEN excluded.asn_org != '' THEN excluded.asn_org ELSE installs.asn_org END`,
      rec.install_id,
      nowSec,
      nowSec,
      rec.version,
      rec.surface,
      rec.command,
      rec.os,
      rec.arch,
      rec.gpu_count,
      gpuModelsJson,
      rec.total_vram_mib,
      rec.active_slices,
      rec.tier,
      rec.is_ci,
      country,
      asn_org
    );

    sql.exec(
      `INSERT INTO daily_rollups (day, is_ci, pings)
       VALUES (?, ?, 1)
       ON CONFLICT(day, is_ci) DO UPDATE SET pings = daily_rollups.pings + 1`,
      day,
      rec.is_ci
    );

    sql.exec(
      `INSERT INTO daily_active_installs (day, install_id, is_ci, gpu_count, active_slices)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(day, install_id) DO UPDATE SET
         is_ci = excluded.is_ci,
         gpu_count = MAX(daily_active_installs.gpu_count, excluded.gpu_count),
         active_slices = MAX(daily_active_installs.active_slices, excluded.active_slices)`,
      day,
      rec.install_id,
      rec.is_ci,
      rec.gpu_count,
      rec.active_slices
    );

    return jsonResponse({ ok: true, schema: TELEMETRY_SCHEMA }, 200);
  }

  async handleFleetRegister(request, origin, nowSec) {
    const regRateMax = Number(
      this.env?.RATE_LIMIT_REGISTER_PER_MIN ?? DEFAULT_REGISTER_RATE_PER_MIN
    );
    if (!this.consumeRateLimit("fleet_register", request, regRateMax, nowSec)) {
      return jsonResponse(
        { ok: false, error: "Rate limit exceeded on /api/v1/fleet/register" },
        429,
        { "Cache-Control": "no-store", "Retry-After": "60" }
      );
    }

    const bodyRes = await readBoundedJson(request, MAX_REGISTER_BYTES, true);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }
    if (bodyRes.data.name !== undefined && typeof bodyRes.data.name !== "string") {
      return jsonResponse({ ok: false, error: "name must be a string" }, 400);
    }
    const name = cleanString(bodyRes.data.name, 80, "My GPU Fleet") || "My GPU Fleet";
    let default_policy = "binpack";
    if (bodyRes.data.default_policy !== undefined) {
      if (
        typeof bodyRes.data.default_policy !== "string" ||
        !ALLOWED_FLEET_POLICIES.has(bodyRes.data.default_policy.trim())
      ) {
        return jsonResponse(
          { ok: false, error: "default_policy must be binpack, spread, hard_cap, green-context, or vmm-balloon" },
          400
        );
      }
      default_policy = bodyRes.data.default_policy.trim();
    }

    this.ensureSchema();
    this.pruneStaleFleets(nowSec);

    const maxFleets = Math.max(1, Number(this.env?.MAX_FLEETS_ROWS ?? DEFAULT_MAX_FLEETS_ROWS));
    const fleetsCountRow = this.ctx.storage.sql
      .exec("SELECT COUNT(*) AS cnt FROM fleets")
      .toArray()[0];
    if (Number(fleetsCountRow?.cnt || 0) >= maxFleets) {
      return jsonResponse(
        { ok: false, error: "Fleet registration capacity limit reached" },
        429,
        { "Cache-Control": "no-store", "Retry-After": "60" }
      );
    }

    const fleet_id = "flt_" + randomHex(8);
    const write_token = "ovgpu_wt_" + randomHex(24);
    const [view_key, operator_key] = await Promise.all([
      deriveViewKey(write_token),
      deriveOperatorKey(write_token),
    ]);

    const [write_token_sha256, view_key_sha256, operator_key_sha256] = await Promise.all([
      sha256Hex(write_token),
      sha256Hex(view_key),
      sha256Hex(operator_key),
    ]);

    this.ctx.storage.sql.exec(
      `INSERT INTO fleets (
         fleet_id, name, write_token_sha256, view_key_sha256, operator_key_sha256, default_policy, view_key, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`,
      fleet_id,
      name,
      write_token_sha256,
      view_key_sha256,
      operator_key_sha256,
      default_policy,
      nowSec,
      nowSec
    );

    this.recordFleetEvent(
      fleet_id,
      "fleet.created",
      "info",
      "operator",
      name,
      `Initialized fleet (${default_policy} default scheduling policy)`,
      nowSec
    );

    return jsonResponse(
      {
        ok: true,
        fleet_id,
        name,
        default_policy,
        write_token,
        operator_key,
        view_key,
        operator_url: `${origin}/fleet#key=${operator_key}`,
        dashboard_url: `${origin}/fleet#key=${view_key}`,
      },
      201,
      { "Cache-Control": "no-store" }
    );
  }

  async lookupFleetByWriteToken(request) {
    const token = extractBearerToken(request);
    if (!token) return null;
    const tokenSha = await sha256Hex(token);
    this.ensureSchema();
    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec(
        `SELECT fleet_id, name, default_policy, default_mem_mb, default_sm_pct, headroom_mb, max_slices_per_gpu, enforce_sm_cap, view_key_sha256, operator_key_sha256, updated_at
         FROM fleets
         WHERE write_token_sha256 = ?`,
        tokenSha
      )
      .toArray();
    if (rows[0]) {
      const [derivedViewKey, derivedOperatorKey] = await Promise.all([
        deriveViewKey(token),
        deriveOperatorKey(token),
      ]);
      const derivedOpSha = await sha256Hex(derivedOperatorKey);
      if (!rows[0].operator_key_sha256 || rows[0].operator_key_sha256 !== derivedOpSha) {
        sql.exec(
          "UPDATE fleets SET operator_key_sha256 = ? WHERE fleet_id = ?",
          derivedOpSha,
          rows[0].fleet_id
        );
        rows[0].operator_key_sha256 = derivedOpSha;
      }
      return {
        ...rows[0],
        is_enroll_token: false,
        derived_view_key: derivedViewKey,
        derived_operator_key: derivedOperatorKey,
      };
    }

    const enrollRows = sql
      .exec(
        `SELECT f.fleet_id, f.name, f.default_policy, f.default_mem_mb, f.default_sm_pct, f.headroom_mb, f.max_slices_per_gpu, f.enforce_sm_cap, f.view_key_sha256, f.operator_key_sha256, f.updated_at
         FROM fleet_enroll_tokens t
         JOIN fleets f ON f.fleet_id = t.fleet_id
         WHERE t.token_sha256 = ?`,
        tokenSha
      )
      .toArray();
    if (!enrollRows[0]) return null;
    return {
      ...enrollRows[0],
      is_enroll_token: true,
      derived_view_key: "",
      derived_operator_key: "",
    };
  }

  async lookupFleetByViewOrWriteToken(request) {
    const token = extractBearerToken(request);
    if (!token) return null;
    const tokenSha = await sha256Hex(token);
    this.ensureSchema();
    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec(
        `SELECT fleet_id, name, default_policy, default_mem_mb, default_sm_pct, headroom_mb, max_slices_per_gpu, enforce_sm_cap, updated_at, write_token_sha256, view_key_sha256, operator_key_sha256
         FROM fleets
         WHERE view_key_sha256 = ?
            OR write_token_sha256 = ?
            OR (operator_key_sha256 != '' AND operator_key_sha256 = ?)`,
        tokenSha,
        tokenSha,
        tokenSha
      )
      .toArray();
    if (rows[0]) {
      let role = "view";
      if (rows[0].write_token_sha256 === tokenSha) {
        role = "write";
      } else if (rows[0].operator_key_sha256 && rows[0].operator_key_sha256 === tokenSha) {
        role = "operator";
      }
      return {
        fleet: rows[0],
        role,
      };
    }

    const enrollRows = sql
      .exec(
        `SELECT f.fleet_id, f.name, f.default_policy, f.default_mem_mb, f.default_sm_pct, f.headroom_mb, f.max_slices_per_gpu, f.enforce_sm_cap, f.updated_at, f.write_token_sha256, f.view_key_sha256, f.operator_key_sha256
         FROM fleet_enroll_tokens t
         JOIN fleets f ON f.fleet_id = t.fleet_id
         WHERE t.token_sha256 = ?`,
        tokenSha
      )
      .toArray();
    if (!enrollRows[0]) return null;
    return {
      fleet: enrollRows[0],
      role: "write",
    };
  }

  async authorizeFleetMutation(request) {
    const rawToken = extractBearerToken(request);
    const hasBrowserOrigin = Boolean((request.headers.get("origin") || "").trim());
    if (hasBrowserOrigin && rawToken && rawToken.startsWith("ovgpu_wt_")) {
      return {
        ok: false,
        response: jsonResponse(
          {
            ok: false,
            error:
              "Forbidden: write_token cannot be used from a browser Origin, use ovgpu_op_ operator_key",
          },
          403,
          { "Cache-Control": "no-store" }
        ),
      };
    }
    const auth = await this.lookupFleetByViewOrWriteToken(request);
    if (!auth) {
      return {
        ok: false,
        response: jsonResponse(
          { ok: false, error: "Invalid or missing fleet control token" },
          401,
          { "Cache-Control": "no-store" }
        ),
      };
    }
    if (hasBrowserOrigin && auth.role === "write") {
      return {
        ok: false,
        response: jsonResponse(
          {
            ok: false,
            error:
              "Forbidden: write_token cannot be used from a browser Origin, use ovgpu_op_ operator_key",
          },
          403,
          { "Cache-Control": "no-store" }
        ),
      };
    }
    if (auth.role !== "write" && auth.role !== "operator") {
      return {
        ok: false,
        response: jsonResponse(
          { ok: false, error: "Forbidden: read-only view_key cannot mutate fleet state" },
          403,
          { "Cache-Control": "no-store" }
        ),
      };
    }
    return { ok: true, fleet: auth.fleet, role: auth.role };
  }

  async handleFleetViewKey(request, origin) {
    const fleet = await this.lookupFleetByWriteToken(request);
    if (!fleet) {
      return jsonResponse({ ok: false, error: "Invalid or missing fleet write_token" }, 401, {
        "Cache-Control": "no-store",
      });
    }
    if (fleet.is_enroll_token) {
      return jsonResponse(
        {
          ok: true,
          fleet_id: String(fleet.fleet_id),
          name: String(fleet.name),
          default_policy: String(fleet.default_policy || "binpack"),
          view_key: "",
          operator_key: "",
          operator_url: `${origin}/fleet`,
          dashboard_url: `${origin}/fleet`,
        },
        200,
        { "Cache-Control": "no-store" }
      );
    }
    const derivedSha = await sha256Hex(fleet.derived_view_key);
    if (fleet.view_key_sha256 !== derivedSha) {
      this.ctx.storage.sql.exec(
        "UPDATE fleets SET view_key_sha256 = ?, view_key = '' WHERE fleet_id = ?",
        derivedSha,
        fleet.fleet_id
      );
    }
    return jsonResponse(
      {
        ok: true,
        fleet_id: String(fleet.fleet_id),
        name: String(fleet.name),
        default_policy: String(fleet.default_policy || "binpack"),
        view_key: String(fleet.derived_view_key),
        operator_key: String(fleet.derived_operator_key),
        operator_url: `${origin}/fleet#key=${fleet.derived_operator_key}`,
        dashboard_url: `${origin}/fleet#key=${fleet.derived_view_key}`,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetMintEnrollToken(request, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    const bodyRes = await readBoundedJson(request, MAX_CONTROL_BYTES, true);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }
    if (bodyRes.data.label !== undefined && typeof bodyRes.data.label !== "string") {
      return jsonResponse({ ok: false, error: "label must be a string" }, 400);
    }
    const label = cleanString(bodyRes.data.label, 64, "");

    const write_token = "ovgpu_wt_" + randomHex(24);
    const token_sha256 = await sha256Hex(write_token);
    const sql = this.ctx.storage.sql;

    sql.exec(
      `INSERT INTO fleet_enroll_tokens (token_sha256, fleet_id, label, created_at)
       VALUES (?, ?, ?, ?)`,
      token_sha256,
      auth.fleet.fleet_id,
      label,
      nowSec
    );

    const countRow = sql
      .exec(
        "SELECT COUNT(*) AS cnt FROM fleet_enroll_tokens WHERE fleet_id = ?",
        auth.fleet.fleet_id
      )
      .toArray()[0];
    const totalTokens = Number(countRow?.cnt || 0);
    if (totalTokens > MAX_ENROLL_TOKENS_PER_FLEET) {
      const excess = totalTokens - MAX_ENROLL_TOKENS_PER_FLEET;
      sql.exec(
        `DELETE FROM fleet_enroll_tokens
         WHERE fleet_id = ?
           AND token_sha256 IN (
             SELECT token_sha256 FROM fleet_enroll_tokens
             WHERE fleet_id = ?
             ORDER BY created_at ASC, token_sha256 ASC
             LIMIT ?
           )`,
        auth.fleet.fleet_id,
        auth.fleet.fleet_id,
        excess
      );
    }

    sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, auth.fleet.fleet_id);

    this.recordFleetEvent(
      auth.fleet.fleet_id,
      "token.created",
      "info",
      auth.role,
      String(auth.fleet.name || auth.fleet.fleet_id),
      label ? `Node token minted (${label})` : "Node token minted",
      nowSec
    );

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        write_token,
      },
      201,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetSync(request, origin, nowSec) {
    const fleet = await this.lookupFleetByWriteToken(request);
    if (!fleet) {
      return jsonResponse({ ok: false, error: "Invalid or missing fleet write_token" }, 401, {
        "Cache-Control": "no-store",
      });
    }

    const bodyRes = await readBoundedJson(request, MAX_FLEET_SYNC_BYTES, false);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }

    const validated = validateFleetSyncPayload(bodyRes.data, nowSec);
    if (!validated.ok) {
      return jsonResponse({ ok: false, error: validated.error }, 400);
    }

    const node = validated.node;
    const sql = this.ctx.storage.sql;

    const prevNodeRows = sql
      .exec(
        "SELECT denials, schedulable, label FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
        fleet.fleet_id,
        node.node_id
      )
      .toArray();
    const isFirstJoin = prevNodeRows.length === 0;
    const prevDenials = isFirstJoin ? 0 : Number(prevNodeRows[0].denials || 0);
    const currentSchedulable = isFirstJoin
      ? "active"
      : String(prevNodeRows[0].schedulable || "active");
    const prevLabel = isFirstJoin ? "" : String(prevNodeRows[0].label || "");
    const currentLabel = prevLabel === "test-heartbeat" ? "" : prevLabel;
    const allowRemoteInt = node.allow_remote_exec ? 1 : 0;

    sql.exec(
      `INSERT INTO fleet_nodes (
         fleet_id, node_id, hostname, surface, version, tier, updated_at, denials, schedulable, label, allow_remote_exec, is_synthetic, gpus_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', '', ?, 0, ?)
       ON CONFLICT(fleet_id, node_id) DO UPDATE SET
         hostname = excluded.hostname,
         surface = excluded.surface,
         version = excluded.version,
         tier = excluded.tier,
         updated_at = excluded.updated_at,
         denials = excluded.denials,
         label = CASE WHEN fleet_nodes.label = 'test-heartbeat' THEN '' ELSE fleet_nodes.label END,
         allow_remote_exec = excluded.allow_remote_exec,
         is_synthetic = 0,
         gpus_json = excluded.gpus_json`,
      fleet.fleet_id,
      node.node_id,
      node.hostname,
      node.surface,
      node.version,
      node.tier,
      node.updated_at,
      node.denials,
      allowRemoteInt,
      JSON.stringify(node.gpus)
    );

    if (isFirstJoin) {
      this.recordFleetEvent(
        fleet.fleet_id,
        "node.joined",
        "info",
        "node",
        node.hostname,
        `Enrolled ${node.gpus.length} GPU${node.gpus.length === 1 ? "" : "s"} via ${node.surface} (v${node.version})`,
        nowSec
      );
    } else if (node.denials > prevDenials) {
      const delta = node.denials - prevDenials;
      this.recordFleetEvent(
        fleet.fleet_id,
        "oom.contained",
        "warn",
        "shim",
        node.hostname,
        `Contained ${delta} over-limit VRAM allocation attempt${delta === 1 ? "" : "s"} without neighbor OOM`,
        nowSec
      );
    }

    // Reconcile any console-scheduled workloads already reported as running on this node
    const reportedIds = new Set();
    for (const g of node.gpus) {
      for (const sl of g.slices || []) {
        if (sl.id) reportedIds.add(String(sl.id));
        if (sl.slice_id) reportedIds.add(String(sl.slice_id));
        if (sl.name) reportedIds.add(String(sl.name));
      }
    }

    const policySnap = buildFleetPolicySnapshot(fleet);

    // Atomically claim queued unassigned slices onto this node if active, remote-exec capable, and capacity fits
    if (currentSchedulable === "active" && node.allow_remote_exec) {
      const unassignedRows = sql
        .exec(
          `SELECT workload_id, name, mem_limit_mb, compute_pct, policy
           FROM fleet_workloads
           WHERE fleet_id = ? AND node_id = '' AND state = 'scheduled'
           ORDER BY created_at ASC, workload_id ASC`,
          fleet.fleet_id
        )
        .toArray();
      if (unassignedRows.length > 0) {
        const assignedScheduledRows = sql
          .exec(
            `SELECT workload_id, name, gpu_index, mem_limit_mb, compute_pct
             FROM fleet_workloads
             WHERE fleet_id = ? AND node_id = ? AND state = 'scheduled'`,
            fleet.fleet_id,
            node.node_id
          )
          .toArray();
        const pendingByIdx = new Map();
        const pendingSmByIdx = new Map();
        const pendingCntByIdx = new Map();
        for (const aw of assignedScheduledRows) {
          if (reportedIds.has(String(aw.workload_id)) || reportedIds.has(String(aw.name))) {
            continue;
          }
          const idx = Number(aw.gpu_index || 0);
          pendingByIdx.set(idx, (pendingByIdx.get(idx) || 0) + Number(aw.mem_limit_mb || 0));
          pendingSmByIdx.set(idx, (pendingSmByIdx.get(idx) || 0) + Number(aw.compute_pct || 0));
          pendingCntByIdx.set(idx, (pendingCntByIdx.get(idx) || 0) + 1);
        }

        const gpuTrackers = node.gpus
          .filter((g) => g.healthy !== false)
          .map((g) => {
            const idx = Number(g.index || 0);
            const allocMb = Number(g.allocatable_mb ?? g.total_mb ?? 0);
            const reservedMb = Number(g.reserved_mb || 0) + (pendingByIdx.get(idx) || 0);
            const sliceSmSum = (g.slices || []).reduce(
              (acc, sl) => acc + Number(sl.compute_pct || 0),
              0
            );
            const baseSm = Math.max(Number(g.compute_reserved_pct || 0), sliceSmSum);
            const smPct = baseSm + (pendingSmByIdx.get(idx) || 0);
            const sliceCount = (g.slices || []).length + (pendingCntByIdx.get(idx) || 0);
            return { index: idx, allocMb, reservedMb, smPct, sliceCount };
          });

        for (const uw of unassignedRows) {
          const reqMb = Number(uw.mem_limit_mb || 0);
          const reqSm = Number(uw.compute_pct ?? 50);
          const uwPolicy = String(uw.policy || policySnap.default_policy || "binpack");
          let bestGpu = null;
          let bestRemaining = 0;

          for (const gt of gpuTrackers) {
            if (gt.sliceCount >= policySnap.max_slices_per_gpu) continue;
            if (
              policySnap.enforce_sm_cap &&
              uwPolicy !== "green-context" &&
              uwPolicy !== "vmm-balloon" &&
              gt.smPct + reqSm > 100
            ) {
              continue;
            }
            const effAlloc =
              uwPolicy === "vmm-balloon"
                ? Math.round(gt.allocMb * 1.35)
                : Math.max(0, gt.allocMb - policySnap.headroom_mb);
            const remaining = effAlloc - gt.reservedMb;
            if (gt.allocMb <= 0 || remaining < reqMb) continue;
            if (!bestGpu) {
              bestGpu = gt;
              bestRemaining = remaining;
            } else if (uwPolicy === "spread") {
              if (
                remaining > bestRemaining ||
                (remaining === bestRemaining && gt.index < bestGpu.index)
              ) {
                bestGpu = gt;
                bestRemaining = remaining;
              }
            } else if (
              remaining < bestRemaining ||
              (remaining === bestRemaining && gt.index < bestGpu.index)
            ) {
              bestGpu = gt;
              bestRemaining = remaining;
            }
          }

          if (bestGpu) {
            sql.exec(
              `UPDATE fleet_workloads
               SET node_id = ?, gpu_index = ?, updated_at = ?
               WHERE fleet_id = ? AND workload_id = ? AND node_id = ''`,
              node.node_id,
              bestGpu.index,
              nowSec,
              fleet.fleet_id,
              uw.workload_id
            );
            bestGpu.reservedMb += reqMb;
            bestGpu.smPct += reqSm;
            bestGpu.sliceCount += 1;
          }
        }
      }
    }

    const desiredRows = sql
      .exec(
        `SELECT workload_id, name, owner, node_id, gpu_index, mem_limit_mb, compute_pct, policy, command, state
         FROM fleet_workloads
         WHERE fleet_id = ? AND node_id = ?
         ORDER BY created_at ASC`,
        fleet.fleet_id,
        node.node_id
      )
      .toArray();
    const desired_workloads = desiredRows.map((w) => {
      let state = String(w.state || "scheduled");
      if (state === "scheduled" && (reportedIds.has(String(w.workload_id)) || reportedIds.has(String(w.name)))) {
        state = "running";
        sql.exec(
          "UPDATE fleet_workloads SET state = 'running', node_id = ?, updated_at = ? WHERE fleet_id = ? AND workload_id = ?",
          node.node_id,
          nowSec,
          fleet.fleet_id,
          w.workload_id
        );
      }
      return {
        workload_id: String(w.workload_id),
        name: String(w.name),
        owner: String(w.owner),
        node_id: String(w.node_id || node.node_id),
        gpu_index: Number(w.gpu_index || 0),
        mem_limit_mb: Number(w.mem_limit_mb || 0),
        compute_pct: Number(w.compute_pct || 50),
        policy: String(w.policy || "hard_cap"),
        command: String(w.command || ""),
        state,
      };
    });

    // Reconcile pending slice stop requests for this node
    const stopRows = sql
      .exec(
        `SELECT slice_id, node_id
         FROM fleet_stop_requests
         WHERE fleet_id = ? AND (node_id = ? OR node_id = '')
         ORDER BY created_at ASC`,
        fleet.fleet_id,
        node.node_id
      )
      .toArray();
    const desired_stops = [];
    let otherNodesIds = null;
    for (const sr of stopRows) {
      const sid = String(sr.slice_id || "");
      const targetNode = String(sr.node_id || "");
      if (!sid) continue;
      if (reportedIds.has(sid)) {
        if (!targetNode) {
          sql.exec(
            "UPDATE fleet_stop_requests SET node_id = ? WHERE fleet_id = ? AND slice_id = ?",
            node.node_id,
            fleet.fleet_id,
            sid
          );
        }
        desired_stops.push(sid);
      } else if (targetNode === node.node_id) {
        sql.exec(
          "DELETE FROM fleet_stop_requests WHERE fleet_id = ? AND slice_id = ?",
          fleet.fleet_id,
          sid
        );
      } else {
        if (otherNodesIds === null) {
          otherNodesIds = new Set();
          const otherRows = sql
            .exec(
              "SELECT gpus_json FROM fleet_nodes WHERE fleet_id = ? AND node_id != ?",
              fleet.fleet_id,
              node.node_id
            )
            .toArray();
          for (const orow of otherRows) {
            let ogpus = [];
            try {
              ogpus = JSON.parse(orow.gpus_json || "[]");
            } catch {
              ogpus = [];
            }
            for (const og of ogpus) {
              for (const osl of og.slices || []) {
                if (osl.id) otherNodesIds.add(String(osl.id));
                if (osl.slice_id) otherNodesIds.add(String(osl.slice_id));
                if (osl.name) otherNodesIds.add(String(osl.name));
              }
            }
          }
        }
        if (!otherNodesIds.has(sid)) {
          sql.exec(
            "DELETE FROM fleet_stop_requests WHERE fleet_id = ? AND slice_id = ?",
            fleet.fleet_id,
            sid
          );
        }
      }
    }

    // Cap max nodes per fleet at 256 (evict oldest stale if exceeded)
    const countRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM fleet_nodes WHERE fleet_id = ?", fleet.fleet_id)
      .toArray()[0];
    const nodeCount = Number(countRow?.cnt || 0);
    if (nodeCount > MAX_NODES_PER_FLEET) {
      const excess = nodeCount - MAX_NODES_PER_FLEET;
      sql.exec(
        `DELETE FROM fleet_nodes
         WHERE fleet_id = ?
           AND node_id IN (
             SELECT node_id FROM fleet_nodes
             WHERE fleet_id = ?
             ORDER BY updated_at ASC, node_id ASC
             LIMIT ?
           )`,
        fleet.fleet_id,
        fleet.fleet_id,
        excess
      );
    }

    sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, fleet.fleet_id);

    const activeCutoff = nowSec - NODE_ONLINE_WINDOW_SEC;
    const activeRow = sql
      .exec(
        "SELECT COUNT(*) AS cnt FROM fleet_nodes WHERE fleet_id = ? AND updated_at >= ?",
        fleet.fleet_id,
        activeCutoff
      )
      .toArray()[0];

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(fleet.fleet_id),
        nodes_active: Number(activeRow?.cnt || 0),
        schedulable: currentSchedulable,
        label: currentLabel,
        default_policy: policySnap.default_policy,
        policy: policySnap,
        desired_workloads,
        desired_stops,
        dashboard_url: fleet.derived_view_key
          ? `${origin}/fleet#key=${fleet.derived_view_key}`
          : `${origin}/fleet`,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetState(request, nowSec) {
    const rawToken = extractBearerToken(request);
    const hasBrowserOrigin = Boolean((request.headers.get("origin") || "").trim());
    if (hasBrowserOrigin && rawToken && rawToken.startsWith("ovgpu_wt_")) {
      return jsonResponse(
        {
          ok: false,
          error:
            "Forbidden: write_token cannot be used from a browser Origin, use read-only ovgpu_vk_ view_key",
        },
        403,
        { "Cache-Control": "no-store" }
      );
    }

    const auth = await this.lookupFleetByViewOrWriteToken(request);
    if (!auth) {
      return jsonResponse({ ok: false, error: "Invalid or missing fleet token" }, 401, {
        "Cache-Control": "no-store",
      });
    }
    if (hasBrowserOrigin && auth.role === "write") {
      return jsonResponse(
        {
          ok: false,
          error:
            "Forbidden: write_token cannot be used from a browser Origin, use read-only ovgpu_vk_ view_key",
        },
        403,
        { "Cache-Control": "no-store" }
      );
    }

    const { fleet, role } = auth;
    const policySnap = buildFleetPolicySnapshot(fleet);
    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec(
        `SELECT node_id, hostname, surface, version, tier, updated_at, denials, schedulable, label, allow_remote_exec, is_synthetic, gpus_json
         FROM fleet_nodes
         WHERE fleet_id = ?
         ORDER BY hostname ASC, node_id ASC`,
        fleet.fleet_id
      )
      .toArray();

    const syntheticNodeIds = new Set();
    for (const r of rows) {
      if (Number(r.is_synthetic || 0) === 1 || String(r.label || "") === "test-heartbeat") {
        syntheticNodeIds.add(String(r.node_id));
      }
    }

    const workloadRows = sql
      .exec(
        `SELECT workload_id, name, owner, node_id, gpu_index, mem_limit_mb, compute_pct, policy, command, state, created_at, updated_at
         FROM fleet_workloads
         WHERE fleet_id = ?
         ORDER BY created_at DESC`,
        fleet.fleet_id
      )
      .toArray();

    const workloads = workloadRows.map((w) => {
      const nid = String(w.node_id || "");
      const rawState = String(w.state || "scheduled");
      const isSim = Boolean(nid && syntheticNodeIds.has(nid));
      return {
        workload_id: String(w.workload_id),
        name: String(w.name),
        owner: String(w.owner || "console/default"),
        node_id: nid,
        gpu_index: Number(w.gpu_index || 0),
        mem_limit_mb: Number(w.mem_limit_mb || 0),
        compute_pct: Number(w.compute_pct || 50),
        policy: String(w.policy || "hard_cap"),
        command: String(w.command || ""),
        state: isSim && rawState === "scheduled" ? "running" : rawState,
        simulated: isSim,
        created_at: Number(w.created_at || nowSec),
        updated_at: Number(w.updated_at || nowSec),
      };
    });

    const workloadsByTarget = new Map();
    for (const w of workloads) {
      if (!w.node_id) continue;
      const key = `${w.node_id}:${w.gpu_index}`;
      if (!workloadsByTarget.has(key)) workloadsByTarget.set(key, []);
      workloadsByTarget.get(key).push(w);
    }

    const stopReqRows = sql
      .exec(
        "SELECT slice_id, node_id FROM fleet_stop_requests WHERE fleet_id = ?",
        fleet.fleet_id
      )
      .toArray();
    const stoppingGlobal = new Set();
    const stoppingByNode = new Map();
    for (const sr of stopReqRows) {
      const sid = String(sr.slice_id || "");
      const nid = String(sr.node_id || "");
      if (!sid) continue;
      if (!nid) {
        stoppingGlobal.add(sid);
      } else {
        if (!stoppingByNode.has(nid)) stoppingByNode.set(nid, new Set());
        stoppingByNode.get(nid).add(sid);
      }
    }

    const eventRows = sql
      .exec(
        `SELECT event_id, kind, severity, actor, subject, detail, created_at
         FROM fleet_events
         WHERE fleet_id = ?
         ORDER BY event_id DESC
         LIMIT 50`,
        fleet.fleet_id
      )
      .toArray();

    const events = eventRows.map((e) => ({
      event_id: Number(e.event_id),
      kind: String(e.kind),
      severity: String(e.severity || "info"),
      actor: String(e.actor || "system"),
      subject: String(e.subject || ""),
      detail: String(e.detail || ""),
      created_at: Number(e.created_at || nowSec),
    }));

    let nodes_online = 0;
    let nodes_simulated = 0;
    let nodes_cordoned = 0;
    let physical_gpus = 0;
    let healthy_gpus = 0;
    let active_slices = 0;
    let gpus_with_slices = 0;
    let total_vram_mb = 0;
    let allocatable_vram_mb = 0;
    let reserved_vram_mb = 0;
    let used_vram_mb = 0;
    let free_vram_mb = 0;
    let stranded_vram_mb = 0;
    let contained_denials = 0;
    let hourlySavingsUsd = 0;

    const nodes = rows.map((row) => {
      const updatedAt = Number(row.updated_at || 0);
      const age_seconds = Math.max(0, nowSec - updatedAt);
      const label = String(row.label || "");
      const is_synthetic =
        Number(row.is_synthetic || 0) === 1 || label === "test-heartbeat";
      if (is_synthetic) nodes_simulated += 1;
      const online = is_synthetic ? true : age_seconds <= NODE_ONLINE_WINDOW_SEC;
      if (online) nodes_online += 1;

      const schedulable = String(row.schedulable || "active");
      if (schedulable !== "active") nodes_cordoned += 1;

      const allow_remote_exec = is_synthetic
        ? true
        : String(row.surface) === "k8s_plugin"
          ? false
          : Number(row.allow_remote_exec || 0) === 1;
      const execution_mode = is_synthetic
        ? "simulated"
        : String(row.surface) === "k8s_plugin"
          ? "k8s"
          : allow_remote_exec
            ? "remote_exec"
            : "telemetry_only";

      const denials = Number(row.denials || 0);
      contained_denials += denials;

      let gpus = [];
      try {
        gpus = JSON.parse(row.gpus_json || "[]");
      } catch {
        gpus = [];
      }

      const nodeStopSet = stoppingByNode.get(String(row.node_id));
      let prunedSyntheticStop = false;
      const prunedSliceIds = [];

      const hydratedGpus = gpus.map((gpu) => {
        const gIdx = Number(gpu.index || 0);
        const rawSlices = Array.isArray(gpu.slices) ? gpu.slices : [];
        const existingSlices = [];
        for (const s of rawSlices) {
          const sid = String(s.slice_id || s.id || "");
          const sname = String(s.name || "");
          const isStopping =
            stoppingGlobal.has(sid) ||
            (sname && stoppingGlobal.has(sname)) ||
            Boolean(nodeStopSet && (nodeStopSet.has(sid) || (sname && nodeStopSet.has(sname))));
          if (isStopping && is_synthetic) {
            prunedSyntheticStop = true;
            if (sid) prunedSliceIds.push(sid);
            if (sname) prunedSliceIds.push(sname);
            continue;
          }
          existingSlices.push(isStopping ? { ...s, state: "stopping" } : { ...s });
        }
        const existingIds = new Set(
          existingSlices.map((s) => String(s.slice_id || s.id || ""))
        );
        const existingNames = new Set(existingSlices.map((s) => String(s.name || "")));

        let extraReservedMb = 0;
        let extraComputePct = 0;
        const targetWorkloads = workloadsByTarget.get(`${row.node_id}:${gIdx}`) || [];
        for (const w of targetWorkloads) {
          if (existingIds.has(w.workload_id) || existingNames.has(w.name)) continue;
          extraReservedMb += w.mem_limit_mb;
          extraComputePct += w.compute_pct;
          existingSlices.push({
            id: w.workload_id,
            slice_id: w.workload_id,
            workload_id: w.workload_id,
            name: w.name,
            owner: w.owner,
            mem_limit_mb: w.mem_limit_mb,
            reserved_mb: w.mem_limit_mb,
            memory_mb: w.mem_limit_mb,
            mem_used_mb: is_synthetic ? Math.round(w.mem_limit_mb * 0.85) : 0,
            used_mb: is_synthetic ? Math.round(w.mem_limit_mb * 0.85) : 0,
            compute_pct: w.compute_pct,
            policy: w.policy,
            command: w.command,
            state: is_synthetic ? "running" : w.state,
            simulated: is_synthetic,
            source: "console",
          });
        }

        const tMb = Number(gpu.total_mb || 0);
        const aMb = Number(gpu.allocatable_mb ?? tMb);
        const baseReservedMb = prunedSyntheticStop
          ? existingSlices
              .filter((s) => s.source !== "console")
              .reduce((acc, s) => acc + Number(s.reserved_mb ?? s.mem_limit_mb ?? 0), 0)
          : Number(gpu.reserved_mb || 0);
        const baseComputePct = prunedSyntheticStop
          ? existingSlices
              .filter((s) => s.source !== "console")
              .reduce((acc, s) => acc + Number(s.compute_pct || 0), 0)
          : Number(gpu.compute_reserved_pct || 0);
        const rMb = baseReservedMb + extraReservedMb;
        const uMb = prunedSyntheticStop
          ? existingSlices.reduce((acc, s) => acc + Number(s.used_mb ?? s.mem_used_mb ?? 0), 0)
          : Number(gpu.used_mb || 0);
        const fMb =
          extraReservedMb > 0 || prunedSyntheticStop
            ? Math.max(0, aMb - rMb)
            : Number(gpu.free_mb ?? Math.max(0, aMb - rMb));
        const compPct = Math.min(100, baseComputePct + extraComputePct);

        physical_gpus += 1;
        if (gpu.healthy !== false) healthy_gpus += 1;

        const sliceCount = existingSlices.length;
        active_slices += sliceCount;

        total_vram_mb += tMb;
        allocatable_vram_mb += aMb;
        reserved_vram_mb += rMb;
        used_vram_mb += uMb;
        free_vram_mb += fMb;

        if (sliceCount >= 1) {
          gpus_with_slices += 1;
          stranded_vram_mb += Math.max(0, aMb - rMb);
          const rate = estimateGpuHourlyRateUsd(gpu.name);
          hourlySavingsUsd += Math.max(0, sliceCount - 1) * rate;
        }

        return {
          ...gpu,
          reserved_mb: rMb,
          used_mb: uMb,
          free_mb: fMb,
          compute_reserved_pct: compPct,
          slices: existingSlices,
        };
      });

      if (prunedSyntheticStop) {
        const cleanedGpus = gpus.map((gpu) => {
          const kept = (Array.isArray(gpu.slices) ? gpu.slices : []).filter((s) => {
            const sid = String(s.slice_id || s.id || "");
            const sname = String(s.name || "");
            return !(
              stoppingGlobal.has(sid) ||
              (sname && stoppingGlobal.has(sname)) ||
              Boolean(nodeStopSet && (nodeStopSet.has(sid) || (sname && nodeStopSet.has(sname))))
            );
          });
          const nextRes = kept.reduce(
            (acc, s) => acc + Number(s.reserved_mb ?? s.mem_limit_mb ?? 0),
            0
          );
          const nextUsed = kept.reduce(
            (acc, s) => acc + Number(s.used_mb ?? s.mem_used_mb ?? 0),
            0
          );
          const nextSm = Math.min(
            100,
            kept.reduce((acc, s) => acc + Number(s.compute_pct || 0), 0)
          );
          const aMb = Number(gpu.allocatable_mb ?? gpu.total_mb ?? 0);
          return {
            ...gpu,
            reserved_mb: nextRes,
            used_mb: nextUsed,
            free_mb: Math.max(0, aMb - nextRes),
            compute_reserved_pct: nextSm,
            slices: kept,
          };
        });
        sql.exec(
          "UPDATE fleet_nodes SET gpus_json = ?, is_synthetic = 1 WHERE fleet_id = ? AND node_id = ?",
          JSON.stringify(cleanedGpus),
          fleet.fleet_id,
          String(row.node_id)
        );
        for (const pid of prunedSliceIds) {
          sql.exec(
            "DELETE FROM fleet_stop_requests WHERE fleet_id = ? AND slice_id = ?",
            fleet.fleet_id,
            pid
          );
        }
      }

      return {
        node_id: String(row.node_id),
        hostname: String(row.hostname),
        surface: String(row.surface),
        version: String(row.version),
        tier: String(row.tier),
        schedulable,
        label,
        allow_remote_exec,
        is_synthetic,
        execution_mode,
        updated_at: updatedAt,
        age_seconds,
        online,
        denials,
        gpus: hydratedGpus,
      };
    });

    const packing_ratio =
      active_slices > 0
        ? Math.round(Math.max(1, active_slices / Math.max(1, gpus_with_slices)) * 100) / 100
        : physical_gpus > 0
          ? 1
          : 0;

    const estimated_hourly_savings_usd = Math.round(hourlySavingsUsd * 100) / 100;

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(fleet.fleet_id),
        name: String(fleet.name),
        role,
        default_policy: policySnap.default_policy,
        policy: policySnap,
        updated_at: Number(fleet.updated_at || nowSec),
        summary: {
          nodes_total: nodes.length,
          nodes_online,
          nodes_simulated,
          nodes_cordoned,
          physical_gpus,
          healthy_gpus,
          active_slices,
          queued_workloads: workloads.filter((w) => w.state === "scheduled").length,
          packing_ratio,
          total_vram_mb,
          allocatable_vram_mb,
          reserved_vram_mb,
          used_vram_mb,
          free_vram_mb,
          stranded_vram_mb,
          contained_denials,
          estimated_hourly_savings_usd,
        },
        nodes,
        workloads,
        events,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetUpdateSettings(request, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    const bodyRes = await readBoundedJson(request, MAX_CONTROL_BYTES, false);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }

    const curSnap = buildFleetPolicySnapshot(auth.fleet);
    let nextName = String(auth.fleet.name || "My GPU Fleet");
    let nextPolicy = curSnap.default_policy;
    let nextMemMb = curSnap.default_mem_mb;
    let nextSmPct = curSnap.default_sm_pct;
    let nextHeadroomMb = curSnap.headroom_mb;
    let nextMaxSlices = curSnap.max_slices_per_gpu;
    let nextEnforceSm = curSnap.enforce_sm_cap;
    const changes = [];

    if (bodyRes.data.name !== undefined) {
      if (typeof bodyRes.data.name !== "string" || bodyRes.data.name.trim().length === 0) {
        return jsonResponse({ ok: false, error: "name must be a non-empty string" }, 400);
      }
      nextName = cleanString(bodyRes.data.name, 80, nextName);
      if (nextName !== auth.fleet.name) {
        changes.push(`renamed to "${nextName}"`);
      }
    }

    if (bodyRes.data.default_policy !== undefined) {
      if (
        typeof bodyRes.data.default_policy !== "string" ||
        !ALLOWED_FLEET_POLICIES.has(bodyRes.data.default_policy.trim())
      ) {
        return jsonResponse(
          { ok: false, error: "default_policy must be binpack, spread, hard_cap, green-context, or vmm-balloon" },
          400
        );
      }
      nextPolicy = bodyRes.data.default_policy.trim();
      if (nextPolicy !== curSnap.default_policy) {
        changes.push(`policy ${nextPolicy}`);
      }
    }

    if (bodyRes.data.default_mem_mb !== undefined) {
      if (typeof bodyRes.data.default_mem_mb !== "number" || !Number.isFinite(bodyRes.data.default_mem_mb)) {
        return jsonResponse({ ok: false, error: "default_mem_mb must be a finite number" }, 400);
      }
      nextMemMb = clampInt(bodyRes.data.default_mem_mb, 256, 16777216);
      if (nextMemMb !== curSnap.default_mem_mb) {
        changes.push(`default VRAM ${Math.round((nextMemMb / 1024) * 10) / 10} GiB`);
      }
    }

    if (bodyRes.data.default_sm_pct !== undefined) {
      if (typeof bodyRes.data.default_sm_pct !== "number" || !Number.isFinite(bodyRes.data.default_sm_pct)) {
        return jsonResponse({ ok: false, error: "default_sm_pct must be a finite number" }, 400);
      }
      nextSmPct = clampInt(bodyRes.data.default_sm_pct, 5, 100);
      if (nextSmPct !== curSnap.default_sm_pct) {
        changes.push(`default SM ${nextSmPct}%`);
      }
    }

    if (bodyRes.data.headroom_mb !== undefined) {
      if (typeof bodyRes.data.headroom_mb !== "number" || !Number.isFinite(bodyRes.data.headroom_mb)) {
        return jsonResponse({ ok: false, error: "headroom_mb must be a finite number" }, 400);
      }
      nextHeadroomMb = clampInt(bodyRes.data.headroom_mb, 0, 65536);
      if (nextHeadroomMb !== curSnap.headroom_mb) {
        changes.push(`headroom ${Math.round((nextHeadroomMb / 1024) * 10) / 10} GiB`);
      }
    }

    if (bodyRes.data.max_slices_per_gpu !== undefined) {
      if (
        typeof bodyRes.data.max_slices_per_gpu !== "number" ||
        !Number.isFinite(bodyRes.data.max_slices_per_gpu)
      ) {
        return jsonResponse({ ok: false, error: "max_slices_per_gpu must be a finite number" }, 400);
      }
      nextMaxSlices = clampInt(bodyRes.data.max_slices_per_gpu, 1, 32);
      if (nextMaxSlices !== curSnap.max_slices_per_gpu) {
        changes.push(`max ${nextMaxSlices} slices/GPU`);
      }
    }

    if (bodyRes.data.enforce_sm_cap !== undefined) {
      if (typeof bodyRes.data.enforce_sm_cap !== "boolean") {
        return jsonResponse({ ok: false, error: "enforce_sm_cap must be a boolean" }, 400);
      }
      nextEnforceSm = bodyRes.data.enforce_sm_cap;
      if (nextEnforceSm !== curSnap.enforce_sm_cap) {
        changes.push(`SM cap ${nextEnforceSm ? "strict 100%" : "overcommit allowed"}`);
      }
    }

    this.ctx.storage.sql.exec(
      `UPDATE fleets
       SET name = ?, default_policy = ?, default_mem_mb = ?, default_sm_pct = ?, headroom_mb = ?, max_slices_per_gpu = ?, enforce_sm_cap = ?, updated_at = ?
       WHERE fleet_id = ?`,
      nextName,
      nextPolicy,
      nextMemMb,
      nextSmPct,
      nextHeadroomMb,
      nextMaxSlices,
      nextEnforceSm ? 1 : 0,
      nowSec,
      auth.fleet.fleet_id
    );

    if (changes.length > 0) {
      this.recordFleetEvent(
        auth.fleet.fleet_id,
        "fleet.settings_updated",
        "info",
        auth.role,
        nextName,
        `Updated auto-slicing policy: ${changes.join(", ")}`,
        nowSec
      );
    }

    const updatedPolicy = {
      default_policy: nextPolicy,
      default_mem_mb: nextMemMb,
      default_sm_pct: nextSmPct,
      headroom_mb: nextHeadroomMb,
      max_slices_per_gpu: nextMaxSlices,
      enforce_sm_cap: nextEnforceSm,
    };

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        name: nextName,
        default_policy: nextPolicy,
        policy: updatedPolicy,
        updated_at: nowSec,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetUpdateNode(request, rawNodeId, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    let nodeId = rawNodeId;
    try {
      nodeId = decodeURIComponent(rawNodeId);
    } catch {
      return jsonResponse({ ok: false, error: "Malformed node_id path segment" }, 400);
    }
    nodeId = nodeId.trim();
    if (!nodeId || nodeId.length > 128) {
      return jsonResponse({ ok: false, error: "Invalid node_id" }, 400);
    }

    const bodyRes = await readBoundedJson(request, MAX_CONTROL_BYTES, false);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }

    const sql = this.ctx.storage.sql;
    const rows = sql
      .exec(
        "SELECT hostname, schedulable, label FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
        auth.fleet.fleet_id,
        nodeId
      )
      .toArray();
    if (!rows[0]) {
      return jsonResponse({ ok: false, error: "Node not found in fleet" }, 404, {
        "Cache-Control": "no-store",
      });
    }

    let nextSchedulable = String(rows[0].schedulable || "active");
    let nextLabel = String(rows[0].label || "");

    if (bodyRes.data.schedulable !== undefined) {
      if (
        typeof bodyRes.data.schedulable !== "string" ||
        !ALLOWED_NODE_SCHEDULABLE.has(bodyRes.data.schedulable.trim())
      ) {
        return jsonResponse(
          { ok: false, error: "schedulable must be active, cordoned, or draining" },
          400
        );
      }
      nextSchedulable = bodyRes.data.schedulable.trim();
    }

    if (bodyRes.data.label !== undefined) {
      if (typeof bodyRes.data.label !== "string") {
        return jsonResponse({ ok: false, error: "label must be a string" }, 400);
      }
      nextLabel = cleanString(bodyRes.data.label, 64, "");
    }

    sql.exec(
      "UPDATE fleet_nodes SET schedulable = ?, label = ? WHERE fleet_id = ? AND node_id = ?",
      nextSchedulable,
      nextLabel,
      auth.fleet.fleet_id,
      nodeId
    );
    sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, auth.fleet.fleet_id);

    const eventKind =
      nextSchedulable === "cordoned"
        ? "node.cordoned"
        : nextSchedulable === "draining"
          ? "node.draining"
          : "node.updated";
    const eventSeverity = nextSchedulable === "active" ? "info" : "warn";
    this.recordFleetEvent(
      auth.fleet.fleet_id,
      eventKind,
      eventSeverity,
      auth.role,
      String(rows[0].hostname || nodeId),
      `Scheduling state: ${nextSchedulable}${nextLabel ? ` · label: ${nextLabel}` : ""}`,
      nowSec
    );

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        node_id: nodeId,
        schedulable: nextSchedulable,
        label: nextLabel,
        updated_at: nowSec,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetDeleteNode(request, rawNodeId, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    let nodeId = rawNodeId;
    try {
      nodeId = decodeURIComponent(rawNodeId);
    } catch {
      return jsonResponse({ ok: false, error: "Malformed node_id path segment" }, 400);
    }
    nodeId = nodeId.trim();
    if (!nodeId || nodeId.length > 128) {
      return jsonResponse({ ok: false, error: "Invalid node_id" }, 400);
    }

    const sql = this.ctx.storage.sql;
    const existing = sql
      .exec(
        "SELECT hostname FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
        auth.fleet.fleet_id,
        nodeId
      )
      .toArray();

    sql.exec(
      "DELETE FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
      auth.fleet.fleet_id,
      nodeId
    );
    sql.exec(
      "DELETE FROM fleet_workloads WHERE fleet_id = ? AND node_id = ?",
      auth.fleet.fleet_id,
      nodeId
    );
    sql.exec(
      "DELETE FROM fleet_stop_requests WHERE fleet_id = ? AND node_id = ?",
      auth.fleet.fleet_id,
      nodeId
    );
    sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, auth.fleet.fleet_id);

    if (existing.length > 0) {
      this.recordFleetEvent(
        auth.fleet.fleet_id,
        "node.removed",
        "info",
        auth.role,
        String(existing[0].hostname || nodeId),
        `Removed node ${nodeId} from fleet inventory`,
        nowSec
      );
    }

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        node_id: nodeId,
        deleted: existing.length > 0,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetCreateWorkload(request, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    const bodyRes = await readBoundedJson(request, MAX_CONTROL_BYTES, false);
    if (!bodyRes.ok) {
      return jsonResponse({ ok: false, error: bodyRes.error }, bodyRes.status);
    }
    const body = bodyRes.data;

    const policySnap = buildFleetPolicySnapshot(auth.fleet);
    if (typeof body.name !== "string" || body.name.trim().length === 0) {
      return jsonResponse({ ok: false, error: "name must be a non-empty string" }, 400);
    }
    const name = cleanString(body.name, 80, "");
    const owner = cleanString(body.owner, 80, "console/default") || "console/default";
    let node_id = cleanString(body.node_id, 128, "");
    let gpu_index =
      typeof body.gpu_index === "number" && Number.isFinite(body.gpu_index)
        ? clampInt(body.gpu_index, 0, 63)
        : 0;

    let rawMem = body.mem_limit_mb;
    if (rawMem === undefined || rawMem === null) {
      rawMem = policySnap.default_mem_mb;
    }
    if (typeof rawMem !== "number" || !Number.isFinite(rawMem)) {
      return jsonResponse({ ok: false, error: "mem_limit_mb must be a finite number" }, 400);
    }
    const mem_limit_mb = clampInt(rawMem, 256, 16777216);

    let rawCompute = body.compute_pct;
    if (rawCompute === undefined || rawCompute === null) {
      rawCompute = policySnap.default_sm_pct;
    }
    if (typeof rawCompute !== "number" || !Number.isFinite(rawCompute)) {
      return jsonResponse({ ok: false, error: "compute_pct must be a finite number" }, 400);
    }
    const compute_pct = clampInt(rawCompute, 5, 100);

    let policy = String(policySnap.default_policy || "hard_cap");
    if (body.policy !== undefined) {
      if (typeof body.policy !== "string" || !ALLOWED_FLEET_POLICIES.has(body.policy.trim())) {
        return jsonResponse(
          { ok: false, error: "policy must be binpack, spread, hard_cap, green-context, or vmm-balloon" },
          400
        );
      }
      policy = body.policy.trim();
    }
    const command = cleanString(body.command, 256, "python3 train.py");

    const sql = this.ctx.storage.sql;
    const countRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM fleet_workloads WHERE fleet_id = ?", auth.fleet.fleet_id)
      .toArray()[0];
    if (Number(countRow?.cnt || 0) >= MAX_WORKLOADS_PER_FLEET) {
      return jsonResponse(
        { ok: false, error: `Maximum ${MAX_WORKLOADS_PER_FLEET} active console workloads reached` },
        429,
        { "Cache-Control": "no-store" }
      );
    }

    if (node_id) {
      const nodeRows = sql
        .exec(
          "SELECT hostname, surface, updated_at, schedulable, label, allow_remote_exec, is_synthetic, gpus_json FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
          auth.fleet.fleet_id,
          node_id
        )
        .toArray();
      if (!nodeRows[0]) {
        return jsonResponse({ ok: false, error: `Target node ${node_id} not found` }, 404);
      }
      const nd = nodeRows[0];
      const isSyn = Number(nd.is_synthetic || 0) === 1 || String(nd.label || "") === "test-heartbeat";
      if (!isSyn && String(nd.surface || "") === "k8s_plugin") {
        return jsonResponse(
          {
            ok: false,
            error: `Node ${nd.hostname || node_id} is managed by Kubernetes. Apply Pod YAML with open-vgpu.ai/gpumem instead of remote shell launch`,
          },
          409
        );
      }
      if (!isSyn && Number(nd.allow_remote_exec || 0) === 0 && body.force !== true) {
        return jsonResponse(
          {
            ok: false,
            error: `Node ${nd.hostname || node_id} is linked in telemetry-only mode. Re-link with --allow-remote-exec or run open-vgpu run on the host`,
          },
          409
        );
      }
      if (!isSyn && nowSec - Number(nd.updated_at || 0) > NODE_ONLINE_WINDOW_SEC && body.force !== true) {
        return jsonResponse(
          {
            ok: false,
            error: `Node ${nd.hostname || node_id} is offline (last heartbeat > 180s ago)`,
          },
          409
        );
      }
      const sched = String(nd.schedulable || "active");
      if (sched !== "active" && body.force !== true) {
        return jsonResponse(
          {
            ok: false,
            error: `Node ${nd.hostname || node_id} is ${sched} and not accepting new slices`,
          },
          409
        );
      }
      let gpus = [];
      try {
        gpus = JSON.parse(nd.gpus_json || "[]");
      } catch {
        gpus = [];
      }
      const targetGpu = gpus.find((g) => Number(g.index || 0) === gpu_index);
      if (!targetGpu) {
        return jsonResponse(
          { ok: false, error: `GPU ${gpu_index} not found on node ${node_id}` },
          404
        );
      }

      const reportedSet = new Set();
      let sliceSmSum = 0;
      const liveSlices = Array.isArray(targetGpu.slices) ? targetGpu.slices : [];
      for (const sl of liveSlices) {
        if (sl.id) reportedSet.add(String(sl.id));
        if (sl.slice_id) reportedSet.add(String(sl.slice_id));
        if (sl.name) reportedSet.add(String(sl.name));
        sliceSmSum += Number(sl.compute_pct || 0);
      }

      const pendingRows = sql
        .exec(
          "SELECT workload_id, name, mem_limit_mb, compute_pct FROM fleet_workloads WHERE fleet_id = ? AND node_id = ? AND gpu_index = ? AND state = 'scheduled'",
          auth.fleet.fleet_id,
          node_id,
          gpu_index
        )
        .toArray();
      let pendingMb = 0;
      let pendingSm = 0;
      let pendingCount = 0;
      for (const pw of pendingRows) {
        if (reportedSet.has(String(pw.workload_id)) || reportedSet.has(String(pw.name))) continue;
        pendingMb += Number(pw.mem_limit_mb || 0);
        pendingSm += Number(pw.compute_pct || 0);
        pendingCount += 1;
      }

      const currentSliceCount = liveSlices.length + pendingCount;
      if (currentSliceCount >= policySnap.max_slices_per_gpu && body.force !== true) {
        return jsonResponse(
          {
            ok: false,
            error: `GPU ${gpu_index} already has ${currentSliceCount} slices (fleet policy max_slices_per_gpu is ${policySnap.max_slices_per_gpu})`,
          },
          409
        );
      }

      const allocMb = Number(targetGpu.allocatable_mb ?? targetGpu.total_mb ?? 0);
      const currentReserved = Number(targetGpu.reserved_mb || 0) + pendingMb;
      const maxAllowed =
        policy === "vmm-balloon"
          ? Math.round(allocMb * 1.35)
          : Math.max(0, allocMb - policySnap.headroom_mb);
      if (allocMb > 0 && currentReserved + mem_limit_mb > maxAllowed) {
        return jsonResponse(
          {
            ok: false,
            error: `Insufficient VRAM on GPU ${gpu_index}: ${Math.max(0, maxAllowed - currentReserved)} MiB available under ${policy} policy`,
          },
          409
        );
      }

      const baseSmPct = Math.max(Number(targetGpu.compute_reserved_pct || 0), sliceSmSum);
      const currentSmPct = baseSmPct + pendingSm;
      if (
        policySnap.enforce_sm_cap &&
        policy !== "green-context" &&
        policy !== "vmm-balloon" &&
        currentSmPct + compute_pct > 100 &&
        body.force !== true
      ) {
        return jsonResponse(
          {
            ok: false,
            error: `Insufficient SM compute budget on GPU ${gpu_index}: ${Math.max(0, 100 - currentSmPct)}% SM available (requested ${compute_pct}%)`,
          },
          409
        );
      }
    } else {
      const onlineCutoff = nowSec - NODE_ONLINE_WINDOW_SEC;
      const activeNodes = sql
        .exec(
          `SELECT node_id, surface, label, allow_remote_exec, is_synthetic, updated_at, gpus_json
           FROM fleet_nodes
           WHERE fleet_id = ?
             AND schedulable = 'active'
             AND (updated_at >= ? OR is_synthetic = 1 OR label = 'test-heartbeat')
           ORDER BY node_id ASC`,
          auth.fleet.fleet_id,
          onlineCutoff
        )
        .toArray()
        .filter((ndRow) => {
          const isSyn =
            Number(ndRow.is_synthetic || 0) === 1 || String(ndRow.label || "") === "test-heartbeat";
          if (isSyn) return true;
          if (String(ndRow.surface || "") === "k8s_plugin") return false;
          return Number(ndRow.allow_remote_exec || 0) === 1;
        });

      if (activeNodes.length > 0) {
        const scheduledRows = sql
          .exec(
            `SELECT workload_id, name, node_id, gpu_index, mem_limit_mb, compute_pct
             FROM fleet_workloads
             WHERE fleet_id = ? AND node_id != '' AND state = 'scheduled'`,
            auth.fleet.fleet_id
          )
          .toArray();
        const scheduledByGpu = new Map();
        for (const sr of scheduledRows) {
          const key = `${sr.node_id}:${Number(sr.gpu_index || 0)}`;
          if (!scheduledByGpu.has(key)) scheduledByGpu.set(key, []);
          scheduledByGpu.get(key).push(sr);
        }

        let bestCandidate = null;
        for (const ndRow of activeNodes) {
          let gpus = [];
          try {
            gpus = JSON.parse(ndRow.gpus_json || "[]");
          } catch {
            gpus = [];
          }
          for (const gpu of gpus) {
            if (gpu.healthy === false) continue;
            const gIdx = Number(gpu.index || 0);
            const allocMb = Number(gpu.allocatable_mb ?? gpu.total_mb ?? 0);
            if (allocMb <= 0) continue;

            const reportedSet = new Set();
            let sliceSum = 0;
            let sliceSmSum = 0;
            const liveSlices = Array.isArray(gpu.slices) ? gpu.slices : [];
            for (const sl of liveSlices) {
              if (sl.id) reportedSet.add(String(sl.id));
              if (sl.slice_id) reportedSet.add(String(sl.slice_id));
              if (sl.name) reportedSet.add(String(sl.name));
              sliceSum += Number(sl.reserved_mb ?? sl.mem_limit_mb ?? 0);
              sliceSmSum += Number(sl.compute_pct || 0);
            }
            const baseReserved =
              typeof gpu.reserved_mb === "number" && Number.isFinite(gpu.reserved_mb)
                ? Number(gpu.reserved_mb)
                : sliceSum;

            let pendingMb = 0;
            let pendingSm = 0;
            let pendingCnt = 0;
            const gpuPendingList = scheduledByGpu.get(`${ndRow.node_id}:${gIdx}`) || [];
            for (const pw of gpuPendingList) {
              if (reportedSet.has(String(pw.workload_id)) || reportedSet.has(String(pw.name))) {
                continue;
              }
              pendingMb += Number(pw.mem_limit_mb || 0);
              pendingSm += Number(pw.compute_pct || 0);
              pendingCnt += 1;
            }

            if (liveSlices.length + pendingCnt >= policySnap.max_slices_per_gpu) continue;

            const currentSmPct =
              Math.max(Number(gpu.compute_reserved_pct || 0), sliceSmSum) + pendingSm;
            if (
              policySnap.enforce_sm_cap &&
              policy !== "green-context" &&
              policy !== "vmm-balloon" &&
              currentSmPct + compute_pct > 100
            ) {
              continue;
            }

            const maxAllowed =
              policy === "vmm-balloon"
                ? Math.round(allocMb * 1.35)
                : Math.max(0, allocMb - policySnap.headroom_mb);
            const remainingMb = maxAllowed - (baseReserved + pendingMb);
            if (remainingMb < mem_limit_mb) continue;

            const cand = {
              node_id: String(ndRow.node_id),
              gpu_index: gIdx,
              remainingMb,
            };
            if (!bestCandidate) {
              bestCandidate = cand;
            } else if (policy === "spread") {
              if (
                cand.remainingMb > bestCandidate.remainingMb ||
                (cand.remainingMb === bestCandidate.remainingMb &&
                  (cand.node_id < bestCandidate.node_id ||
                    (cand.node_id === bestCandidate.node_id &&
                      cand.gpu_index < bestCandidate.gpu_index)))
              ) {
                bestCandidate = cand;
              }
            } else if (
              cand.remainingMb < bestCandidate.remainingMb ||
              (cand.remainingMb === bestCandidate.remainingMb &&
                (cand.node_id < bestCandidate.node_id ||
                  (cand.node_id === bestCandidate.node_id &&
                    cand.gpu_index < bestCandidate.gpu_index)))
            ) {
              bestCandidate = cand;
            }
          }
        }

        if (bestCandidate) {
          node_id = bestCandidate.node_id;
          gpu_index = bestCandidate.gpu_index;
        }
      }
    }

    const workload_id = "slc_" + randomHex(6);
    sql.exec(
      `INSERT INTO fleet_workloads (
         fleet_id, workload_id, name, owner, node_id, gpu_index, mem_limit_mb, compute_pct, policy, command, state, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
      auth.fleet.fleet_id,
      workload_id,
      name,
      owner,
      node_id,
      gpu_index,
      mem_limit_mb,
      compute_pct,
      policy,
      command,
      nowSec,
      nowSec
    );
    sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, auth.fleet.fleet_id);

    const gibLabel = (mem_limit_mb / 1024).toFixed(1) + " GiB";
    this.recordFleetEvent(
      auth.fleet.fleet_id,
      "workload.scheduled",
      "info",
      auth.role,
      name,
      `Scheduled ${gibLabel} VRAM · ${compute_pct}% SM (${policy}) on ${node_id ? `${node_id} GPU ${gpu_index}` : "next available GPU"}`,
      nowSec
    );

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        workload: {
          workload_id,
          name,
          owner,
          node_id,
          gpu_index,
          mem_limit_mb,
          compute_pct,
          policy,
          command,
          state: "scheduled",
          created_at: nowSec,
          updated_at: nowSec,
        },
      },
      201,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetDeleteWorkload(request, rawWorkloadId, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    let workloadId = rawWorkloadId;
    try {
      workloadId = decodeURIComponent(rawWorkloadId);
    } catch {
      return jsonResponse({ ok: false, error: "Malformed workload_id path segment" }, 400);
    }
    workloadId = workloadId.trim();
    if (!workloadId || workloadId.length > 128) {
      return jsonResponse({ ok: false, error: "Invalid workload_id" }, 400);
    }

    const reqUrl = new URL(request.url);
    const queryNodeId = cleanString(reqUrl.searchParams.get("node_id"), 128, "");
    const forceClear =
      reqUrl.searchParams.get("force") === "1" || reqUrl.searchParams.get("force") === "true";
    const sql = this.ctx.storage.sql;
    const existing = sql
      .exec(
        "SELECT name, node_id, gpu_index, state FROM fleet_workloads WHERE fleet_id = ? AND workload_id = ?",
        auth.fleet.fleet_id,
        workloadId
      )
      .toArray();

    sql.exec(
      "DELETE FROM fleet_workloads WHERE fleet_id = ? AND workload_id = ?",
      auth.fleet.fleet_id,
      workloadId
    );

    let matchedLiveSlice = null;
    let matchedNodeRow = null;
    const nodeRows = queryNodeId
      ? sql
          .exec(
            "SELECT node_id, updated_at, label, is_synthetic, gpus_json FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
            auth.fleet.fleet_id,
            queryNodeId
          )
          .toArray()
      : sql
          .exec(
            "SELECT node_id, updated_at, label, is_synthetic, gpus_json FROM fleet_nodes WHERE fleet_id = ?",
            auth.fleet.fleet_id
          )
          .toArray();

    for (const nr of nodeRows) {
      let gpus = [];
      try {
        gpus = JSON.parse(nr.gpus_json || "[]");
      } catch {
        gpus = [];
      }
      for (const g of gpus) {
        for (const sl of g.slices || []) {
          const sid = String(sl.slice_id || sl.id || "");
          const sname = String(sl.name || "");
          if (sid === workloadId || sname === workloadId) {
            matchedLiveSlice = {
              slice_id: sid || workloadId,
              name: sname || sid || workloadId,
              node_id: String(nr.node_id),
              gpu_index: Number(g.index || 0),
            };
            matchedNodeRow = nr;
            break;
          }
        }
        if (matchedLiveSlice) break;
      }
      if (matchedLiveSlice) break;
    }

    const hadWorkloadRow = existing.length > 0;
    const targetNodeId =
      (matchedLiveSlice && matchedLiveSlice.node_id) ||
      (hadWorkloadRow && String(existing[0].node_id || "")) ||
      queryNodeId ||
      "";
    if (!matchedNodeRow && targetNodeId) {
      matchedNodeRow =
        sql
          .exec(
            "SELECT node_id, updated_at, label, is_synthetic, gpus_json FROM fleet_nodes WHERE fleet_id = ? AND node_id = ?",
            auth.fleet.fleet_id,
            targetNodeId
          )
          .toArray()[0] || null;
    }

    const targetSliceId = (matchedLiveSlice && matchedLiveSlice.slice_id) || workloadId;
    const isSyntheticTarget = Boolean(
      matchedNodeRow &&
        (Number(matchedNodeRow.is_synthetic || 0) === 1 ||
          String(matchedNodeRow.label || "") === "test-heartbeat")
    );
    const isOfflineTarget = Boolean(
      matchedNodeRow && nowSec - Number(matchedNodeRow.updated_at || 0) > NODE_ONLINE_WINDOW_SEC
    );
    const immediatePrune = forceClear || isSyntheticTarget || isOfflineTarget;

    let prunedLiveSlice = false;
    if (immediatePrune && matchedNodeRow) {
      let gpus = [];
      try {
        gpus = JSON.parse(matchedNodeRow.gpus_json || "[]");
      } catch {
        gpus = [];
      }
      const nextGpus = gpus.map((gpu) => {
        const prevSlices = Array.isArray(gpu.slices) ? gpu.slices : [];
        const keptSlices = prevSlices.filter((sl) => {
          const sid = String(sl.slice_id || sl.id || "");
          const sname = String(sl.name || "");
          const match = sid === workloadId || sname === workloadId || sid === targetSliceId;
          if (match) prunedLiveSlice = true;
          return !match;
        });
        if (keptSlices.length === prevSlices.length) return gpu;
        const nextReserved = keptSlices.reduce(
          (acc, s) => acc + Number(s.reserved_mb ?? s.mem_limit_mb ?? 0),
          0
        );
        const nextUsed = keptSlices.reduce(
          (acc, s) => acc + Number(s.used_mb ?? s.mem_used_mb ?? 0),
          0
        );
        const nextSm = Math.min(
          100,
          keptSlices.reduce((acc, s) => acc + Number(s.compute_pct || 0), 0)
        );
        const aMb = Number(gpu.allocatable_mb ?? gpu.total_mb ?? 0);
        return {
          ...gpu,
          reserved_mb: nextReserved,
          used_mb: nextUsed,
          free_mb: Math.max(0, aMb - nextReserved),
          compute_reserved_pct: nextSm,
          slices: keptSlices,
        };
      });
      if (prunedLiveSlice) {
        sql.exec(
          "UPDATE fleet_nodes SET gpus_json = ? WHERE fleet_id = ? AND node_id = ?",
          JSON.stringify(nextGpus),
          auth.fleet.fleet_id,
          String(matchedNodeRow.node_id)
        );
      }
      sql.exec(
        "DELETE FROM fleet_stop_requests WHERE fleet_id = ? AND (slice_id = ? OR slice_id = ?)",
        auth.fleet.fleet_id,
        targetSliceId,
        workloadId
      );
    }

    const shouldRequestStop =
      !immediatePrune &&
      (Boolean(matchedLiveSlice) ||
        (hadWorkloadRow &&
          (String(existing[0].state || "") === "running" || Boolean(existing[0].node_id))));

    if (shouldRequestStop) {
      sql.exec(
        `INSERT INTO fleet_stop_requests (fleet_id, slice_id, node_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(fleet_id, slice_id) DO UPDATE SET
           node_id = excluded.node_id,
           created_at = excluded.created_at`,
        auth.fleet.fleet_id,
        targetSliceId,
        targetNodeId,
        nowSec
      );
    }

    const wasDeleted = hadWorkloadRow || prunedLiveSlice || shouldRequestStop || forceClear;
    if (wasDeleted) {
      sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, auth.fleet.fleet_id);
      const subj =
        (hadWorkloadRow && existing[0].name) ||
        (matchedLiveSlice && matchedLiveSlice.name) ||
        workloadId;
      const gpuIdx = hadWorkloadRow
        ? existing[0].gpu_index
        : matchedLiveSlice
          ? matchedLiveSlice.gpu_index
          : undefined;
      const locSuffix = targetNodeId
        ? ` on ${targetNodeId}${gpuIdx !== undefined ? ` GPU ${gpuIdx}` : ""}`
        : "";
      this.recordFleetEvent(
        auth.fleet.fleet_id,
        "workload.terminated",
        "info",
        auth.role,
        String(subj),
        `Released slice ${targetSliceId}${locSuffix}`,
        nowSec
      );
    }

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        workload_id: workloadId,
        deleted: wasDeleted,
        stop_requested: shouldRequestStop,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  }

  async handleFleetSeedTestNode(request, nowSec) {
    const auth = await this.authorizeFleetMutation(request);
    if (!auth.ok) return auth.response;

    const sql = this.ctx.storage.sql;
    const countRow = sql
      .exec("SELECT COUNT(*) AS cnt FROM fleet_nodes WHERE fleet_id = ?", auth.fleet.fleet_id)
      .toArray()[0];
    if (Number(countRow?.cnt || 0) >= MAX_NODES_PER_FLEET) {
      return jsonResponse({ ok: false, error: "Node limit reached" }, 429);
    }

    const nodeId = "verify-h100-node-01";
    const hostname = "verify-h100-node-01.internal";
    const sampleGpus = [
      {
        index: 0,
        uuid: "GPU-VERIFY-H100-00",
        name: "NVIDIA H100 80GB HBM3",
        total_mb: 81920,
        allocatable_mb: 81920,
        reserved_mb: 36864,
        used_mb: 33400,
        free_mb: 45056,
        compute_reserved_pct: 60,
        utilization_pct: 54,
        temperature_c: 58,
        power_w: 390,
        numa_node: 0,
        healthy: true,
        slices: [
          {
            id: "slc_verify_qwen",
            slice_id: "slc_verify_qwen",
            name: "vllm-qwen3-14b",
            owner: "serving/inference",
            mem_limit_mb: 24576,
            reserved_mb: 24576,
            memory_mb: 24576,
            mem_used_mb: 22400,
            used_mb: 22400,
            compute_pct: 40,
            policy: "hard_cap",
            state: "running",
          },
          {
            id: "slc_verify_embed",
            slice_id: "slc_verify_embed",
            name: "bge-m3-embedder",
            owner: "serving/retrieval",
            mem_limit_mb: 12288,
            reserved_mb: 12288,
            memory_mb: 12288,
            mem_used_mb: 11000,
            used_mb: 11000,
            compute_pct: 20,
            policy: "binpack",
            state: "running",
          },
        ],
      },
      {
        index: 1,
        uuid: "GPU-VERIFY-H100-01",
        name: "NVIDIA H100 80GB HBM3",
        total_mb: 81920,
        allocatable_mb: 81920,
        reserved_mb: 16384,
        used_mb: 14200,
        free_mb: 65536,
        compute_reserved_pct: 25,
        utilization_pct: 22,
        temperature_c: 47,
        power_w: 215,
        numa_node: 0,
        healthy: true,
        slices: [
          {
            id: "slc_verify_dev",
            slice_id: "slc_verify_dev",
            name: "pytorch-lora-sandbox",
            owner: "research/dev",
            mem_limit_mb: 16384,
            reserved_mb: 16384,
            memory_mb: 16384,
            mem_used_mb: 14200,
            used_mb: 14200,
            compute_pct: 25,
            policy: "hard_cap",
            state: "running",
          },
        ],
      },
    ];

    sql.exec(
      `INSERT INTO fleet_nodes (
         fleet_id, node_id, hostname, surface, version, tier, updated_at, denials, schedulable, label, allow_remote_exec, is_synthetic, gpus_json
       ) VALUES (?, ?, ?, 'cli', '0.4.0', 'oss', ?, 1, 'active', 'test-heartbeat', 1, 1, ?)
       ON CONFLICT(fleet_id, node_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         gpus_json = excluded.gpus_json,
         allow_remote_exec = 1,
         is_synthetic = 1,
         label = 'test-heartbeat'`,
      auth.fleet.fleet_id,
      nodeId,
      hostname,
      nowSec,
      JSON.stringify(sampleGpus)
    );
    sql.exec(
      "DELETE FROM fleet_stop_requests WHERE fleet_id = ? AND node_id = ?",
      auth.fleet.fleet_id,
      nodeId
    );
    sql.exec("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?", nowSec, auth.fleet.fleet_id);

    this.recordFleetEvent(
      auth.fleet.fleet_id,
      "node.verified",
      "info",
      auth.role,
      hostname,
      "Simulated verification node added (2x H100 80GB · 3 slices). Remove anytime or connect a real GPU host.",
      nowSec
    );

    return jsonResponse(
      {
        ok: true,
        fleet_id: String(auth.fleet.fleet_id),
        node_id: nodeId,
        simulated: true,
        execution_mode: "simulated",
      },
      201,
      { "Cache-Control": "no-store" }
    );
  }

  async fetch(request) {
    this.ensureSchema();
    const url = new URL(request.url);
    const { pathname, origin } = url;
    const method = request.method.toUpperCase();
    const nowSec = Math.floor(Date.now() / 1000);

    if (method === "POST" && pathname === "/internal/install-download") {
      const day = utcDayString(nowSec);
      this.ctx.storage.sql.exec(
        `INSERT INTO installer_downloads_daily (day, downloads)
         VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET downloads = installer_downloads_daily.downloads + 1`,
        day
      );
      return jsonResponse({ ok: true });
    }

    if (method === "POST" && pathname === "/api/v1/telemetry/ping") {
      return this.handleTelemetryPing(request, nowSec);
    }

    if (method === "GET" && pathname === "/api/v1/telemetry/public") {
      return jsonResponse(this.queryPublicStats(nowSec), 200, PUBLIC_CORS_HEADERS);
    }

    if (method === "GET" && pathname === "/api/v1/telemetry/admin") {
      return jsonResponse(this.queryAdminStats(nowSec), 200, { "Cache-Control": "no-store" });
    }

    if (method === "POST" && pathname === "/api/v1/fleet/register") {
      return this.handleFleetRegister(request, origin, nowSec);
    }

    if (method === "POST" && pathname === "/api/v1/fleet/view-key") {
      return this.handleFleetViewKey(request, origin);
    }

    if (method === "POST" && pathname === "/api/v1/fleet/enroll-token") {
      return this.handleFleetMintEnrollToken(request, nowSec);
    }

    if (method === "POST" && pathname === "/api/v1/fleet/sync") {
      return this.handleFleetSync(request, origin, nowSec);
    }

    if (method === "GET" && pathname === "/api/v1/fleet/state") {
      return this.handleFleetState(request, nowSec);
    }

    if (method === "PATCH" && pathname === "/api/v1/fleet/settings") {
      return this.handleFleetUpdateSettings(request, nowSec);
    }

    if (method === "PATCH" && pathname.startsWith("/api/v1/fleet/nodes/")) {
      const rawNodeId = pathname.slice("/api/v1/fleet/nodes/".length);
      return this.handleFleetUpdateNode(request, rawNodeId, nowSec);
    }

    if (method === "DELETE" && pathname.startsWith("/api/v1/fleet/nodes/")) {
      const rawNodeId = pathname.slice("/api/v1/fleet/nodes/".length);
      return this.handleFleetDeleteNode(request, rawNodeId, nowSec);
    }

    if (method === "POST" && pathname === "/api/v1/fleet/workloads") {
      return this.handleFleetCreateWorkload(request, nowSec);
    }

    if (method === "DELETE" && pathname.startsWith("/api/v1/fleet/workloads/")) {
      const rawWorkloadId = pathname.slice("/api/v1/fleet/workloads/".length);
      return this.handleFleetDeleteWorkload(request, rawWorkloadId, nowSec);
    }

    if (method === "POST" && pathname === "/api/v1/fleet/test-node") {
      return this.handleFleetSeedTestNode(request, nowSec);
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  }
}

function getHubStub(env) {
  if (!env || !env.HUB) return null;
  const id = env.HUB.idFromName("global");
  return env.HUB.get(id);
}

function buildSanitizedHubRequest(request) {
  const headers = new Headers();
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const contentLength = request.headers.get("content-length");
  if (contentLength) headers.set("content-length", contentLength);
  const auth = request.headers.get("authorization");
  if (auth) headers.set("authorization", auth);
  const reqOrigin = request.headers.get("origin");
  if (reqOrigin) headers.set("origin", reqOrigin.slice(0, 256));

  // Ephemeral non-stored rate-limit bucket derived from client IP without ever forwarding or storing raw IP
  const rawIp =
    request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  if (rawIp) {
    headers.set("x-internal-rate-bucket", sha256HexSync(`rate-bucket:${rawIp}`).slice(0, 16));
  }

  // Forward ONLY non-PII Cloudflare edge metadata (country & ASN org) while stripping all IP headers
  const cf = request.cf;
  if (cf && typeof cf === "object") {
    if (typeof cf.country === "string" && cf.country.trim()) {
      headers.set("x-internal-cf-country", cf.country.trim().slice(0, 8));
    }
    if (typeof cf.asOrganization === "string" && cf.asOrganization.trim()) {
      headers.set("x-internal-cf-asn-org", cf.asOrganization.trim().slice(0, 96));
    }
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD";
  return new Request(request.url, {
    method,
    headers,
    body: hasBody ? request.body : undefined,
    duplex: hasBody ? "half" : undefined,
  });
}

async function fetchPublicStatsFromHub(env, origin) {
  const stub = getHubStub(env);
  if (!stub) return {};
  try {
    const res = await stub.fetch(new Request(`${origin}/api/v1/telemetry/public`, { method: "GET" }));
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

export default {
  async fetch(request, env = {}, ctx = {}) {
    const url = new URL(request.url);
    const { pathname, origin } = url;
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      const corsHeaders = isPublicCorsPath(pathname) ? PUBLIC_CORS_HEADERS : {};
      return new Response(null, {
        status: 204,
        headers: {
          ...BASE_SECURITY_HEADERS,
          ...corsHeaders,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/healthz") {
      return jsonResponse({ ok: true, service: "open-vgpu-edge" }, 200, {
        "Cache-Control": "no-store",
      });
    }

    if (
      (method === "GET" || method === "HEAD") &&
      (pathname === "/marks/nodus.svg" || pathname === "/favicon.svg")
    ) {
      return new Response(method === "HEAD" ? null : NODUS_MARK_SVG, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
          ...BASE_SECURITY_HEADERS,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/fonts/OFL.txt") {
      return new Response(method === "HEAD" ? null : NODUS_FONTS_OFL_TXT, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=31536000, immutable",
          ...BASE_SECURITY_HEADERS,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname.startsWith("/fonts/")) {
      const fontName = pathname.slice("/fonts/".length);
      const fontBytes = fontName && !fontName.includes("/") ? getFontBytes(fontName) : null;
      if (fontBytes) {
        return new Response(method === "HEAD" ? null : fontBytes, {
          status: 200,
          headers: {
            "Content-Type": "font/woff2",
            "Cache-Control": "public, max-age=31536000, immutable",
            ...BASE_SECURITY_HEADERS,
          },
        });
      }
      return jsonResponse({ ok: false, error: "Font not found" }, 404, {
        "Cache-Control": "no-store",
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/") {
      const nonce = generateCspNonce();
      const publicStats = await fetchPublicStatsFromHub(env, origin);
      return htmlResponse(
        method === "HEAD" ? null : renderLandingHTML(publicStats, nonce),
        200,
        {
          "Cache-Control": "public, max-age=60",
        },
        nonce
      );
    }

    if ((method === "GET" || method === "HEAD") && (pathname === "/fleet" || pathname === "/fleet/")) {
      const nonce = generateCspNonce();
      return htmlResponse(
        method === "HEAD" ? null : renderFleetHTML(nonce),
        200,
        {
          "Cache-Control": "no-store",
        },
        nonce
      );
    }

    if (
      (method === "GET" || method === "HEAD") &&
      (pathname === "/telemetry" || pathname === "/telemetry/")
    ) {
      const nonce = generateCspNonce();
      const publicStats = await fetchPublicStatsFromHub(env, origin);
      return htmlResponse(
        method === "HEAD" ? null : renderTelemetryDocsHTML(publicStats, nonce),
        200,
        {
          "Cache-Control": "public, max-age=60",
        },
        nonce
      );
    }

    if ((method === "GET" || method === "HEAD") && (pathname === "/guides" || pathname === "/guides/")) {
      const nonce = generateCspNonce();
      return htmlResponse(
        method === "HEAD" ? null : renderGuidesIndexHTML(nonce),
        200,
        {
          "Cache-Control": "public, max-age=300",
        },
        nonce
      );
    }

    if ((method === "GET" || method === "HEAD") && pathname.startsWith("/guides/")) {
      const nonce = generateCspNonce();
      const rawSlug = pathname.slice("/guides/".length).replace(/\/+$/, "");
      let slug = rawSlug;
      try {
        slug = decodeURIComponent(rawSlug);
      } catch {
        slug = rawSlug;
      }
      const guideHtml = slug && !slug.includes("/") ? renderGuideDetailHTML(slug, nonce) : null;
      if (guideHtml) {
        return htmlResponse(
          method === "HEAD" ? null : guideHtml,
          200,
          {
            "Cache-Control": "public, max-age=300",
          },
          nonce
        );
      }
      const accept = (request.headers.get("accept") || "").toLowerCase();
      if (accept.includes("application/json")) {
        return jsonResponse({ ok: false, error: "Guide not found", slug }, 404, {
          "Cache-Control": "no-store",
        });
      }
      return htmlResponse(
        method === "HEAD" ? null : renderGuideNotFoundHTML(slug, nonce),
        404,
        {
          "Cache-Control": "no-store",
        },
        nonce
      );
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/robots.txt") {
      return new Response(method === "HEAD" ? null : renderRobotsTxt(), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          ...BASE_SECURITY_HEADERS,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/sitemap.xml") {
      return new Response(method === "HEAD" ? null : renderSitemapXml(), {
        status: 200,
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          ...BASE_SECURITY_HEADERS,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/llms.txt") {
      return new Response(method === "HEAD" ? null : renderLlmsTxt(), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          ...BASE_SECURITY_HEADERS,
          ...PUBLIC_CORS_HEADERS,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/llms-full.txt") {
      return new Response(method === "HEAD" ? null : renderLlmsFullTxt(), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          ...BASE_SECURITY_HEADERS,
          ...PUBLIC_CORS_HEADERS,
        },
      });
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/install.sh") {
      if (method === "GET" && !isAutomatedOrCiInstallerRequest(request, url)) {
        const stub = getHubStub(env);
        if (stub) {
          const recordDownload = Promise.resolve()
            .then(() =>
              stub.fetch(new Request(`${origin}/internal/install-download`, { method: "POST" }))
            )
            .catch(() => {
              // Never fail serving install.sh if telemetry DO is degraded
            });
          if (ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(recordDownload);
          } else {
            await recordDownload;
          }
        }
      }
      return new Response(method === "HEAD" ? null : INSTALL_SH, {
        status: 200,
        headers: {
          "Content-Type": "text/x-shellscript; charset=utf-8",
          "Cache-Control": "public, max-age=300",
          ...BASE_SECURITY_HEADERS,
          ...PUBLIC_CORS_HEADERS,
        },
      });
    }

    if (pathname === "/api/v1/telemetry/admin") {
      if (method !== "GET") {
        return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
      }
      const authorized = await constantTimeBearerMatch(
        request.headers.get("authorization"),
        env?.ADMIN_BEARER_TOKEN
      );
      if (!authorized) {
        return jsonResponse({ ok: false, error: "Unauthorized" }, 401, {
          "Cache-Control": "no-store",
          "WWW-Authenticate": 'Bearer realm="open-vgpu-admin"',
        });
      }
    }

    if (pathname.startsWith("/api/v1/")) {
      const stub = getHubStub(env);
      if (!stub) {
        return jsonResponse({ ok: false, error: "Durable Object HUB binding unavailable" }, 503);
      }
      const doReq = buildSanitizedHubRequest(request);
      return stub.fetch(doReq);
    }

    return jsonResponse({ ok: false, error: "Not found" }, 404);
  },
};
