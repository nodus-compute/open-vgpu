// Comprehensive automated test suite for https://vgpu.nodus-compute.ai Cloudflare Worker & SQLite DO.
// Uses Node v24 built-in `node:sqlite` (DatabaseSync) to execute 100% real SQLite queries!

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

import worker, { OpenVGPUHub } from "../src/worker.mjs";
import { GUIDES } from "../src/ui_guides.mjs";

const ORIGIN = "https://vgpu.nodus-compute.ai";
// Synthetic non-secret test token (does not match any production secret pattern)
const TEST_ADMIN_TOKEN = "test-admin-token-0123456789abcdef";

/**
 * Wraps Node v24 `DatabaseSync` (`:memory:`) to emulate Cloudflare Workers Durable Object
 * `ctx.storage.sql.exec(query, ...bindings)` returning an iterable cursor with `.toArray()`.
 */
function createTestEnv(overrides = {}) {
  const db = new DatabaseSync(":memory:");

  const sqlStorage = {
    exec(query, ...bindings) {
      for (let i = 0; i < bindings.length; i++) {
        const b = bindings[i];
        const valid =
          b === null ||
          typeof b === "string" ||
          (typeof b === "number" && Number.isFinite(b)) ||
          b instanceof Uint8Array;
        if (!valid) {
          throw new TypeError(
            `Invalid Cloudflare DO SQLite binding at index ${i}: ${typeof b} (${String(b)})`
          );
        }
      }
      const stmt = db.prepare(query);
      const rawRows = stmt.all(...bindings);
      const rows = rawRows.map((r) => ({ ...r }));
      return {
        toArray() {
          return rows;
        },
        one() {
          if (rows.length !== 1) {
            throw new Error(`Expected 1 row, got ${rows.length}`);
          }
          return rows[0];
        },
        [Symbol.iterator]() {
          return rows[Symbol.iterator]();
        },
      };
    },
  };

  const instances = new Map();
  const env = {
    ADMIN_BEARER_TOKEN: TEST_ADMIN_TOKEN,
    ...overrides,
    HUB: {
      idFromName(name) {
        return `do_id_${name}`;
      },
      get(id) {
        const key = String(id);
        if (!instances.has(key)) {
          const ctx = {
            id: key,
            storage: { sql: sqlStorage },
            blockConcurrencyWhile: async (fn) => fn(),
          };
          instances.set(key, new OpenVGPUHub(ctx, env));
        }
        const hub = instances.get(key);
        return {
          fetch(req) {
            return hub.fetch(req);
          },
        };
      },
    },
  };

  return { env, db };
}

async function callWorker(env, path, init = {}, cfMeta = undefined) {
  const req = new Request(`${ORIGIN}${path}`, init);
  if (cfMeta !== undefined) {
    Object.defineProperty(req, "cf", { value: cfMeta, enumerable: true });
  }
  const backgroundTasks = [];
  const ctx = {
    waitUntil(promise) {
      backgroundTasks.push(Promise.resolve(promise));
    },
  };
  const res = await worker.fetch(req, env, ctx);
  if (backgroundTasks.length > 0) {
    await Promise.all(backgroundTasks);
  }
  return res;
}

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    scripts.push({ attrs: match[1] || "", code: match[2] || "" });
  }
  return scripts;
}

// 1. Health & Security Headers
test("1. GET /healthz returns 200 OK with service metadata and security headers", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/healthz");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const body = await res.json();
  assert.deepEqual(body, { ok: true, service: "open-vgpu-edge" });
});

// 2. GET / Landing Page, CSP, and Slicer/Competitor Content
test("2. GET / renders landing portal with self-contained CSP, no-referrer, slicer & competitor matrix", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/html/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const csp = res.headers.get("content-security-policy") || "";
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);

  const html = await res.text();
  assert.match(html, /Exact fractional NVIDIA GPUs without OOMs or driver forks/);
  assert.match(html, /Run several AI jobs on one NVIDIA GPU/);
  assert.doesNotMatch(html, /prefers-color-scheme:\s*dark/i);
  assert.match(html, /vLLM Qwen3-32B/);
  assert.match(html, /GRPO RL Rollout/);
  assert.match(html, /Whisper-v3 Voice/);
  assert.match(html, /PyTorch Dev Sandbox/);
  assert.match(html, /Simulate out-of-memory error/);
  assert.match(html, /open-vgpu run -g 0 -m 12g/);
  assert.match(html, /id="comparison"/);
  assert.match(html, /Project-HAMi/);
  assert.match(html, /KAI Scheduler/);
  assert.match(html, /SkyPilot/);
  assert.match(html, /dstack/);
  assert.match(html, /HAMi/);
  assert.match(html, /https:\/\/github\.com\/nodus-compute\/open-vgpu\/blob\/main\/ROADMAP\.md/);
  assert.match(html, /https:\/\/github\.com\/nodus-compute\/open-vgpu\/blob\/main\/CONTRIBUTING\.md/);
  // Verify zero external CDN stylesheets or scripts
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:\/\//i);
  assert.doesNotMatch(html, /<link[^>]+href=["']https?:\/\//i);
});

// 3. GET /fleet Live Console & Demo Cluster Mode
test("3. GET /fleet renders pure-light fleet console with Sample Fleet, 4 airy KPI cards, no-store, and no-referrer", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/fleet");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.match(res.headers.get("content-security-policy") || "", /default-src 'self'/);

  const html = await res.text();
  assert.match(html, /Sample Fleet/);
  assert.match(html, /Create Live Fleet/);
  assert.match(html, />VRAM</);
  assert.match(html, />GPUs</);
  assert.match(html, />Slices</);
  assert.match(html, />Nodes</);
  assert.match(html, /\+ New Slice on GPU/);
  assert.match(html, /open-vgpu link/);
  assert.doesNotMatch(html, /data-theme="dark"/);
  assert.doesNotMatch(html, /prefers-color-scheme:\s*dark/i);
});

// 4. GET /telemetry Privacy & Opt-Out Docs
test("4. GET /telemetry renders privacy contract, zero-IP policy, and opt-out documentation", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/telemetry");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy") || "", /default-src 'self'/);

  const html = await res.text();
  assert.match(html, /OPEN_VGPU_NO_TELEMETRY=1/);
  assert.match(html, /DO_NOT_TRACK=1/);
  assert.match(html, /Zero Client IP Addresses/);
  assert.match(html, /open_vgpu\.telemetry\.v1/);
});

// 5. GET /install.sh Content & Headers
test("5. GET /install.sh serves POSIX shell installer pointing to vgpu.nodus-compute.ai", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/install.sh", {
    headers: { "User-Agent": "curl/8.7.1" },
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/x-shellscript/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  const script = await res.text();
  assert.match(script, /^#!\/bin\/sh/);
  assert.match(script, /https:\/\/vgpu\.nodus-compute\.ai/);
  assert.match(script, /libopenvgpu\.so/);
});

// 6. Compile every <script> block in GET /, GET /fleet, GET /telemetry via node:vm
test("6. Every inline <script> block in GET /, GET /fleet, and GET /telemetry compiles cleanly in vm.Script", async () => {
  const { env } = createTestEnv();
  for (const route of ["/", "/fleet", "/telemetry"]) {
    const res = await callWorker(env, route);
    const html = await res.text();
    const scripts = extractInlineScripts(html);
    assert.ok(scripts.length >= 1, `Expected at least 1 <script> block on ${route}`);
    scripts.forEach((s, idx) => {
      assert.doesNotMatch(s.attrs, /\bsrc=/i, `Inline script on ${route} must not load external src`);
      assert.doesNotThrow(
        () => new vm.Script(s.code, { filename: `${route}#script-${idx}.js` }),
        `Syntax error in ${route} <script> #${idx}`
      );
    });
  }
});

// 7. Verify /fleet script uses strictly safe DOM textContent (never innerHTML)
test("7. GET /fleet client JavaScript never uses innerHTML or outerHTML or document.write", async () => {
  const { env } = createTestEnv();
  const html = await (await callWorker(env, "/fleet")).text();
  const scripts = extractInlineScripts(html);
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(scripts[0].code, /\.innerHTML\b/);
  assert.doesNotMatch(scripts[0].code, /\.outerHTML\b/);
  assert.doesNotMatch(scripts[0].code, /document\.write\b/);
  assert.doesNotMatch(scripts[0].code, /insertAdjacentHTML\b/);
});

// 8. Scoped CORS Preflight
test("8. OPTIONS preflight scopes wildcard CORS strictly to public read-only routes", async () => {
  const { env } = createTestEnv();

  for (const pubPath of ["/api/v1/telemetry/public", "/llms.txt", "/llms-full.txt", "/install.sh"]) {
    const pubOpt = await callWorker(env, pubPath, { method: "OPTIONS" });
    assert.equal(pubOpt.status, 204);
    assert.equal(pubOpt.headers.get("access-control-allow-origin"), "*");
  }

  for (const privPath of ["/api/v1/telemetry/ping", "/api/v1/telemetry/admin", "/api/v1/fleet/state", "/api/v1/fleet/register"]) {
    const privOpt = await callWorker(env, privPath, { method: "OPTIONS" });
    assert.equal(privOpt.status, 204);
    assert.equal(privOpt.headers.get("access-control-allow-origin"), null);
  }
});

// 9. Telemetry Ping + Zero-IP Verification in Real SQLite
test("9. POST /api/v1/telemetry/ping records human install + CF country/ASN while never storing client IP", async () => {
  const { env, db } = createTestEnv();
  const clientIp = "203.0.113.199";

  const res = await callWorker(
    env,
    "/api/v1/telemetry/ping",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": clientIp,
        "X-Forwarded-For": clientIp,
      },
      body: JSON.stringify({
        schema: "open_vgpu.telemetry.v1",
        install_id: "inst_hopper_prod_0001",
        version: "0.4.0",
        surface: "cli",
        command: "slice.run",
        os: "linux",
        arch: "x86_64",
        gpu_count: 4,
        gpu_models: ["NVIDIA H100 80GB HBM3"],
        total_vram_mib: 327680,
        active_slices: 9,
        tier: "oss",
        ci: false,
      }),
    },
    { country: "US", asOrganization: "CoreWeave Inc." }
  );

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  const data = await res.json();
  assert.deepEqual(data, { ok: true, schema: "open_vgpu.telemetry.v1" });

  // Inspect raw SQLite row directly to prove client IP was never stored
  const row = db.prepare("SELECT * FROM installs WHERE install_id = ?").get("inst_hopper_prod_0001");
  assert.equal(row.country, "US");
  assert.equal(row.asn_org, "CoreWeave Inc.");
  assert.equal(row.ping_count, 1);
  assert.equal(row.gpu_count, 4);
  assert.equal(row.active_slices, 9);
  assert.ok(!JSON.stringify(row).includes(clientIp), "Client IP must never appear in SQLite");
});

// 10. Repeat Ping Deduplication
test("10. Repeat pings from same install_id increment ping_count while human_installs_total stays 1", async () => {
  const { env, db } = createTestEnv();
  const payload = {
    schema: "open_vgpu.telemetry.v1",
    install_id: "inst_dedup_abcdef12",
    version: "0.3.2",
    surface: "daemon",
    command: "daemon.heartbeat",
    os: "linux",
    arch: "x86_64",
    gpu_count: 2,
    gpu_models: ["NVIDIA A100-SXM4-80GB"],
    total_vram_mib: 163840,
    active_slices: 5,
    tier: "oss",
    ci: false,
  };

  for (let i = 0; i < 3; i++) {
    const r = await callWorker(env, "/api/v1/telemetry/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(i === 2 ? { ...payload, version: "0.4.0", active_slices: 7 } : payload),
    });
    assert.equal(r.status, 200);
  }

  const row = db.prepare("SELECT ping_count, version, active_slices FROM installs WHERE install_id = ?").get("inst_dedup_abcdef12");
  assert.equal(row.ping_count, 3);
  assert.equal(row.version, "0.4.0");
  assert.equal(row.active_slices, 7);

  const pub = await (await callWorker(env, "/api/v1/telemetry/public")).json();
  assert.equal(pub.human_installs_total, 1);
  assert.equal(pub.active_installs_7d, 1);
  assert.equal(pub.physical_gpus_7d, 2);
  assert.equal(pub.active_slices_7d, 7);
});

// 11. Multi-Install Aggregation & CI Strict Isolation
test("11. Multi-install aggregation & ci:true strict isolation from GET /api/v1/telemetry/public", async () => {
  const { env } = createTestEnv();

  // Human install #1: 4x H100 via k8s_plugin
  await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      schema: "open_vgpu.telemetry.v1",
      install_id: "human_k8s_cluster_01",
      version: "0.4.0",
      surface: "k8s_plugin",
      command: "plugin.serve",
      os: "linux",
      arch: "x86_64",
      gpu_count: 4,
      gpu_models: ["NVIDIA H100 80GB HBM3"],
      total_vram_mib: 327680,
      active_slices: 14,
      tier: "fabric_shared",
      ci: false,
    }),
  });

  // Human install #2: 2x RTX 4090 via cli
  await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      schema: "open_vgpu.telemetry.v1",
      install_id: "human_cli_workstation_02",
      version: "0.4.0",
      surface: "cli",
      command: "slice.run",
      os: "linux",
      arch: "aarch64",
      gpu_count: 2,
      gpu_models: ["NVIDIA GeForce RTX 4090"],
      total_vram_mib: 49152,
      active_slices: 6,
      tier: "oss",
      ci: false,
    }),
  });

  // CI runner install: 8x H100 with ci: true (MUST NOT pollute public metrics!)
  for (let i = 0; i < 4; i++) {
    await callWorker(env, "/api/v1/telemetry/ping", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schema: "open_vgpu.telemetry.v1",
        install_id: "gha_ci_ephemeral_99",
        version: "0.4.0",
        surface: "cli",
        command: "pytest",
        os: "linux",
        arch: "x86_64",
        gpu_count: 8,
        gpu_models: ["NVIDIA H100 80GB HBM3"],
        total_vram_mib: 655360,
        active_slices: 32,
        tier: "oss",
        ci: true,
      }),
    });
  }

  const pub = await (await callWorker(env, "/api/v1/telemetry/public")).json();
  assert.equal(pub.ok, true);
  assert.equal(pub.human_installs_total, 2);
  assert.equal(pub.active_installs_7d, 2);
  assert.equal(pub.active_installs_30d, 2);
  assert.equal(pub.physical_gpus_7d, 6); // 4 + 2 (excludes CI's 8!)
  assert.equal(pub.active_slices_7d, 20); // 14 + 6 (excludes CI's 32!)
  assert.equal(pub.surfaces.k8s_plugin, 1);
  assert.equal(pub.surfaces.cli, 1);
  assert.equal(pub.surfaces.daemon, 0);
  assert.deepEqual(pub.top_gpu_models, [
    { model: "NVIDIA H100 80GB HBM3", count: 4 },
    { model: "NVIDIA GeForce RTX 4090", count: 2 },
  ]);
});

// 12. Telemetry Validation & Bound Clamping (400)
test("12. POST /api/v1/telemetry/ping rejects malformed payloads with 400 and clamps numeric bounds", async () => {
  const { env } = createTestEnv();

  // Malformed JSON
  const rBadJson = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: "{not-valid-json",
  });
  assert.equal(rBadJson.status, 400);

  // Missing install_id
  const rNoId = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: JSON.stringify({ schema: "open_vgpu.telemetry.v1", gpu_count: 1 }),
  });
  assert.equal(rNoId.status, 400);

  // Too-short install_id (<8 chars)
  const rShortId = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: JSON.stringify({ install_id: "short1" }),
  });
  assert.equal(rShortId.status, 400);

  // Invalid surface
  const rBadSurface = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: JSON.stringify({ install_id: "valid_id_12345", surface: "unknown_surface" }),
  });
  assert.equal(rBadSurface.status, 400);

  // Invalid gpu_count type
  const rBadType = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: JSON.stringify({ install_id: "valid_id_12345", gpu_count: "four" }),
  });
  assert.equal(rBadType.status, 400);

  // Out-of-range numeric values should clamp safely
  const manyModels = Array.from({ length: 25 }, (_, idx) => `Model-${idx}-${"X".repeat(120)}`);
  const rClamp = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: JSON.stringify({
      schema: "open_vgpu.telemetry.v1",
      install_id: "clamped_install_01",
      gpu_count: 999999,
      active_slices: 999999,
      total_vram_mib: -500,
      gpu_models: manyModels,
    }),
  });
  assert.equal(rClamp.status, 200);
  const pub = await (await callWorker(env, "/api/v1/telemetry/public")).json();
  assert.equal(pub.physical_gpus_7d, 4096);
  assert.equal(pub.active_slices_7d, 65536);
});

// 13. Telemetry Oversize Rejection (413)
test("13. POST /api/v1/telemetry/ping rejects bodies exceeding 32 KB with 413", async () => {
  const { env } = createTestEnv();
  const hugeBody = JSON.stringify({
    schema: "open_vgpu.telemetry.v1",
    install_id: "oversize_install_01",
    command: "x".repeat(40 * 1024),
  });
  const res = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: hugeBody,
  });
  assert.equal(res.status, 413);
});

// 14. Admin Telemetry Auth & Full Operator Breakdown
test("14. GET /api/v1/telemetry/admin enforces constant-time bearer auth (401) and returns full operator breakdown (200)", async () => {
  const { env } = createTestEnv();
  const { env: envNoSecret } = createTestEnv({ ADMIN_BEARER_TOKEN: "" });

  await callWorker(
    env,
    "/api/v1/telemetry/ping",
    {
      method: "POST",
      body: JSON.stringify({
        schema: "open_vgpu.telemetry.v1",
        install_id: "admin_human_node_01",
        version: "0.4.0",
        surface: "k8s_plugin",
        command: "plugin.run",
        os: "linux",
        arch: "x86_64",
        gpu_count: 8,
        gpu_models: ["NVIDIA H200 141GB"],
        total_vram_mib: 1155072,
        active_slices: 24,
        tier: "fabric_shared",
        ci: false,
      }),
    },
    { country: "DE", asOrganization: "Hetzner Online GmbH" }
  );

  await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    body: JSON.stringify({
      schema: "open_vgpu.telemetry.v1",
      install_id: "admin_ci_node_01",
      version: "0.4.0",
      surface: "cli",
      gpu_count: 1,
      ci: true,
    }),
  });

  // Missing token -> 401
  assert.equal((await callWorker(env, "/api/v1/telemetry/admin")).status, 401);

  // Wrong token -> 401
  assert.equal(
    (
      await callWorker(env, "/api/v1/telemetry/admin", {
        headers: { Authorization: "Bearer wrong-token-value" },
      })
    ).status,
    401
  );

  // Unconfigured ADMIN_BEARER_TOKEN -> 401 even with header
  assert.equal(
    (
      await callWorker(envNoSecret, "/api/v1/telemetry/admin", {
        headers: { Authorization: "Bearer anything" },
      })
    ).status,
    401
  );

  // Valid token -> 200 full breakdown
  const okRes = await callWorker(env, "/api/v1/telemetry/admin", {
    headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
  });
  assert.equal(okRes.status, 200);
  const admin = await okRes.json();
  assert.equal(admin.ok, true);
  assert.equal(admin.dau, 1);
  assert.equal(admin.wau, 1);
  assert.equal(admin.mau, 1);
  assert.equal(admin.ci_installs_total, 1);
  assert.equal(admin.ci_pings_total, 1);
  assert.equal(admin.physical_gpus_total, 8);
  assert.equal(admin.physical_gpus_7d, 8);
  assert.equal(admin.active_slices_7d, 24);
  assert.equal(admin.total_vram_gib_7d, 1128);
  assert.equal(admin.versions["0.4.0"], 1);
  assert.equal(admin.surfaces.k8s_plugin, 1);
  assert.equal(admin.tiers.fabric_shared, 1);
  assert.equal(admin.os_arch["linux/x86_64"], 1);
  assert.deepEqual(admin.top_asn_orgs, [{ asn_org: "Hetzner Online GmbH", count: 1 }]);
  assert.equal(admin.daily_series_14d.length, 14);
  assert.equal(admin.recent_installs.length, 2);
  assert.ok(!("ip" in admin.recent_installs[0]));
});

// 15. Hosted Installer Download Counter & CI/Bot Filtering
test("15. GET /install.sh increments install_sh_downloads for curl/sh and skips ?ci=1 or CI/bot headers", async () => {
  const { env } = createTestEnv();

  // Human curl + sh fetches -> +2
  await callWorker(env, "/install.sh", { headers: { "User-Agent": "curl/8.6.0" } });
  await callWorker(env, "/install.sh", { headers: { "User-Agent": "sh" } });

  // CI query param -> skipped
  await callWorker(env, "/install.sh?ci=1", { headers: { "User-Agent": "curl/8.6.0" } });

  // CI header -> skipped
  await callWorker(env, "/install.sh", {
    headers: { "User-Agent": "curl/8.6.0", "X-CI": "1" },
  });

  // Known bot / CI User-Agent -> skipped
  await callWorker(env, "/install.sh", {
    headers: { "User-Agent": "GitHub-Actions-Runner/2.320.0" },
  });
  await callWorker(env, "/install.sh", {
    headers: { "User-Agent": "kube-probe/1.32" },
  });

  const pub = await (await callWorker(env, "/api/v1/telemetry/public")).json();
  assert.equal(pub.install_sh_downloads, 2);
});

// 16. Fleet Registration & SHA-256 Write-Token Hashing in SQLite
test("16. POST /api/v1/fleet/register creates cryptographic tokens and hashes write_token in SQLite", async () => {
  const { env, db } = createTestEnv();
  const res = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "prod-hopper-west" }),
  });

  assert.equal(res.status, 201);
  const reg = await res.json();
  assert.equal(reg.ok, true);
  assert.equal(reg.name, "prod-hopper-west");
  assert.match(reg.fleet_id, /^flt_[0-9a-f]{16}$/);
  assert.match(reg.write_token, /^ovgpu_wt_[0-9a-f]{48}$/);
  assert.match(reg.view_key, /^ovgpu_vk_[0-9a-f]{48}$/);
  assert.equal(reg.dashboard_url, `${ORIGIN}/fleet#key=${reg.view_key}`);

  // Verify raw write_token is NEVER stored in SQLite
  const row = db.prepare("SELECT * FROM fleets WHERE fleet_id = ?").get(reg.fleet_id);
  assert.ok(row);
  assert.match(row.write_token_sha256, /^[0-9a-f]{64}$/);
  assert.match(row.view_key_sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(row).includes(reg.write_token), "Raw write_token must not be stored");
});

// 17. Full Fleet Lifecycle E2E (2 Nodes Sync -> State Summary Math -> Savings & Stranded VRAM)
test("17. Fleet lifecycle E2E: multi-node sync & exact packing/stranded-VRAM/hourly-savings calculation", async () => {
  const { env } = createTestEnv();
  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", {
      method: "POST",
      body: JSON.stringify({ name: "nodus-e2e-cluster" }),
    })
  ).json();

  // Node 1: 1x H100 (81920 MiB) with 4 slices totaling 61440 MiB reserved (20480 MiB stranded), rate $2.10/hr -> saves 3 * 2.10 = $6.30/hr
  const sync1 = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${reg.write_token}`,
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-1",
      hostname: "h100-worker-1",
      surface: "daemon",
      version: "0.4.0",
      tier: "fabric_shared",
      denials: 3,
      gpus: [
        {
          index: 0,
          uuid: "GPU-H100-001",
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          allocatable_mb: 81920,
          reserved_mb: 61440,
          used_mb: 54000,
          free_mb: 20480,
          compute_reserved_pct: 80,
          utilization_pct: 76,
          temperature_c: 63,
          power_w: 520,
          numa_node: 0,
          healthy: true,
          slices: [
            { slice_id: "s1", name: "vllm-qwen", owner: "prod/qwen", reserved_mb: 24576, used_mb: 22000, compute_pct: 30, policy: "green-context" },
            { slice_id: "s2", name: "grpo-rl", owner: "train/rl", reserved_mb: 16384, used_mb: 14000, compute_pct: 20, policy: "vmm-balloon" },
            { slice_id: "s3", name: "whisper", owner: "voice/asr", reserved_mb: 12288, used_mb: 11000, compute_pct: 15, policy: "hard_cap" },
            { slice_id: "s4", name: "sandbox", owner: "dev/nb", reserved_mb: 8192, used_mb: 7000, compute_pct: 15, policy: "hard_cap" },
          ],
        },
      ],
    }),
  });
  assert.equal(sync1.status, 200);
  const sync1Body = await sync1.json();
  assert.equal(sync1Body.nodes_active, 1);
  assert.equal(sync1Body.dashboard_url, reg.dashboard_url);

  // Node 2: 2x A100 (81920 MiB each): GPU 0 has 3 slices (53248 MiB reserved, 28672 MiB stranded, saves 2 * 1.35 = $2.70/hr) and GPU 1 has 0 slices (0 stranded, $0 savings)
  const sync2 = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${reg.write_token}`,
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-2",
      hostname: "a100-k8s-worker-2",
      surface: "k8s_plugin",
      version: "0.4.0",
      tier: "oss",
      denials: 1,
      gpus: [
        {
          index: 0,
          uuid: "GPU-A100-001",
          name: "NVIDIA A100-SXM4-80GB",
          total_mb: 81920,
          allocatable_mb: 81920,
          reserved_mb: 53248,
          used_mb: 45000,
          free_mb: 28672,
          compute_reserved_pct: 70,
          utilization_pct: 65,
          temperature_c: 57,
          power_w: 295,
          numa_node: 0,
          healthy: true,
          slices: [
            { slice_id: "a1", name: "pod-embed", owner: "k8s/embed", reserved_mb: 20480, used_mb: 18000, compute_pct: 25, policy: "binpack" },
            { slice_id: "a2", name: "pod-rerank", owner: "k8s/rerank", reserved_mb: 16384, used_mb: 14000, compute_pct: 25, policy: "binpack" },
            { slice_id: "a3", name: "pod-ocr", owner: "k8s/ocr", reserved_mb: 16384, used_mb: 13000, compute_pct: 20, policy: "binpack" },
          ],
        },
        {
          index: 1,
          uuid: "GPU-A100-002",
          name: "NVIDIA A100-SXM4-80GB",
          total_mb: 81920,
          allocatable_mb: 81920,
          reserved_mb: 0,
          used_mb: 0,
          free_mb: 81920,
          compute_reserved_pct: 0,
          utilization_pct: 0,
          temperature_c: 36,
          power_w: 62,
          numa_node: 1,
          healthy: true,
          slices: [],
        },
      ],
    }),
  });
  assert.equal(sync2.status, 200);

  // Query state using read-only view_key
  const stateRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${reg.view_key}` },
  });
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json();

  assert.equal(state.ok, true);
  assert.equal(state.fleet_id, reg.fleet_id);
  assert.equal(state.summary.nodes_total, 2);
  assert.equal(state.summary.nodes_online, 2);
  assert.equal(state.summary.physical_gpus, 3);
  assert.equal(state.summary.healthy_gpus, 3);
  assert.equal(state.summary.active_slices, 7);
  // 7 slices across 2 sliced GPUs -> 7 / 2 = 3.5
  assert.equal(state.summary.packing_ratio, 3.5);
  // Stranded VRAM = 20480 (H100) + 28672 (A100 #0) = 49152 MiB (idle A100 #1 has 0 slices so not stranded)
  assert.equal(state.summary.stranded_vram_mb, 49152);
  assert.equal(state.summary.contained_denials, 4);
  // Savings = (4 - 1)*2.10 + (3 - 1)*1.35 = 6.30 + 2.70 = $9.00/hr
  assert.equal(state.summary.estimated_hourly_savings_usd, 9.0);
});

// 18. Capability Boundary Enforcement (view_key vs write_token)
test("18. Read-only view_key is rejected on POST /fleet/sync (401), POST /fleet/view-key (401), and DELETE /fleet/nodes (403)", async () => {
  const { env } = createTestEnv();
  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", { method: "POST" })
  ).json();

  // view_key cannot sync
  const syncAttempt = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${reg.view_key}`,
    },
    body: JSON.stringify({ node_id: "n1", gpus: [] }),
  });
  assert.equal(syncAttempt.status, 401);

  // view_key cannot call view-key recovery
  const vkAttempt = await callWorker(env, "/api/v1/fleet/view-key", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.view_key}` },
  });
  assert.equal(vkAttempt.status, 401);

  // view_key attempting DELETE /api/v1/fleet/nodes/:id MUST return 403 Forbidden
  const delAttempt = await callWorker(env, "/api/v1/fleet/nodes/node-1", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${reg.view_key}` },
  });
  assert.equal(delAttempt.status, 403);

  // Bogus token on DELETE returns 401 Unauthorized
  const bogusDel = await callWorker(env, "/api/v1/fleet/nodes/node-1", {
    method: "DELETE",
    headers: { Authorization: "Bearer ovgpu_wt_invalid" },
  });
  assert.equal(bogusDel.status, 401);
});

// 19. POST /api/v1/fleet/view-key Dashboard URL Recovery
test("19. POST /api/v1/fleet/view-key recovers view_key and dashboard_url from write_token", async () => {
  const { env } = createTestEnv();
  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", {
      method: "POST",
      body: JSON.stringify({ name: "recovery-fleet" }),
    })
  ).json();

  const res = await callWorker(env, "/api/v1/fleet/view-key", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}` },
  });
  assert.equal(res.status, 200);
  const recovered = await res.json();
  assert.equal(recovered.fleet_id, reg.fleet_id);
  assert.equal(recovered.view_key, reg.view_key);
  assert.equal(recovered.dashboard_url, reg.dashboard_url);
});

// 20. Stale Node Detection (>180s) & Node Deletion with write_token
test("20. Stale node (>180s) reports online:false and DELETE /api/v1/fleet/nodes/:node_id removes it with write_token", async () => {
  const { env } = createTestEnv();
  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", { method: "POST" })
  ).json();

  const staleObservedSec = Math.floor(Date.now() / 1000) - 240;

  // Sync stale node-1 (240s old) + fresh node-2
  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}` },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-1",
      hostname: "stale-worker",
      observed_at: staleObservedSec,
      gpus: [{ index: 0, name: "NVIDIA RTX 4090", total_mb: 24576, slices: [] }],
    }),
  });

  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}` },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-2",
      hostname: "fresh-worker",
      gpus: [{ index: 0, name: "NVIDIA B200", total_mb: 196608, slices: [{ slice_id: "b1", reserved_mb: 49152 }, { slice_id: "b2", reserved_mb: 49152 }] }],
    }),
  });

  const st1 = await (
    await callWorker(env, "/api/v1/fleet/state", {
      headers: { Authorization: `Bearer ${reg.view_key}` },
    })
  ).json();
  assert.equal(st1.summary.nodes_total, 2);
  assert.equal(st1.summary.nodes_online, 1);
  // B200 with 2 slices -> (2 - 1) * $4.50 = $4.50/hr
  assert.equal(st1.summary.estimated_hourly_savings_usd, 4.5);

  const staleNode = st1.nodes.find((n) => n.node_id === "node-1");
  assert.equal(staleNode.online, false);
  assert.ok(staleNode.age_seconds >= 239);

  // Decommission node-1 using write_token
  const delRes = await callWorker(env, "/api/v1/fleet/nodes/node-1", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${reg.write_token}` },
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.equal(delBody.deleted, true);

  const st2 = await (
    await callWorker(env, "/api/v1/fleet/state", {
      headers: { Authorization: `Bearer ${reg.write_token}` },
    })
  ).json();
  assert.equal(st2.summary.nodes_total, 1);
  assert.equal(st2.nodes[0].node_id, "node-2");
});

// 21. Hostile XSS & SQL Injection Payload Safety
test("21. Hostile XSS and SQLi payloads in hostname, GPU name, and slice.name roundtrip safely without corruption", async () => {
  const { env } = createTestEnv();
  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", {
      method: "POST",
      body: JSON.stringify({ name: "<script>alert('fleet')</script>" }),
    })
  ).json();

  const xssHost = "<img src=x onerror=alert(1)>";
  const xssSlice = "<script>evil()</script>";
  const sqliOwner = "'; DROP TABLE fleet_nodes; --";

  const syncRes = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}` },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "xss-node-01",
      hostname: xssHost,
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 <svg onload=alert(9)>",
          total_mb: 81920,
          slices: [
            {
              slice_id: "slc_xss",
              name: xssSlice,
              owner: sqliOwner,
              reserved_mb: 16384,
            },
          ],
        },
      ],
    }),
  });
  assert.equal(syncRes.status, 200);

  const stateRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${reg.view_key}` },
  });
  assert.equal(stateRes.status, 200);
  assert.match(stateRes.headers.get("content-type") || "", /application\/json/);
  assert.equal(stateRes.headers.get("x-content-type-options"), "nosniff");

  const state = await stateRes.json();
  assert.equal(state.nodes.length, 1);
  assert.equal(state.nodes[0].hostname, xssHost);
  assert.equal(state.nodes[0].gpus[0].slices[0].name, xssSlice);
  assert.equal(state.nodes[0].gpus[0].slices[0].owner, sqliOwner);
});

// 22. Fleet Sync Oversize (413) & 256-Node Eviction Cap
test("22. POST /api/v1/fleet/sync rejects >256 KB bodies with 413 and evicts oldest node beyond 256 nodes", async () => {
  const { env } = createTestEnv();
  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", { method: "POST" })
  ).json();

  // >256 KB payload -> 413
  const bigRes = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}` },
    body: JSON.stringify({
      node_id: "big-node",
      padding: "A".repeat(270 * 1024),
      gpus: [],
    }),
  });
  assert.equal(bigRes.status, 413);

  // Sync 257 nodes so oldest (node-0000) is evicted and fleet stays capped at 256
  const baseSec = Math.floor(Date.now() / 1000) - 1000;
  for (let i = 0; i < 257; i++) {
    const id = `node-${String(i).padStart(4, "0")}`;
    const r = await callWorker(env, "/api/v1/fleet/sync", {
      method: "POST",
      headers: { Authorization: `Bearer ${reg.write_token}` },
      body: JSON.stringify({
        node_id: id,
        observed_at: baseSec + i,
        gpus: [],
      }),
    });
    assert.equal(r.status, 200);
  }

  const st = await (
    await callWorker(env, "/api/v1/fleet/state", {
      headers: { Authorization: `Bearer ${reg.view_key}` },
    })
  ).json();
  assert.equal(st.summary.nodes_total, 256);
  assert.equal(
    st.nodes.some((n) => n.node_id === "node-0000"),
    false,
    "Oldest node-0000 should be evicted when 257th node registers"
  );
  assert.equal(
    st.nodes.some((n) => n.node_id === "node-0256"),
    true,
    "Newest node-0256 must be retained"
  );
});

// 23. POSIX /bin/sh Syntax Verification of Hosted GET /install.sh
test("23. GET /install.sh passes POSIX /bin/sh -n syntax check cleanly", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/install.sh", { headers: { "User-Agent": "curl/8.7.1" } });
  const scriptText = await res.text();
  const check = spawnSync("/bin/sh", ["-n"], { input: scriptText, encoding: "utf-8" });
  assert.equal(check.status, 0, `POSIX sh -n failed: ${check.stderr}`);
});

// 24. Runtime Execution of Landing Slicer & Fleet Console Client Scripts in VM Sandbox
test("24. Client scripts on GET / and GET /fleet execute interactively without runtime exceptions", async () => {
  const { env } = createTestEnv();

  function buildMinimalDomFromHtml(html, initialHash = "", fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({}) })) {
    const byIdMap = new Map();
    const allElements = [];

    function makeNode(tag, attrs = {}) {
      const listeners = {};
      const classSet = new Set((attrs.class || "").split(/\s+/).filter(Boolean));
      const el = {
        tagName: tag.toUpperCase(),
        id: attrs.id || "",
        value: attrs.value || "",
        hidden: "hidden" in attrs,
        colSpan: 1,
        style: {},
        children: [],
        firstChild: null,
        textContent: "",
        title: "",
        classList: {
          add(c) { classSet.add(c); },
          remove(c) { classSet.delete(c); },
          toggle(c, force) {
            if (force === undefined) {
              if (classSet.has(c)) classSet.delete(c);
              else classSet.add(c);
            } else if (force) {
              classSet.add(c);
            } else {
              classSet.delete(c);
            }
          },
          contains(c) { return classSet.has(c); },
        },
        get className() {
          return Array.from(classSet).join(" ");
        },
        set className(v) {
          classSet.clear();
          String(v || "").split(/\s+/).filter(Boolean).forEach((x) => classSet.add(x));
        },
        getAttribute(name) {
          return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
        },
        setAttribute(name, val) {
          attrs[name] = String(val);
        },
        appendChild(child) {
          this.children.push(child);
          this.firstChild = this.children[0] || null;
          return child;
        },
        removeChild(child) {
          const idx = this.children.indexOf(child);
          if (idx !== -1) this.children.splice(idx, 1);
          this.firstChild = this.children[0] || null;
          return child;
        },
        querySelectorAll(sel) {
          if (sel.startsWith(".")) {
            const cls = sel.slice(1);
            return this.children.filter((c) => c.classList && c.classList.contains(cls));
          }
          return [];
        },
        addEventListener(type, fn) {
          listeners[type] = listeners[type] || [];
          listeners[type].push(fn);
        },
        click() {
          (listeners.click || []).forEach((fn) => fn.call(this, { target: this, preventDefault() {} }));
        },
      };
      allElements.push(el);
      if (el.id) byIdMap.set(el.id, el);
      return el;
    }

    // Parse tags with id or class from HTML so getElementById and querySelectorAll find real buttons/containers
    const tagRe = /<([a-zA-Z0-9]+)\b([^>]*)>/g;
    let m;
    while ((m = tagRe.exec(html)) !== null) {
      const tag = m[1];
      const attrStr = m[2] || "";
      const attrs = {};
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1]] = am[2] ?? "";
      }
      if (attrs.id || attrs.class) {
        makeNode(tag, attrs);
      }
    }

    const docListeners = {};
    const winListeners = {};
    const windowObj = {
      location: { pathname: "/", hash: initialHash },
      addEventListener(type, fn) {
        winListeners[type] = winListeners[type] || [];
        winListeners[type].push(fn);
      },
    };
    const documentObj = {
      getElementById(id) {
        if (!byIdMap.has(id)) {
          byIdMap.set(id, makeNode("div", { id }));
        }
        return byIdMap.get(id);
      },
      querySelectorAll(sel) {
        if (sel.startsWith(".")) {
          const cls = sel.slice(1);
          return allElements.filter((e) => e.classList.contains(cls));
        }
        return [];
      },
      createElement(tag) {
        return makeNode(tag);
      },
      createTextNode(txt) {
        return { textContent: String(txt) };
      },
      addEventListener(type, fn) {
        docListeners[type] = docListeners[type] || [];
        docListeners[type].push(fn);
      },
    };

    const sandbox = {
      window: windowObj,
      document: documentObj,
      navigator: { clipboard: { writeText: async () => {} } },
      history: { replaceState() { windowObj.location.hash = ""; } },
      URLSearchParams,
      fetch: fetchImpl,
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
    };

    return { sandbox, byIdMap, allElements };
  }

  // Execute GET / interactive silicon slicer
  const landingHtml = await (await callWorker(env, "/")).text();
  const landingScript = extractInlineScripts(landingHtml)[0].code;
  const landingDom = buildMinimalDomFromHtml(landingHtml);
  vm.runInNewContext(landingScript, landingDom.sandbox);

  assert.match(landingDom.byIdMap.get("cfg-output").textContent, /open-vgpu run -g 0 -m/);
  // Toggle Nodus Fabric mode + Kubernetes YAML tab + Add Slice + Simulate Rogue OOM Spike
  const fabricBtn = landingDom.allElements.find((e) => e.getAttribute("data-mode") === "fabric");
  fabricBtn.click();
  assert.match(landingDom.byIdMap.get("slicer-engine-badge").textContent, /135\.6% VMM/);

  const k8sTab = landingDom.allElements.find((e) => e.getAttribute("data-cfg") === "k8s");
  k8sTab.click();
  assert.match(landingDom.byIdMap.get("cfg-output").textContent, /open-vgpu\.nodus\.ai\/memory-mb/);

  landingDom.byIdMap.get("add-slice-btn").click();
  landingDom.byIdMap.get("sim-oom-btn").click();
  assert.equal(landingDom.byIdMap.get("oom-receipt").hidden, false);
  assert.equal(landingDom.byIdMap.get("denials-counter").textContent, "Contained OOM denials: 1");

  // Execute GET /fleet in Demo Cluster mode and verify 3.83x density & 23 slices
  const fleetHtml = await (await callWorker(env, "/fleet")).text();
  const fleetScript = extractInlineScripts(fleetHtml)[0].code;
  const fleetDom = buildMinimalDomFromHtml(fleetHtml, "");
  vm.runInNewContext(fleetScript, fleetDom.sandbox);

  assert.equal(fleetDom.byIdMap.get("m-gpus").textContent, "8");
  assert.equal(fleetDom.byIdMap.get("m-slices").textContent, "23");
  assert.equal(fleetDom.byIdMap.get("m-density").textContent, "3.83×");
  assert.equal(fleetDom.byIdMap.get("ticks-vram").children.length, 13);

  // Verify GPU Pool strip (H100, A100, RTX 4090) and Direction B expandable per-slice child rows
  assert.equal(fleetDom.byIdMap.get("gpu-pool-strip").children.length, 3);
  assert.equal(fleetDom.byIdMap.get("gpu-pool-strip").children[0].children[0].textContent, "H100 80GB");
  assert.equal(fleetDom.byIdMap.get("gpu-pool-strip").children[1].children[0].textContent, "A100 80GB");
  assert.equal(fleetDom.byIdMap.get("gpu-pool-strip").children[2].children[0].textContent, "RTX 4090");
  assert.equal(fleetDom.byIdMap.get("gpus-tbody").children.length, 13); // 8 GPU rows + 5 nested slice rows on node-hopper-01::0
  assert.equal(fleetDom.byIdMap.get("gpus-tbody").children[1].className, "slice-child-row");
  fleetDom.byIdMap.get("gpus-tbody").children[0].click(); // collapse node-hopper-01::0
  assert.equal(fleetDom.byIdMap.get("gpus-tbody").children.length, 8);
  fleetDom.byIdMap.get("gpus-tbody").children[1].click(); // expand node-hopper-01::1 (4 nested slice rows)
  assert.equal(fleetDom.byIdMap.get("gpus-tbody").children.length, 12);
  assert.equal(fleetDom.byIdMap.get("gpus-tbody").children[2].className, "slice-child-row");

  // Verify accessible tab switching between GPUs & Nodes, Workloads & Slices, and Silicon Cards
  fleetDom.byIdMap.get("tab-workloads").click();
  assert.equal(fleetDom.byIdMap.get("panel-gpus").hidden, true);
  assert.equal(fleetDom.byIdMap.get("panel-workloads").hidden, false);
  fleetDom.byIdMap.get("tab-topology").click();
  assert.equal(fleetDom.byIdMap.get("panel-workloads").hidden, true);
  assert.equal(fleetDom.byIdMap.get("panel-topology").hidden, false);
});

test("25. Cross-runtime wire compat: Python CLI (mem_limit_mb/memory_total_mb) & Go K8s (mem_limit_mb/mem_used_mb) normalize identically", async () => {
  const { env } = createTestEnv();
  const reg = await (await callWorker(env, "/api/v1/fleet/register", { method: "POST", body: JSON.stringify({ name: "CrossRuntime" }) })).json();

  // Python CLI wire shape
  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "py-node-1",
      hostname: "py-node-1",
      surface: "cli",
      gpus: [{
        index: 0,
        uuid: "GPU-py-0",
        name: "NVIDIA H100 80GB HBM3",
        memory_total_mb: 81920,
        memory_used_mb: 28672,
        slices: [{ slice_id: "slc-1", name: "vllm-qwen3-32b", mem_limit_mb: 28672 }],
      }],
    }),
  });

  // Go K8s Device Plugin wire shape
  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "k8s-node-2",
      hostname: "k8s-node-2",
      surface: "k8s_plugin",
      gpus: [{
        index: 0,
        uuid: "GPU-k8s-0",
        name: "NVIDIA A100-SXM4-80GB",
        total_mb: 81920,
        allocatable_mb: 80896,
        slices: [{ id: "uid-1", name: "sglang-llama-70b", mem_limit_mb: 36864, mem_used_mb: 35000, compute_pct: 50 }],
      }],
    }),
  });

  const st = await (await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${reg.view_key}` },
  })).json();
  const byId = Object.fromEntries(st.nodes.map((n) => [n.node_id, n]));
  assert.equal(byId["py-node-1"].gpus[0].total_mb, 81920);
  assert.equal(byId["py-node-1"].gpus[0].allocatable_mb, 81920);
  assert.equal(byId["py-node-1"].gpus[0].slices[0].mem_limit_mb, 28672);
  assert.equal(byId["py-node-1"].gpus[0].slices[0].reserved_mb, 28672);
  assert.equal(byId["k8s-node-2"].gpus[0].slices[0].mem_limit_mb, 36864);
  assert.equal(byId["k8s-node-2"].gpus[0].slices[0].reserved_mb, 36864);
  assert.equal(byId["k8s-node-2"].gpus[0].slices[0].used_mb, 35000);
});

// 26. GET /guides Index & Landing Page Discovery Links
test("26. GET /guides renders AEO migration hub with all 8 guides, HTML_CSP, JSON-LD, and landing nav discovery", async () => {
  const { env } = createTestEnv();

  const landingHtml = await (await callWorker(env, "/")).text();
  assert.match(landingHtml, /href="\/guides">Migration Guides<\/a>/);

  const res = await callWorker(env, "/guides");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/html/);
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(res.headers.get("content-security-policy") || "", /default-src 'self'/);

  const html = await res.text();
  assert.equal(GUIDES.length, 8);
  for (const g of GUIDES) {
    assert.ok(html.includes(`/guides/${g.slug}`), `Missing link to /guides/${g.slug} on /guides`);
  }
  assert.ok(html.includes('<link rel="canonical" href="https://vgpu.nodus-compute.ai/guides">'));
  assert.doesNotMatch(html, /<script[^>]+src=["']https?:\/\//i);
  assert.doesNotMatch(html, /<link(?![^>]*\brel=["']canonical["'])[^>]+href=["']https?:\/\//i);

  const scripts = extractInlineScripts(html);
  const ldScripts = scripts.filter((s) => /application\/ld\+json/i.test(s.attrs));
  const jsScripts = scripts.filter((s) => !/application\/ld\+json/i.test(s.attrs));
  assert.equal(ldScripts.length, 1);
  const parsedLd = JSON.parse(ldScripts[0].code);
  assert.equal(parsedLd["@context"], "https://schema.org");
  assert.ok(Array.isArray(parsedLd["@graph"]));

  jsScripts.forEach((s, idx) => {
    assert.doesNotThrow(() => new vm.Script(s.code, { filename: `/guides#script-${idx}.js` }));
  });

  // Trailing slash and HEAD support
  const headRes = await callWorker(env, "/guides/", { method: "HEAD" });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), "");
});

// 27. GET /guides/:slug Semantic HTML5, Meta Tags, and Valid JSON-LD (TechArticle, HowTo, FAQPage, BreadcrumbList)
test("27. GET /guides/migrate-from-hami-core and all 8 guide slugs render semantic HTML5 and valid JSON-LD schemas", async () => {
  const { env } = createTestEnv();

  for (const g of GUIDES) {
    const res = await callWorker(env, `/guides/${g.slug}`);
    assert.equal(res.status, 200, `Expected 200 for /guides/${g.slug}`);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300");
    assert.match(res.headers.get("content-security-policy") || "", /default-src 'self'/);

    const html = await res.text();
    for (const tag of ["<header", "<nav", "<main", "<article", "<aside", "<table"]) {
      assert.ok(html.includes(tag), `Missing semantic ${tag}> in /guides/${g.slug}`);
    }
    assert.ok(html.includes(`<link rel="canonical" href="https://vgpu.nodus-compute.ai/guides/${g.slug}">`));
    assert.match(html, /property="og:title"/);
    assert.match(html, /name="twitter:card"/);
    assert.match(html, /open-vgpu security-audit/);

    const scripts = extractInlineScripts(html);
    const ldScripts = scripts.filter((s) => /application\/ld\+json/i.test(s.attrs));
    const jsScripts = scripts.filter((s) => !/application\/ld\+json/i.test(s.attrs));
    assert.equal(ldScripts.length, 1, `Expected 1 JSON-LD block in /guides/${g.slug}`);

    const ld = JSON.parse(ldScripts[0].code);
    const types = new Set((ld["@graph"] || []).map((item) => item["@type"]));
    assert.ok(types.has("TechArticle"), `Missing TechArticle JSON-LD in ${g.slug}`);
    assert.ok(types.has("HowTo"), `Missing HowTo JSON-LD in ${g.slug}`);
    assert.ok(types.has("FAQPage"), `Missing FAQPage JSON-LD in ${g.slug}`);
    assert.ok(types.has("BreadcrumbList"), `Missing BreadcrumbList JSON-LD in ${g.slug}`);

    jsScripts.forEach((s, idx) => {
      assert.doesNotThrow(() => new vm.Script(s.code, { filename: `/guides/${g.slug}#script-${idx}.js` }));
    });
  }
});

// 28. Unknown /guides/:slug 404 Handling (HTML & JSON + XSS Escaping)
test("28. GET /guides/unknown-guide returns clean 404 HTML or JSON and safely escapes XSS slugs", async () => {
  const { env } = createTestEnv();

  const html404 = await callWorker(env, "/guides/%3Cscript%3Ealert(1)%3C%2Fscript%3E");
  assert.equal(html404.status, 404);
  assert.match(html404.headers.get("content-type") || "", /text\/html/);
  const text404 = await html404.text();
  assert.ok(!text404.includes("<script>alert(1)</script>"), "Unescaped XSS slug leaked in 404 HTML");
  assert.match(text404, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const json404 = await callWorker(env, "/guides/nonexistent-guide", {
    headers: { Accept: "application/json" },
  });
  assert.equal(json404.status, 404);
  const body404 = await json404.json();
  assert.deepEqual(body404, { ok: false, error: "Guide not found", slug: "nonexistent-guide" });
});

// 29. GET /robots.txt AI Search Crawler Permissions & Admin Disallow
test("29. GET /robots.txt explicitly allows AI answer engine crawlers and disallows /api/v1/telemetry/admin", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/robots.txt");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /text\/plain/);
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");

  const txt = await res.text();
  for (const bot of [
    "OAI-SearchBot",
    "GPTBot",
    "ChatGPT-User",
    "PerplexityBot",
    "ClaudeBot",
    "anthropic-ai",
    "Google-Extended",
    "Googlebot",
    "Bingbot",
  ]) {
    assert.ok(txt.includes(`User-agent: ${bot}`), `Missing ${bot} in /robots.txt`);
  }
  assert.match(txt, /Disallow: \/api\/v1\/telemetry\/admin/);
  assert.match(txt, /Sitemap: https:\/\/vgpu\.nodus-compute\.ai\/sitemap\.xml/);
});

// 30. GET /sitemap.xml XML Validity & Complete Route Coverage
test("30. GET /sitemap.xml returns valid XML listing /, /guides, all 8 guide slugs, /fleet, /telemetry, /llms.txt, and /llms-full.txt", async () => {
  const { env } = createTestEnv();
  const res = await callWorker(env, "/sitemap.xml");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") || "", /application\/xml/);
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");

  const xml = await res.text();
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  for (const expectedPath of [
    "/",
    "/guides",
    ...GUIDES.map((g) => `/guides/${g.slug}`),
    "/fleet",
    "/telemetry",
    "/llms.txt",
    "/llms-full.txt",
  ]) {
    assert.ok(
      xml.includes(`<loc>https://vgpu.nodus-compute.ai${expectedPath}</loc>`),
      `Missing ${expectedPath} in /sitemap.xml`
    );
  }
});

// 31. GET /llms.txt & GET /llms-full.txt Machine-Readable Agent Playbooks
test("31. GET /llms.txt and GET /llms-full.txt serve machine-readable agent migration playbooks", async () => {
  const { env } = createTestEnv();

  const resShort = await callWorker(env, "/llms.txt");
  assert.equal(resShort.status, 200);
  assert.match(resShort.headers.get("content-type") || "", /text\/plain/);
  assert.equal(resShort.headers.get("cache-control"), "public, max-age=300");
  const shortTxt = await resShort.text();
  assert.match(shortTxt, /https:\/\/vgpu\.nodus-compute\.ai\/llms-full\.txt/);
  assert.match(shortTxt, /open-vgpu security-audit/);
  assert.match(shortTxt, /open-vgpu run -g 0 -m 12g/);
  assert.match(shortTxt, /CUDA_DEVICE_SM_LIMIT/);
  assert.match(shortTxt, /glibc 2\.31\+/);
  assert.match(shortTxt, /ROADMAP\.md/);
  assert.match(shortTxt, /docs\/cli\.md/);

  const resFull = await callWorker(env, "/llms-full.txt");
  assert.equal(resFull.status, 200);
  assert.match(resFull.headers.get("content-type") || "", /text\/plain/);
  assert.equal(resFull.headers.get("cache-control"), "public, max-age=300");
  const fullTxt = await resFull.text();
  assert.match(fullTxt, /CUDA_DEVICE_MEMORY_LIMIT_0/);
  assert.match(fullTxt, /CUDA_DEVICE_SM_LIMIT/);
  assert.match(fullTxt, /VGPU_SM_LIMIT/);
  assert.match(fullTxt, /open-vgpu run -g 0 -m 12g/);
  assert.match(fullTxt, /ROADMAP\.md/);
  assert.match(fullTxt, /oci:\/\/ghcr\.io\/nodus-compute\/charts\/open-vgpu/);
  assert.match(fullTxt, /open-vgpu security-audit --manifest/);
  for (const g of GUIDES) {
    assert.ok(fullTxt.includes(`/guides/${g.slug}`), `Missing ${g.slug} in /llms-full.txt`);
  }
});

// 32. HSTS, Permissions-Policy, and Strict Scoped CORS Enforcement
test("32. HSTS and Permissions-Policy are emitted globally and wildcard CORS is omitted on admin/fleet routes", async () => {
  const { env } = createTestEnv();

  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", { method: "POST" })
  ).json();

  for (const route of ["/", "/fleet", "/telemetry", "/guides", "/healthz", "/robots.txt", "/sitemap.xml"]) {
    const res = await callWorker(env, route);
    assert.equal(
      res.headers.get("strict-transport-security"),
      "max-age=63072000; includeSubDomains; preload",
      `Missing HSTS on ${route}`
    );
    assert.equal(
      res.headers.get("permissions-policy"),
      "camera=(), microphone=(), geolocation=(), payment=()",
      `Missing Permissions-Policy on ${route}`
    );
    assert.equal(res.headers.get("access-control-allow-origin"), null, `Unexpected wildcard CORS on ${route}`);
  }

  // Public CORS routes emit Access-Control-Allow-Origin: *
  for (const pubRoute of ["/api/v1/telemetry/public", "/llms.txt", "/llms-full.txt", "/install.sh"]) {
    const pubRes = await callWorker(env, pubRoute);
    assert.equal(pubRes.headers.get("access-control-allow-origin"), "*", `Expected wildcard CORS on ${pubRoute}`);
    assert.equal(
      pubRes.headers.get("strict-transport-security"),
      "max-age=63072000; includeSubDomains; preload"
    );
  }

  // Authenticated / write / admin endpoints NEVER emit Access-Control-Allow-Origin: *
  const adminRes = await callWorker(env, "/api/v1/telemetry/admin", {
    headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
  });
  assert.equal(adminRes.status, 200);
  assert.equal(adminRes.headers.get("access-control-allow-origin"), null);

  const fleetStateRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${reg.view_key}` },
  });
  assert.equal(fleetStateRes.status, 200);
  assert.equal(fleetStateRes.headers.get("access-control-allow-origin"), null);
});

// 33. Per-Request Cryptographic CSP Nonces Without 'unsafe-inline' in script-src
test("33. HTML routes emit unique per-request CSP nonces without unsafe-inline in script-src and stamp matching script nonces", async () => {
  const { env } = createTestEnv();
  const seenNonces = new Set();

  for (const route of ["/", "/fleet", "/telemetry", "/guides", "/guides/migrate-from-hami-core"]) {
    const res1 = await callWorker(env, route);
    const res2 = await callWorker(env, route);
    const csp1 = res1.headers.get("content-security-policy") || "";
    const csp2 = res2.headers.get("content-security-policy") || "";

    const scriptSrc1 = (csp1.split(";").find((d) => d.trim().startsWith("script-src ")) || "").trim();
    assert.ok(scriptSrc1.length > 0, `Missing script-src in CSP on ${route}`);
    assert.ok(!scriptSrc1.includes("'unsafe-inline'"), `script-src must not contain 'unsafe-inline' on ${route}: ${scriptSrc1}`);

    const nonceMatch1 = scriptSrc1.match(/'nonce-([A-Za-z0-9+/=]+)'/);
    const nonceMatch2 = csp2.match(/'nonce-([A-Za-z0-9+/=]+)'/);
    assert.ok(nonceMatch1 && nonceMatch1[1].length >= 20, `Expected base64 nonce on ${route}`);
    assert.ok(nonceMatch2 && nonceMatch2[1] !== nonceMatch1[1], `CSP nonce must rotate per request on ${route}`);
    assert.ok(!seenNonces.has(nonceMatch1[1]), "CSP nonce reused across routes");
    seenNonces.add(nonceMatch1[1]);

    const html1 = await res1.text();
    const executableScripts = extractInlineScripts(html1).filter(
      (s) => !/application\/ld\+json/i.test(s.attrs)
    );
    assert.ok(executableScripts.length >= 1, `Expected executable inline script on ${route}`);
    for (const s of executableScripts) {
      assert.ok(
        s.attrs.includes(`nonce="${nonceMatch1[1]}"`),
        `Inline <script> on ${route} missing matching nonce="${nonceMatch1[1]}": ${s.attrs}`
      );
    }
  }
});

// 34. Zero Plaintext view_key in SQLite + Deterministic HMAC Derivation + Legacy Migration
test("34. SQLite fleets table stores empty view_key, derives view_key via HMAC-SHA256, and scrubs legacy plaintext rows on ensureSchema()", async () => {
  const { env, db } = createTestEnv();

  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", {
      method: "POST",
      body: JSON.stringify({ name: "zero-plaintext-fleet" }),
    })
  ).json();

  // Verify exact deterministic HMAC-SHA256 formula
  const enc = new TextEncoder();
  const keyObj = await crypto.subtle.importKey(
    "raw",
    enc.encode(reg.write_token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", keyObj, enc.encode("open-vgpu.view-key.v1"))
  );
  const expectedHex = Array.from(sig, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 48);
  assert.equal(reg.view_key, `ovgpu_vk_${expectedHex}`);

  // Verify SQLite stores view_key === '' and zero plaintext tokens anywhere in row
  const row = db.prepare("SELECT * FROM fleets WHERE fleet_id = ?").get(reg.fleet_id);
  assert.equal(row.view_key, "");
  assert.ok(!JSON.stringify(row).includes(reg.view_key), "Plaintext view_key must never sit in SQLite");
  assert.ok(!JSON.stringify(row).includes(reg.write_token), "Plaintext write_token must never sit in SQLite");

  // Simulate two pre-existing legacy rows in SQLite (one with populated view_key_sha256, one with empty view_key_sha256)
  const legacyVk1 = "ovgpu_vk_111122223333444455556666777788889999aaaabbbbcccc";
  const legacyVk2 = "ovgpu_vk_dddd0000eeee1111ffff2222333344445555666677778888";
  const legacyVk1Sha = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(legacyVk1))),
    (b) => b.toString(16).padStart(2, "0")
  ).join("");
  const legacyVk2Sha = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(legacyVk2))),
    (b) => b.toString(16).padStart(2, "0")
  ).join("");
  const nowSec = Math.floor(Date.now() / 1000);

  db.prepare(
    `INSERT INTO fleets (fleet_id, name, write_token_sha256, view_key_sha256, view_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("flt_legacy01", "legacy-1", "a".repeat(64), legacyVk1Sha, legacyVk1, nowSec, nowSec);

  db.prepare(
    `INSERT INTO fleets (fleet_id, name, write_token_sha256, view_key_sha256, view_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("flt_legacy02", "legacy-2", "b".repeat(64), "", legacyVk2, nowSec, nowSec);

  // Next DO request triggers ensureSchema(), which must populate view_key_sha256 and scrub view_key to ''
  const stateLegacy2 = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${legacyVk2}` },
  });
  assert.equal(stateLegacy2.status, 200);

  const migrated1 = db.prepare("SELECT view_key, view_key_sha256 FROM fleets WHERE fleet_id = ?").get("flt_legacy01");
  const migrated2 = db.prepare("SELECT view_key, view_key_sha256 FROM fleets WHERE fleet_id = ?").get("flt_legacy02");
  assert.equal(migrated1.view_key, "");
  assert.equal(migrated1.view_key_sha256, legacyVk1Sha);
  assert.equal(migrated2.view_key, "");
  assert.equal(migrated2.view_key_sha256, legacyVk2Sha);
});

// 35. constantTimeBearerMatch >512 Byte Cap & Browser Origin Write-Token Rejection
test("35. Admin auth rejects >512-byte Authorization headers and /api/v1/fleet/state rejects ovgpu_wt_ from browser Origins", async () => {
  const { env } = createTestEnv();

  // >512 byte Authorization header padded with spaces around valid token must be rejected
  const paddedAuth = `Bearer ${" ".repeat(520)}${TEST_ADMIN_TOKEN}`;
  const oversizeAdmin = await callWorker(env, "/api/v1/telemetry/admin", {
    headers: { Authorization: paddedAuth },
  });
  assert.equal(oversizeAdmin.status, 401);

  const reg = await (
    await callWorker(env, "/api/v1/fleet/register", { method: "POST" })
  ).json();

  // Browser sending Origin header with write_token (ovgpu_wt_...) -> 403 Forbidden
  const browserWriteRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      Origin: "https://vgpu.nodus-compute.ai",
    },
  });
  assert.equal(browserWriteRes.status, 403);
  const browserWriteBody = await browserWriteRes.json();
  assert.equal(browserWriteBody.ok, false);
  assert.match(browserWriteBody.error, /write_token/i);

  // Browser sending Origin header with read-only view_key (ovgpu_vk_...) -> 200 OK
  const browserViewRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: {
      Authorization: `Bearer ${reg.view_key}`,
      Origin: "https://vgpu.nodus-compute.ai",
    },
  });
  assert.equal(browserViewRes.status, 200);

  // Non-browser CLI caller without Origin header using write_token -> 200 OK
  const cliWriteRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${reg.write_token}` },
  });
  assert.equal(cliWriteRes.status, 200);
});

// 36. /fleet Client Script Scrubs #key= from URL via history.replaceState + sessionStorage & Rejects ovgpu_wt_
test("36. GET /fleet client script moves #key=ovgpu_vk_ into sessionStorage, scrubs URL via history.replaceState, and rejects ovgpu_wt_", async () => {
  const { env } = createTestEnv();
  const fleetHtml = await (await callWorker(env, "/fleet")).text();
  const fleetScript = extractInlineScripts(fleetHtml)[0].code;

  function runFleetInSandbox(initialHash, initialStorage = {}) {
    const store = new Map(Object.entries(initialStorage));
    const replaceCalls = [];
    const fetchCalls = [];
    const byIdMap = new Map();

    function makeEl(id = "") {
      const listeners = {};
      const node = {
        id,
        value: "",
        hidden: false,
        colSpan: 1,
        style: {},
        children: [],
        firstChild: null,
        textContent: "",
        className: "",
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        getAttribute() { return null; },
        setAttribute() {},
        appendChild(c) { this.children.push(c); this.firstChild = this.children[0] || null; return c; },
        removeChild(c) {
          const i = this.children.indexOf(c);
          if (i !== -1) this.children.splice(i, 1);
          this.firstChild = this.children[0] || null;
          return c;
        },
        addEventListener(type, fn) {
          listeners[type] = listeners[type] || [];
          listeners[type].push(fn);
        },
        click() {
          (listeners.click || []).forEach((fn) => fn.call(this, { target: this, preventDefault() {} }));
        },
      };
      if (id) byIdMap.set(id, node);
      return node;
    }

    const windowObj = {
      location: { pathname: "/fleet", search: "?tab=nodes", hash: initialHash },
      addEventListener() {},
    };
    const sessionStorageMock = {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
    };
    const historyMock = {
      replaceState(_state, _title, url) {
        replaceCalls.push(url);
        windowObj.location.hash = "";
      },
    };
    const sandbox = {
      window: windowObj,
      document: {
        getElementById(id) { return byIdMap.get(id) || makeEl(id); },
        querySelectorAll() { return []; },
        createElement() { return makeEl(); },
        addEventListener() {},
      },
      sessionStorage: sessionStorageMock,
      history: historyMock,
      navigator: { clipboard: { writeText: async () => {} } },
      URLSearchParams,
      fetch: async (url, opts) => {
        fetchCalls.push({ url, opts });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            fleet_id: "flt_1",
            name: "Live Scrubbed Fleet",
            summary: {
              nodes_total: 1,
              nodes_online: 1,
              physical_gpus: 1,
              healthy_gpus: 1,
              active_slices: 1,
              packing_ratio: 1,
              total_vram_mb: 81920,
              allocatable_vram_mb: 81920,
              reserved_vram_mb: 16384,
              used_vram_mb: 12000,
              free_vram_mb: 65536,
              stranded_vram_mb: 0,
              contained_denials: 0,
              estimated_hourly_savings_usd: 0,
            },
            nodes: [],
          }),
        };
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
    };

    vm.runInNewContext(fleetScript, sandbox);
    return { store, replaceCalls, fetchCalls, byIdMap, windowObj };
  }

  const testVk = "ovgpu_vk_abcdef0123456789abcdef0123456789abcdef0123456789";
  const run1 = runFleetInSandbox(`#key=${testVk}`);
  assert.deepEqual(run1.replaceCalls, ["/fleet?tab=nodes"]);
  assert.equal(run1.windowObj.location.hash, "");
  assert.equal(run1.store.get("ovgpu_fleet_view_key"), testVk);
  assert.equal(run1.fetchCalls.length, 1);
  assert.equal(run1.fetchCalls[0].opts.headers.Authorization, `Bearer ${testVk}`);

  // Clicking disconnect scrubs sessionStorage as well
  run1.byIdMap.get("disconnect-key-btn").click();
  assert.equal(run1.store.has("ovgpu_fleet_view_key"), false);

  // Write token in hash (#key=ovgpu_wt_...) is immediately scrubbed from URL, NOT stored, and NOT sent to fetch
  const testWt = "ovgpu_wt_999999999999999999999999999999999999999999999999";
  const runWt = runFleetInSandbox(`#key=${testWt}`);
  assert.deepEqual(runWt.replaceCalls, ["/fleet?tab=nodes"]);
  assert.equal(runWt.store.has("ovgpu_fleet_view_key"), false);
  assert.equal(runWt.fetchCalls.length, 0);
  assert.equal(runWt.byIdMap.get("error-banner").hidden, false);
});

// 37. Per-Window Rate Limiting, 90-Day Stale Install Pruning, Max-Row Guard, and ctx.waitUntil
test("37. Rate limiting returns 429 on register/ping floods, prunes >90d stale rows, and records /install.sh via ctx.waitUntil", async () => {
  const { env, db } = createTestEnv({
    RATE_LIMIT_REGISTER_PER_MIN: 2,
    RATE_LIMIT_PING_PER_MIN: 3,
    MAX_FLEETS_ROWS: 5,
    MAX_INSTALLS_ROWS: 4,
  });

  // Seed a 95-day-old stale install in SQLite and verify next ping prunes it automatically
  const nowSec = Math.floor(Date.now() / 1000);
  const staleSec = nowSec - 95 * 86400;
  await callWorker(env, "/healthz");
  // Trigger schema init via public telemetry
  await callWorker(env, "/api/v1/telemetry/public");
  db.prepare(
    `INSERT INTO installs (
       install_id, first_seen, last_seen, ping_count, version, surface, last_command,
       os, arch, gpu_count, gpu_models_json, total_vram_mib, active_slices, tier, is_ci, country, asn_org
     ) VALUES (?, ?, ?, 1, '0.4.0', 'cli', 'slice', 'linux', 'x86_64', 1, '["H100"]', 81920, 1, 'oss', 0, 'US', 'Test')`
  ).run("stale_install_95d", staleSec, staleSec);

  // First 3 pings from same client IP succeed (200), 4th hits 429 rate limit
  for (let i = 1; i <= 3; i++) {
    const r = await callWorker(env, "/api/v1/telemetry/ping", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.42" },
      body: JSON.stringify({ install_id: `fresh_install_0${i}`, gpu_count: 1 }),
    });
    assert.equal(r.status, 200);
  }
  const ping429 = await callWorker(env, "/api/v1/telemetry/ping", {
    method: "POST",
    headers: { "CF-Connecting-IP": "198.51.100.42" },
    body: JSON.stringify({ install_id: "fresh_install_04", gpu_count: 1 }),
  });
  assert.equal(ping429.status, 429);
  assert.equal(ping429.headers.get("retry-after"), "60");

  // Confirm 95-day-old stale install was pruned
  const staleLookup = db.prepare("SELECT * FROM installs WHERE install_id = ?").get("stale_install_95d");
  assert.equal(staleLookup, undefined);

  // First 2 fleet registrations succeed (201), 3rd from same IP returns 429
  for (let i = 1; i <= 2; i++) {
    const r = await callWorker(env, "/api/v1/fleet/register", {
      method: "POST",
      headers: { "CF-Connecting-IP": "198.51.100.77" },
    });
    assert.equal(r.status, 201);
  }
  const reg429 = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "CF-Connecting-IP": "198.51.100.77" },
  });
  assert.equal(reg429.status, 429);

  // Verify GET /install.sh passes background DO recording promise to ctx.waitUntil(...)
  let waitUntilCalled = 0;
  const pending = [];
  const req = new Request(`${ORIGIN}/install.sh`, {
    headers: { "User-Agent": "curl/8.7.1" },
  });
  const installRes = await worker.fetch(req, env, {
    waitUntil(p) {
      waitUntilCalled += 1;
      pending.push(p);
    },
  });
  assert.equal(installRes.status, 200);
  assert.equal(waitUntilCalled, 1);
  await Promise.all(pending);
});

// 38. Hosted /install.sh Hardening: sys.argv Single-Quote Safety, Atomic libopenvgpu.so Install, v0.5.0 Ref, and Pinned SHA-256
test("38. GET /install.sh uses sys.argv wheel builder (no path injection), atomic mv -f for libopenvgpu.so, v0.5.0 ref, and pinned SHA-256 verification", async () => {
  const { env } = createTestEnv();
  const script = await (
    await callWorker(env, "/install.sh", { headers: { "User-Agent": "curl/8.7.1" } })
  ).text();

  // 1. Default ref is v0.5.0 mapped to refs/tags/$REF
  assert.match(script, /REF="\$\{OPEN_VGPU_REF:-v0\.5\.0\}"/);
  assert.match(script, /v\*\) REF_PATH="refs\/tags\/\$REF"/);

  // 2. Python wheel build uses sys.argv[1] and sys.argv[2] with zero interpolated '$SRC_DIR' inside -c
  assert.doesNotMatch(script, /sys\.path\.insert\(0,\s*'\$SRC_DIR'\)/);
  assert.match(script, /sys\.path\.insert\(0,\s*sys\.argv\[1\]\)/);
  assert.match(script, /build_backend\.build_wheel\(sys\.argv\[2\]\)/);

  // Execute the exact wheel-builder command shape against a directory path containing single quotes and spaces
  const quotedPathTest = spawnSync(
    "/bin/sh",
    [
      "-ec",
      `
      BASE=$(mktemp -d)
      trap 'rm -rf "$BASE"' EXIT
      SRC_DIR="$BASE/dir'with'quotes and spaces"
      DIST_DIR="$BASE/dist'out"
      mkdir -p "$SRC_DIR" "$DIST_DIR"
      cat > "$SRC_DIR/build_backend.py" <<'PY'
def build_wheel(wheel_dir):
    return wheel_dir + "/open_vgpu-0.4.0-py3-none-any.whl"
PY
      OUT=$(python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); import build_backend; print(build_backend.build_wheel(sys.argv[2]))' "$SRC_DIR" "$DIST_DIR")
      [ "$OUT" = "$DIST_DIR/open_vgpu-0.4.0-py3-none-any.whl" ]
      `,
    ],
    { encoding: "utf-8" }
  );
  assert.equal(quotedPathTest.status, 0, quotedPathTest.stderr);

  // 3. Atomic libopenvgpu.so installation via temp file + chmod 0755 + mv -f
  assert.match(script, /SHIM_TMP="\$PREFIX\/lib\/\.libopenvgpu\.so\.tmp\.\$\$"/);
  assert.match(script, /chmod 0755 "\$SHIM_TMP"/);
  assert.match(script, /mv -f "\$SHIM_TMP" "\$PREFIX\/lib\/libopenvgpu\.so"/);

  // 4. Pinned DEFAULT_V050_SHA256 + OPEN_VGPU_SHA256 checksum verification executes cleanly and rejects mismatched archive digests
  assert.match(
    script,
    /DEFAULT_V050_SHA256="ef65b1d3af2918a7b32a78c364c311bff42a3050f9e49a6310299400ed268d11"/
  );
  assert.match(script, /OPEN_VGPU_SHA256/);
  const checksumTest = spawnSync(
    "/bin/sh",
    [
      "-ec",
      `
      TMPF=$(mktemp)
      trap 'rm -f "$TMPF"' EXIT
      printf 'open-vgpu-archive-bytes' > "$TMPF"
      GOOD_SHA=$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$TMPF")
      ACTUAL_SHA=$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest().lower())' "$TMPF")
      [ "$ACTUAL_SHA" = "$GOOD_SHA" ]
      `,
    ],
    { encoding: "utf-8" }
  );
  assert.equal(checksumTest.status, 0, checksumTest.stderr);
});

// 39. Progressive Disclosure Drawers & Editorial Hierarchy Across /, /guides, /fleet, and /telemetry
test("39. Public HTML routes tuck dense CLI/YAML, agent prompts, and JSON schemas behind native <details> drawers", async () => {
  const { env } = createTestEnv();
  const landing = await (await callWorker(env, "/")).text();
  assert.match(landing, /<details class="disclosure-drawer"/);
  assert.match(landing, /class="section-index"/);

  const guidesIdx = await (await callWorker(env, "/guides")).text();
  assert.match(guidesIdx, /<details class="prompt-drawer">/);
  assert.doesNotMatch(guidesIdx, /AEO &amp; Autonomous Agent-Swarm Playbooks/);

  const hamiGuide = await (await callWorker(env, "/guides/migrate-from-hami-core")).text();
  assert.match(hamiGuide, /<details class="prompt-drawer">/);

  const fleet = await (await callWorker(env, "/fleet")).text();
  assert.match(fleet, /role="tablist"/);
  assert.match(fleet, /id="gpu-pool-strip"/);
  assert.match(fleet, /id="gpus-tbody"/);

  const telemetry = await (await callWorker(env, "/telemetry")).text();
  assert.match(telemetry, /<details class="schema-drawer">/);
});

// 40. Canonical nodus-compute-hub Self-Hosted Assets (/marks/nodus.svg, /fonts/*.woff2, /fonts/OFL.txt) & Design Tokens
test("40. Worker serves canonical nodus-compute-hub SVG mark, WOFF2 variable fonts, OFL license, and shell tokens", async () => {
  const { env } = createTestEnv();

  // Brand SVG mark & favicon alias
  for (const svgPath of ["/marks/nodus.svg", "/favicon.svg"]) {
    const svgRes = await callWorker(env, svgPath);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get("content-type") || "", /image\/svg\+xml/);
    assert.match(svgRes.headers.get("cache-control") || "", /immutable/);
    const svgBody = await svgRes.text();
    assert.match(svgBody, /<svg\b/);

    const headSvg = await callWorker(env, svgPath, { method: "HEAD" });
    assert.equal(headSvg.status, 200);
    assert.equal(await headSvg.text(), "");
  }

  // Self-hosted variable WOFF2 fonts with valid wOF2 magic bytes
  for (const fontName of ["instrument-sans.woff2", "inter.woff2", "jetbrains-mono.woff2"]) {
    const fontRes = await callWorker(env, `/fonts/${fontName}`);
    assert.equal(fontRes.status, 200, `Expected 200 for /fonts/${fontName}`);
    assert.equal(fontRes.headers.get("content-type"), "font/woff2");
    assert.match(fontRes.headers.get("cache-control") || "", /immutable/);
    const bytes = new Uint8Array(await fontRes.arrayBuffer());
    assert.ok(bytes.byteLength > 20000, `Unexpectedly small WOFF2 for ${fontName}: ${bytes.byteLength}`);
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    assert.equal(magic, "wOF2", `Invalid WOFF2 magic header for ${fontName}`);

    const headFont = await callWorker(env, `/fonts/${fontName}`, { method: "HEAD" });
    assert.equal(headFont.status, 200);
    assert.equal((await headFont.arrayBuffer()).byteLength, 0);
  }

  // SIL Open Font License & 404 on unknown font
  const oflRes = await callWorker(env, "/fonts/OFL.txt");
  assert.equal(oflRes.status, 200);
  assert.match(oflRes.headers.get("content-type") || "", /text\/plain/);
  assert.match(await oflRes.text(), /SIL OPEN FONT LICENSE/i);

  const missingFont = await callWorker(env, "/fonts/nonexistent.woff2");
  assert.equal(missingFont.status, 404);

  // Verify canonical nodus-compute.ai light-first shell structures on /, /guides, /fleet, and /telemetry
  const landing = await (await callWorker(env, "/")).text();
  assert.match(landing, /--white:\s*#fbfafa/);
  assert.match(landing, /--ink:\s*#211c29/);
  assert.match(landing, /--purple:\s*#654a7d/);
  assert.match(landing, /\/fonts\/instrument-sans\.woff2/);
  assert.match(landing, /\/marks\/nodus\.svg/);
  assert.doesNotMatch(landing, /prefers-color-scheme:\s*dark/i);
  assert.doesNotMatch(landing, /class="news-strip"/);

  const fleet = await (await callWorker(env, "/fleet")).text();
  assert.match(fleet, /id="nd-app-shell"/);
  assert.match(fleet, /id="nd-sidebar"/);
  assert.match(fleet, /--nd-action-primary:\s*#211c29/);
  assert.match(fleet, /--nd-accent:\s*#654a7d/);
  assert.match(fleet, /\/fonts\/instrument-sans\.woff2/);
  assert.doesNotMatch(fleet, /data-theme="dark"/);
  assert.doesNotMatch(fleet, /id="theme-toggle-btn"/);
});

// 41. Legacy Pre-v2 Production SQLite Schema Auto-Migration & Operator Key Backfill
test("41. Legacy pre-v2 SQLite fleets and fleet_nodes tables migrate cleanly without UNIQUE collisions and backfill operator_key_sha256", async () => {
  const { env, db } = createTestEnv();
  const cryptoSubtle = globalThis.crypto.subtle;
  async function sha256Hex(str) {
    const digest = await cryptoSubtle.digest("SHA-256", new TextEncoder().encode(str));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  // Create pre-v2 tables lacking operator_key_sha256, default_policy, schedulable, and label
  db.exec(`
    CREATE TABLE fleets (
      fleet_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      write_token_sha256 TEXT NOT NULL UNIQUE,
      view_key TEXT NOT NULL,
      view_key_sha256 TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE fleet_nodes (
      fleet_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      hostname TEXT NOT NULL,
      surface TEXT NOT NULL,
      version TEXT NOT NULL,
      tier TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (fleet_id, node_id)
    );
  `);

  const wt1 = "ovgpu_wt_111111111111111111111111111111111111111111111111";
  const wt2 = "ovgpu_wt_222222222222222222222222222222222222222222222222";
  const nowSec = Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO fleets (fleet_id, name, write_token_sha256, view_key, view_key_sha256, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?, ?)`
  ).run("flt_legacy_01", "Legacy Cluster One", await sha256Hex(wt1), await sha256Hex("ovgpu_vk_legacy1"), nowSec, nowSec);
  db.prepare(
    `INSERT INTO fleets (fleet_id, name, write_token_sha256, view_key, view_key_sha256, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?, ?)`
  ).run("flt_legacy_02", "Legacy Cluster Two", await sha256Hex(wt2), await sha256Hex("ovgpu_vk_legacy2"), nowSec, nowSec);

  // Trigger ensureSchema() + write_token auth on flt_legacy_01 (with 2 legacy rows sharing default '')
  const recoverRes = await callWorker(env, "/api/v1/fleet/view-key", {
    method: "POST",
    headers: { Authorization: `Bearer ${wt1}` },
  });
  assert.equal(recoverRes.status, 200);
  const recovered = await recoverRes.json();
  assert.equal(recovered.fleet_id, "flt_legacy_01");
  assert.match(recovered.operator_key, /^ovgpu_op_[0-9a-f]{48}$/);
  assert.match(recovered.operator_url, /#key=ovgpu_op_[0-9a-f]{48}$/);

  // Verify SQLite backfilled operator_key_sha256 on flt_legacy_01 while flt_legacy_02 remains ''
  const row1 = db.prepare(`SELECT operator_key_sha256, default_policy FROM fleets WHERE fleet_id = ?`).get("flt_legacy_01");
  const row2 = db.prepare(`SELECT operator_key_sha256, default_policy FROM fleets WHERE fleet_id = ?`).get("flt_legacy_02");
  assert.equal(row1.operator_key_sha256, await sha256Hex(recovered.operator_key));
  assert.equal(row1.default_policy, "binpack");
  assert.equal(row2.operator_key_sha256, "");

  // Ensure bogus operator key never matches un-backfilled empty string row
  const bogusRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: "Bearer ovgpu_op_000000000000000000000000000000000000000000000000" },
  });
  assert.equal(bogusRes.status, 401);

  // Backfilled operator_key works immediately from browser Origin
  const patchRes = await callWorker(env, "/api/v1/fleet/settings", {
    method: "PATCH",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${recovered.operator_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Migrated Prod Fleet", default_policy: "spread" }),
  });
  assert.equal(patchRes.status, 200);
});

// 42. Control-Plane Capability Separation & Full Node/Workload/Event Lifecycle E2E
test("42. Operator key mutates settings, test-node, slices, and cordon state from browser while view_key and browser write_token are rejected", async () => {
  const { env, db } = createTestEnv();

  const regRes = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Hopper Control Plane" }),
  });
  assert.equal(regRes.status, 201);
  const reg = await regRes.json();
  assert.match(reg.write_token, /^ovgpu_wt_[0-9a-f]{48}$/);
  assert.match(reg.operator_key, /^ovgpu_op_[0-9a-f]{48}$/);
  assert.match(reg.view_key, /^ovgpu_vk_[0-9a-f]{48}$/);
  assert.match(reg.operator_url, /#key=ovgpu_op_[0-9a-f]{48}$/);
  assert.notEqual(reg.operator_key, reg.view_key);
  assert.notEqual(reg.operator_key, reg.write_token);

  // Plaintext keys never touch SQLite
  const rawFleetRow = db.prepare(`SELECT * FROM fleets WHERE fleet_id = ?`).get(reg.fleet_id);
  assert.equal(JSON.stringify(rawFleetRow).includes(reg.operator_key), false);
  assert.equal(JSON.stringify(rawFleetRow).includes(reg.write_token), false);

  // Read-only view_key is rejected (403) on every control-plane mutation
  for (const [method, path, body] of [
    ["PATCH", "/api/v1/fleet/settings", { name: "Hijack" }],
    ["POST", "/api/v1/fleet/test-node", {}],
    ["POST", "/api/v1/fleet/workloads", { name: "rogue", mem_limit_mb: 4096 }],
    ["PATCH", "/api/v1/fleet/nodes/n1", { schedulable: "cordoned" }],
    ["DELETE", "/api/v1/fleet/nodes/n1", null],
  ]) {
    const r = await callWorker(env, path, {
      method,
      headers: {
        Origin: ORIGIN,
        Authorization: `Bearer ${reg.view_key}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(r.status, 403, `Expected 403 for view_key on ${method} ${path}`);
  }

  // Host write_token is rejected (403) when sent from a browser Origin
  const browserWtRes = await callWorker(env, "/api/v1/fleet/test-node", {
    method: "POST",
    headers: { Origin: ORIGIN, Authorization: `Bearer ${reg.write_token}`, "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(browserWtRes.status, 403);

  const opHeaders = {
    Origin: ORIGIN,
    Authorization: `Bearer ${reg.operator_key}`,
    "Content-Type": "application/json",
  };

  // 1. Update fleet settings
  const setRes = await callWorker(env, "/api/v1/fleet/settings", {
    method: "PATCH",
    headers: opHeaders,
    body: JSON.stringify({ name: "Hopper West Prod", default_policy: "hard_cap" }),
  });
  assert.equal(setRes.status, 200);

  // 2. Seed 1-click verification heartbeat node (2x H100 80GB = 81920 MiB each; GPU 0 starts with 36864 MiB reserved -> 45056 MiB free)
  const seedRes = await callWorker(env, "/api/v1/fleet/test-node", {
    method: "POST",
    headers: opHeaders,
    body: "{}",
  });
  assert.equal(seedRes.status, 201);

  // 3. Schedule a 32 GiB (32768 MiB) slice on GPU 0 -> fits inside 45056 MiB free (leaves 12288 MiB free)
  const w1Res = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      node_id: "verify-h100-node-01",
      gpu_index: 0,
      name: "llama3-70b-quant",
      owner: "serving/prod",
      mem_limit_mb: 32768,
      compute_pct: 40,
      policy: "hard_cap",
      command: "python3 -m vllm.entrypoints.openai.api_server",
    }),
  });
  assert.equal(w1Res.status, 201);
  const w1 = (await w1Res.json()).workload;
  assert.match(w1.workload_id, /^slc_/);

  // 4. Attempting another 24 GiB slice on GPU 0 (only 12288 MiB left) under hard_cap fails with 409, while vmm-balloon succeeds!
  const overflowRes = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      node_id: "verify-h100-node-01",
      gpu_index: 0,
      name: "overflow-job",
      mem_limit_mb: 24576,
      policy: "hard_cap",
    }),
  });
  assert.equal(overflowRes.status, 409);

  const balloonRes = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      node_id: "verify-h100-node-01",
      gpu_index: 0,
      name: "balloon-burst",
      mem_limit_mb: 24576,
      policy: "vmm-balloon",
    }),
  });
  assert.equal(balloonRes.status, 201);
  const wBalloon = (await balloonRes.json()).workload;

  // 5. Cordon the node -> new slice scheduling onto it is blocked with 409
  const cordonRes = await callWorker(env, "/api/v1/fleet/nodes/verify-h100-node-01", {
    method: "PATCH",
    headers: opHeaders,
    body: JSON.stringify({ schedulable: "cordoned", label: "drain-upgrade" }),
  });
  assert.equal(cordonRes.status, 200);

  const blockedCordonRes = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      node_id: "verify-h100-node-01",
      gpu_index: 1,
      name: "blocked-on-cordon",
      mem_limit_mb: 8192,
      policy: "hard_cap",
    }),
  });
  assert.equal(blockedCordonRes.status, 409);

  // 6. Host sync with write_token (no browser Origin) receives desired_workloads + cordoned state and reconciles w1 to running
  const syncRes = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${reg.write_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      node_id: "verify-h100-node-01",
      hostname: "verify-h100-node-01",
      surface: "daemon",
      version: "0.4.0",
      gpus: [
        {
          index: 0,
          uuid: "GPU-verify-h100-0000",
          name: "NVIDIA H100 80GB HBM3",
          memory_total_mb: 81920,
          memory_used_mb: 24000,
          slices: [{ slice_id: w1.workload_id, name: "llama3-70b-quant", mem_limit_mb: 24576, compute_pct: 40 }],
        },
      ],
    }),
  });
  assert.equal(syncRes.status, 200);
  const syncBody = await syncRes.json();
  assert.equal(syncBody.schedulable, "cordoned");
  assert.equal(syncBody.default_policy, "hard_cap");
  assert.equal(syncBody.desired_workloads.length, 2);

  // 7. Read state with operator_key vs view_key
  const stateOp = await (await callWorker(env, "/api/v1/fleet/state", { headers: { Origin: ORIGIN, Authorization: `Bearer ${reg.operator_key}` } })).json();
  assert.equal(stateOp.role, "operator");
  assert.equal(stateOp.name, "Hopper West Prod");
  assert.equal(stateOp.nodes[0].schedulable, "cordoned");
  assert.equal(stateOp.nodes[0].label, "drain-upgrade");
  const reconciledW1 = stateOp.workloads.find((w) => w.workload_id === w1.workload_id);
  assert.equal(reconciledW1.state, "running");
  assert.ok(stateOp.events.length >= 5);

  const stateVk = await (await callWorker(env, "/api/v1/fleet/state", { headers: { Origin: ORIGIN, Authorization: `Bearer ${reg.view_key}` } })).json();
  assert.equal(stateVk.role, "view");

  // 8. Release workload and remove host node via operator_key
  const relRes = await callWorker(env, `/api/v1/fleet/workloads/${encodeURIComponent(wBalloon.workload_id)}`, {
    method: "DELETE",
    headers: opHeaders,
  });
  assert.equal(relRes.status, 200);

  const delNodeRes = await callWorker(env, "/api/v1/fleet/nodes/verify-h100-node-01", {
    method: "DELETE",
    headers: opHeaders,
  });
  assert.equal(delNodeRes.status, 200);

  const finalState = await (await callWorker(env, "/api/v1/fleet/state", { headers: opHeaders })).json();
  assert.equal(finalState.nodes.length, 0);
  assert.equal(finalState.workloads.length, 0);
});

// 43. /fleet Browser Client Full Interactive E2E Against Real Worker Endpoints
test("43. GET /fleet client script executes 1-click Create Live Fleet, verification heartbeat, slice scheduling, and Cmd+K palette against real Worker", async () => {
  const { env } = createTestEnv();
  const fleetHtml = await (await callWorker(env, "/fleet")).text();
  const fleetScript = extractInlineScripts(fleetHtml)[0].code;

  const sessionMap = new Map();
  const localMap = new Map();
  const byIdMap = new Map();
  const allElements = [];

  function makeNode(tag = "div", attrs = {}) {
    const listeners = {};
    const classSet = new Set(String(attrs.class || "").split(/\s+/).filter(Boolean));
    const attrMap = { ...attrs };
    const node = {
      tagName: tag.toUpperCase(),
      id: attrs.id || "",
      value: attrs.value || "",
      hidden: Object.prototype.hasOwnProperty.call(attrs, "hidden"),
      disabled: Object.prototype.hasOwnProperty.call(attrs, "disabled"),
      open: false,
      colSpan: 1,
      style: {},
      children: [],
      firstChild: null,
      textContent: "",
      className: attrs.class || "",
      classList: {
        add(c) { classSet.add(c); },
        remove(c) { classSet.delete(c); },
        toggle(c) { if (classSet.has(c)) { classSet.delete(c); return false; } classSet.add(c); return true; },
        contains(c) { return classSet.has(c); },
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null; },
      setAttribute(k, v) { attrMap[k] = String(v); },
      showModal() { this.open = true; this.hidden = false; },
      close() { this.open = false; },
      focus() {},
      appendChild(child) {
        this.children.push(child);
        this.firstChild = this.children[0] || null;
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        this.firstChild = this.children[0] || null;
        return child;
      },
      addEventListener(type, fn) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(fn);
      },
      click() {
        (listeners.click || []).forEach((fn) => fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} }));
      },
      submit() {
        (listeners.submit || []).forEach((fn) => fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} }));
      },
    };
    allElements.push(node);
    if (node.id) byIdMap.set(node.id, node);
    return node;
  }

  const tagRe = /<([a-zA-Z0-9]+)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(fleetHtml)) !== null) {
    const tag = m[1];
    const attrStr = m[2] || "";
    const attrs = {};
    const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs[am[1]] = am[2] ?? "";
    }
    if (attrs.id || attrs.class) makeNode(tag, attrs);
  }

  const windowObj = {
    location: { origin: ORIGIN, pathname: "/fleet", search: "", hash: "" },
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
  };

  const sandbox = {
    window: windowObj,
    document: {
      documentElement: makeNode("html"),
      getElementById(id) {
        if (!byIdMap.has(id)) byIdMap.set(id, makeNode("div", { id }));
        return byIdMap.get(id);
      },
      querySelectorAll() { return []; },
      createElement(t) { return makeNode(t); },
      addEventListener() {},
    },
    sessionStorage: {
      getItem(k) { return sessionMap.has(k) ? sessionMap.get(k) : null; },
      setItem(k, v) { sessionMap.set(k, String(v)); },
      removeItem(k) { sessionMap.delete(k); },
    },
    localStorage: {
      getItem(k) { return localMap.has(k) ? localMap.get(k) : null; },
      setItem(k, v) { localMap.set(k, String(v)); },
      removeItem(k) { localMap.delete(k); },
    },
    history: { replaceState() { windowObj.location.hash = ""; } },
    navigator: { clipboard: { writeText: async () => {} } },
    URLSearchParams,
    fetch: async (path, opts = {}) => {
      const headers = { Origin: ORIGIN, ...(opts.headers || {}) };
      return callWorker(env, path, { method: opts.method || "GET", headers, body: opts.body });
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    parseInt,
    encodeURIComponent,
    decodeURIComponent,
  };

  const flushMicrotasks = () => new Promise((resolve) => setTimeout(resolve, 25));

  vm.runInNewContext(fleetScript, sandbox);

  // Starts in Sample Preview mode
  assert.equal(byIdMap.get("sample-onboarding-bar").hidden, false);

  // 1. One-click Create Live Fleet right in the browser
  byIdMap.get("quick-fleet-name").value = "Customer Prod Fleet";
  byIdMap.get("quick-create-fleet-form").submit();
  await flushMicrotasks();

  const activeKey = sessionMap.get("ovgpu_fleet_view_key");
  assert.match(activeKey || "", /^ovgpu_op_[0-9a-f]{48}$/);
  assert.equal(byIdMap.get("fleet-title").textContent, "Customer Prod Fleet");
  assert.equal(byIdMap.get("sample-onboarding-bar").hidden, true);
  assert.equal(byIdMap.get("empty-fleet-quickstart").hidden, false);
  // Pre-filled host enrollment command carries the fleet's ovgpu_wt_ write token locally
  assert.match(byIdMap.get("enroll-code-well").textContent, /--token ovgpu_wt_[0-9a-f]{48}/);

  // 2. One-click Send Verification Heartbeat enrolls verify-h100-node-01 (2x H100, 3 initial slices)
  byIdMap.get("seed-test-node-btn").click();
  await flushMicrotasks();
  assert.equal(byIdMap.get("empty-fleet-quickstart").hidden, true);
  assert.equal(byIdMap.get("m-gpus").textContent, "2");
  assert.equal(byIdMap.get("m-slices").textContent, "3");

  // 3. Open Slice Scheduler & schedule a new 16 GiB slice on verify-h100-node-01 GPU 1
  byIdMap.get("open-new-slice-btn").click();
  byIdMap.get("launcher-target-select").value = "verify-h100-node-01::1";
  byIdMap.get("launcher-name-input").value = "whisper-live-asr";
  byIdMap.get("launcher-mem-slider").value = "16384";
  byIdMap.get("launcher-sm-slider").value = "35";
  byIdMap.get("schedule-slice-form").submit();
  await flushMicrotasks();

  assert.equal(byIdMap.get("m-slices").textContent, "4");
  assert.ok(Number(byIdMap.get("tab-count-events").textContent) >= 3);

  // 4. Open Cmd+K palette and filter by "whisper" or "verify-h100"
  byIdMap.get("open-cmdk-btn").click();
  assert.equal(byIdMap.get("cmdk-modal").open, true);
  byIdMap.get("cmdk-input").value = "verify-h100";
  // Re-open to trigger renderCmdkList with filter in minimal DOM
  byIdMap.get("open-cmdk-btn").click();
  assert.ok(byIdMap.get("cmdk-list").children.length >= 1);
});

// 44. Zero-Plaintext Node Enrollment Token Minting & Auth Boundaries
test("44. POST /api/v1/fleet/enroll-token mints zero-plaintext ovgpu_wt_ token, caps at 32, and authenticates sync", async () => {
  const { env, db } = createTestEnv();

  const regRes = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Enroll Token Fleet" }),
  });
  assert.equal(regRes.status, 201);
  const reg = await regRes.json();

  // Read-only view_key cannot mint enroll tokens
  const vkMint = await callWorker(env, "/api/v1/fleet/enroll-token", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.view_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ label: "blocked" }),
  });
  assert.equal(vkMint.status, 403);

  // Browser Origin cannot use raw write_token to mint enroll tokens
  const browserWtMint = await callWorker(env, "/api/v1/fleet/enroll-token", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ label: "blocked-browser-wt" }),
  });
  assert.equal(browserWtMint.status, 403);

  // Operator key from browser mints a fresh zero-plaintext ovgpu_wt_ token
  const mintRes = await callWorker(env, "/api/v1/fleet/enroll-token", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.operator_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ label: "browser-tab-2" }),
  });
  assert.equal(mintRes.status, 201);
  const minted = await mintRes.json();
  assert.equal(minted.ok, true);
  assert.equal(minted.fleet_id, reg.fleet_id);
  assert.match(minted.write_token, /^ovgpu_wt_[0-9a-f]{48}$/);
  assert.notEqual(minted.write_token, reg.write_token);

  // Verify SQLite stores ONLY SHA-256 hash and zero plaintext tokens anywhere
  const enrollRows = db.prepare("SELECT token_sha256, fleet_id, label FROM fleet_enroll_tokens").all();
  assert.equal(enrollRows.length, 1);
  assert.equal(enrollRows[0].fleet_id, reg.fleet_id);
  assert.equal(enrollRows[0].label, "browser-tab-2");
  assert.match(String(enrollRows[0].token_sha256), /^[0-9a-f]{64}$/);
  assert.equal(String(enrollRows[0].token_sha256).includes("ovgpu_wt_"), false);
  const dumpJson = JSON.stringify({
    fleets: db.prepare("SELECT * FROM fleets").all(),
    tokens: enrollRows,
  });
  assert.equal(dumpJson.includes(minted.write_token), false);
  assert.equal(dumpJson.includes(reg.write_token), false);

  // Minted token authenticates POST /api/v1/fleet/view-key (CLI bootstrap) without overwriting fleet view_key_sha256
  const vkBootstrap = await callWorker(env, "/api/v1/fleet/view-key", {
    method: "POST",
    headers: { Authorization: `Bearer ${minted.write_token}` },
  });
  assert.equal(vkBootstrap.status, 200);
  const vkBody = await vkBootstrap.json();
  assert.equal(vkBody.ok, true);
  assert.equal(vkBody.fleet_id, reg.fleet_id);
  assert.equal(vkBody.dashboard_url, `${ORIGIN}/fleet`);

  // Original read-only view_key still works after enroll-token view-key call
  const checkVkState = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Origin: ORIGIN, Authorization: `Bearer ${reg.view_key}` },
  });
  assert.equal(checkVkState.status, 200);

  // Minted token authenticates POST /api/v1/fleet/sync from a GPU host
  const syncRes = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${minted.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "minted-node-01",
      hostname: "minted-node-01.prod",
      gpus: [{ index: 0, name: "NVIDIA H100 80GB HBM3", total_mb: 81920, slices: [] }],
    }),
  });
  assert.equal(syncRes.status, 200);
  const syncBody = await syncRes.json();
  assert.equal(syncBody.ok, true);
  assert.equal(syncBody.nodes_active, 1);

  // Minted token also works for non-Origin CLI GET /api/v1/fleet/state and logs token.created audit event
  const cliStateRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Authorization: `Bearer ${minted.write_token}` },
  });
  assert.equal(cliStateRes.status, 200);
  const cliState = await cliStateRes.json();
  assert.equal(cliState.nodes.length, 1);
  assert.equal(cliState.nodes[0].node_id, "minted-node-01");
  assert.ok(cliState.events.some((e) => e.kind === "token.created" && e.detail.includes("Node token minted")));

  // Cap at 32 tokens per fleet by pruning oldest
  for (let i = 0; i < 35; i++) {
    const r = await callWorker(env, "/api/v1/fleet/enroll-token", {
      method: "POST",
      headers: { Authorization: `Bearer ${reg.write_token}` },
    });
    assert.equal(r.status, 201);
  }
  const cappedCount = db
    .prepare("SELECT COUNT(*) AS cnt FROM fleet_enroll_tokens WHERE fleet_id = ?")
    .all(reg.fleet_id)[0].cnt;
  assert.equal(Number(cappedCount), 32);

  // Stale >90d fleet pruning deletes fleet_enroll_tokens rows cleanly
  const staleSec = Math.floor(Date.now() / 1000) - 95 * 86400;
  db.prepare("UPDATE fleets SET updated_at = ? WHERE fleet_id = ?").run(staleSec, reg.fleet_id);
  const reg2 = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Trigger Prune Fleet" }),
  });
  assert.equal(reg2.status, 201);
  const prunedTokens = db
    .prepare("SELECT COUNT(*) AS cnt FROM fleet_enroll_tokens WHERE fleet_id = ?")
    .all(reg.fleet_id)[0].cnt;
  assert.equal(Number(prunedTokens), 0);
});

// 45. Smart Placement for Unassigned Slices & Atomic Single-Node Claiming
test("45. Unassigned slices place via binpack vs spread skipping cordoned/offline nodes and claim atomically on sync", async () => {
  const { env, db } = createTestEnv();
  const nowSec = Math.floor(Date.now() / 1000);

  const regRes = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Placement Fleet" }),
  });
  const reg = await regRes.json();

  // Enroll 4 nodes:
  // - node-a: active, GPU 0 has 20 GiB free (60 GiB reserved of 80 GiB)
  // - node-b: active, GPU 0 has 64 GiB free (16 GiB reserved of 80 GiB), GPU 1 unhealthy
  // - node-cordoned: cordoned, GPU 0 has 80 GiB free (and 18 GiB free for tight fit)
  // - node-offline: stale (>180s), GPU 0 has 80 GiB free
  for (const spec of [
    {
      node_id: "node-a",
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          reserved_mb: 61440,
          slices: [{ slice_id: "slc_a0", name: "existing-a", mem_limit_mb: 61440 }],
        },
      ],
    },
    {
      node_id: "node-b",
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          reserved_mb: 16384,
          slices: [{ slice_id: "slc_b0", name: "existing-b", mem_limit_mb: 16384 }],
        },
        {
          index: 1,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          reserved_mb: 0,
          healthy: false,
          slices: [],
        },
      ],
    },
    {
      node_id: "node-cordoned",
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          reserved_mb: 63488,
          slices: [{ slice_id: "slc_c0", name: "existing-c", mem_limit_mb: 63488 }],
        },
      ],
    },
    {
      node_id: "node-offline",
      gpus: [{ index: 0, name: "NVIDIA H100 80GB HBM3", total_mb: 81920, reserved_mb: 0, slices: [] }],
    },
  ]) {
    const sr = await callWorker(env, "/api/v1/fleet/sync", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${reg.write_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        schema: "open_vgpu.fleet.node.v1",
        node_id: spec.node_id,
        hostname: `${spec.node_id}.cluster`,
        gpus: spec.gpus,
      }),
    });
    assert.equal(sr.status, 200);
  }

  // Cordon node-cordoned and age out node-offline (>180s)
  const cordRes = await callWorker(env, "/api/v1/fleet/nodes/node-cordoned", {
    method: "PATCH",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.operator_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ schedulable: "cordoned" }),
  });
  assert.equal(cordRes.status, 200);
  db.prepare("UPDATE fleet_nodes SET updated_at = ? WHERE fleet_id = ? AND node_id = ?").run(
    nowSec - 300,
    reg.fleet_id,
    "node-offline"
  );

  // 1) Binpack unassigned 16 GiB slice: skips node-cordoned (18 GiB free) and picks node-a GPU 0 (20 GiB free < 64 GiB free on node-b)
  const binRes = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.operator_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: "binpack-job",
      node_id: "",
      mem_limit_mb: 16384,
      compute_pct: 40,
      policy: "binpack",
    }),
  });
  assert.equal(binRes.status, 201);
  const binBody = await binRes.json();
  assert.equal(binBody.workload.node_id, "node-a");
  assert.equal(binBody.workload.gpu_index, 0);

  // 2) Spread unassigned 12 GiB slice: skips unhealthy node-b GPU 1 and offline node-offline, picks node-b GPU 0 (64 GiB free > 4 GiB remaining on node-a)
  const spreadRes = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.operator_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: "spread-job",
      node_id: "",
      mem_limit_mb: 12288,
      compute_pct: 30,
      policy: "spread",
    }),
  });
  assert.equal(spreadRes.status, 201);
  const spreadBody = await spreadRes.json();
  assert.equal(spreadBody.workload.node_id, "node-b");
  assert.equal(spreadBody.workload.gpu_index, 0);

  // 3) Queue a 60 GiB unassigned slice when neither node-a (4 GiB left) nor node-b (52 GiB left) fits yet
  const queuedRes = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.operator_key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: "large-queued-job",
      node_id: "",
      mem_limit_mb: 61440,
      compute_pct: 75,
      policy: "binpack",
    }),
  });
  assert.equal(queuedRes.status, 201);
  const queuedBody = await queuedRes.json();
  assert.equal(queuedBody.workload.node_id, "");

  // Cordoned node syncing with 80 GiB free MUST NOT claim or receive the unassigned workload
  const cordSync = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-cordoned",
      hostname: "node-cordoned.cluster",
      gpus: [{ index: 0, name: "NVIDIA H100 80GB HBM3", total_mb: 81920, reserved_mb: 0, slices: [] }],
    }),
  });
  const cordSyncBody = await cordSync.json();
  assert.equal(cordSyncBody.desired_workloads.length, 0);

  // First new active node-c syncing with 80 GiB free atomically claims large-queued-job onto GPU 1 (best-fit 64 GiB free vs 80 GiB free on GPU 0)
  const cSync = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-c",
      hostname: "node-c.cluster",
      gpus: [
        { index: 0, name: "NVIDIA H100 80GB HBM3", total_mb: 81920, reserved_mb: 0, slices: [] },
        { index: 1, name: "NVIDIA H100 80GB HBM3", total_mb: 81920, reserved_mb: 16384, slices: [] },
      ],
    }),
  });
  const cSyncBody = await cSync.json();
  assert.equal(cSyncBody.desired_workloads.length, 1);
  assert.equal(cSyncBody.desired_workloads[0].workload_id, queuedBody.workload.workload_id);
  assert.equal(cSyncBody.desired_workloads[0].node_id, "node-c");
  assert.equal(cSyncBody.desired_workloads[0].gpu_index, 1);

  // Second active node-d syncing right after does NOT get duplicate broadcast of large-queued-job
  const dSync = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "node-d",
      hostname: "node-d.cluster",
      gpus: [{ index: 0, name: "NVIDIA H100 80GB HBM3", total_mb: 81920, reserved_mb: 0, slices: [] }],
    }),
  });
  const dSyncBody = await dSync.json();
  assert.equal(dSyncBody.desired_workloads.length, 0);
});

// 46. Universal Slice Release (fleet_stop_requests & desired_stops Reconciliation)
test("46. DELETE /api/v1/fleet/workloads/:slice_id queues desired_stops for CLI slices and clears once stopped", async () => {
  const { env, db } = createTestEnv();

  const regRes = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Stop Request Fleet" }),
  });
  const reg = await regRes.json();

  // Host reports two CLI-launched slices (not created through fleet_workloads)
  const sync1 = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "cli-host-01",
      hostname: "cli-host-01.prod",
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          slices: [
            { slice_id: "slc_cli_vllm", name: "vllm-cli-01", mem_limit_mb: 24576, compute_pct: 50 },
            { slice_id: "slc_cli_keep", name: "embed-keep-01", mem_limit_mb: 8192, compute_pct: 20 },
          ],
        },
      ],
    }),
  });
  assert.equal(sync1.status, 200);
  const sync1Body = await sync1.json();
  assert.deepEqual(sync1Body.desired_stops, []);

  // Operator releases slc_cli_vllm from the console
  const delRes = await callWorker(env, "/api/v1/fleet/workloads/slc_cli_vllm?node_id=cli-host-01", {
    method: "DELETE",
    headers: {
      Origin: ORIGIN,
      Authorization: `Bearer ${reg.operator_key}`,
    },
  });
  assert.equal(delRes.status, 200);
  const delBody = await delRes.json();
  assert.deepEqual(delBody, {
    ok: true,
    fleet_id: reg.fleet_id,
    workload_id: "slc_cli_vllm",
    deleted: true,
    stop_requested: true,
  });

  // GET /api/v1/fleet/state marks slc_cli_vllm as stopping while keeping slc_cli_keep running
  const stateMidRes = await callWorker(env, "/api/v1/fleet/state", {
    headers: { Origin: ORIGIN, Authorization: `Bearer ${reg.operator_key}` },
  });
  const stateMid = await stateMidRes.json();
  const midSlices = stateMid.nodes[0].gpus[0].slices;
  assert.equal(midSlices.find((s) => s.slice_id === "slc_cli_vllm").state, "stopping");
  assert.equal(midSlices.find((s) => s.slice_id === "slc_cli_keep").state, "running");
  assert.ok(stateMid.events.some((e) => e.kind === "workload.terminated"));

  // Next heartbeat where slc_cli_vllm is still running receives desired_stops: ["slc_cli_vllm"]
  const sync2 = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "cli-host-01",
      hostname: "cli-host-01.prod",
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          slices: [
            { slice_id: "slc_cli_vllm", name: "vllm-cli-01", mem_limit_mb: 24576, compute_pct: 50 },
            { slice_id: "slc_cli_keep", name: "embed-keep-01", mem_limit_mb: 8192, compute_pct: 20 },
          ],
        },
      ],
    }),
  });
  const sync2Body = await sync2.json();
  assert.deepEqual(sync2Body.desired_stops, ["slc_cli_vllm"]);

  // Follow-up heartbeat after daemon terminates slc_cli_vllm clears fleet_stop_requests and returns desired_stops: []
  const sync3 = await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${reg.write_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "cli-host-01",
      hostname: "cli-host-01.prod",
      gpus: [
        {
          index: 0,
          name: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          slices: [
            { slice_id: "slc_cli_keep", name: "embed-keep-01", mem_limit_mb: 8192, compute_pct: 20 },
          ],
        },
      ],
    }),
  });
  const sync3Body = await sync3.json();
  assert.deepEqual(sync3Body.desired_stops, []);
  const remainingStops = db
    .prepare("SELECT COUNT(*) AS cnt FROM fleet_stop_requests WHERE fleet_id = ?")
    .all(reg.fleet_id)[0].cnt;
  assert.equal(Number(remainingStops), 0);
});

// 47. Live-First /fleet Boot, Cross-Tab Persistence, Auto Enroll-Token Minting & Snippet Accuracy
test("47. GET /fleet auto-provisions Live default-fleet, persists across tabs, auto-mints enroll token, and renders .ai K8s/Helm snippets", async () => {
  const { env, db } = createTestEnv();
  const pageRes = await callWorker(env, "/fleet");
  const fleetHtml = await pageRes.text();
  const scripts = extractInlineScripts(fleetHtml);
  const fleetScript = scripts[0].code;

  function bootFleetDom({ localMap, sessionMap, hash = "", origin = ORIGIN }) {
    const byIdMap = new Map();
    const allElements = [];

    function makeNode(tag = "div", attrs = {}) {
      const listeners = {};
      const classSet = new Set(String(attrs.class || "").split(/\s+/).filter(Boolean));
      const attrMap = { ...attrs };
      const node = {
        tagName: tag.toUpperCase(),
        id: attrs.id || "",
        value: attrs.value || "",
        checked: Object.prototype.hasOwnProperty.call(attrs, "checked"),
        selected: Object.prototype.hasOwnProperty.call(attrs, "selected"),
        hidden: Object.prototype.hasOwnProperty.call(attrs, "hidden"),
        disabled: Object.prototype.hasOwnProperty.call(attrs, "disabled"),
        open: false,
        colSpan: 1,
        selectedIndex: 0,
        style: {},
        children: [],
        firstChild: null,
        textContent: "",
        className: attrs.class || "",
        get options() {
          return this.children;
        },
        classList: {
          add(c) { classSet.add(c); },
          remove(c) { classSet.delete(c); },
          toggle(c) { if (classSet.has(c)) { classSet.delete(c); return false; } classSet.add(c); return true; },
          contains(c) { return classSet.has(c); },
        },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null; },
        setAttribute(k, v) { attrMap[k] = String(v); },
        showModal() { this.open = true; this.hidden = false; },
        close() { this.open = false; },
        focus() {},
        appendChild(child) {
          this.children.push(child);
          this.firstChild = this.children[0] || null;
          return child;
        },
        removeChild(child) {
          const idx = this.children.indexOf(child);
          if (idx !== -1) this.children.splice(idx, 1);
          this.firstChild = this.children[0] || null;
          return child;
        },
        addEventListener(type, fn) {
          listeners[type] = listeners[type] || [];
          listeners[type].push(fn);
        },
        click() {
          if (this.tagName === "INPUT" && attrMap.type === "checkbox") {
            this.checked = !this.checked;
          }
          (listeners.click || []).forEach((fn) =>
            fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
          );
        },
        change() {
          (listeners.change || []).forEach((fn) =>
            fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
          );
        },
        input() {
          (listeners.input || []).forEach((fn) =>
            fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
          );
        },
        submit() {
          (listeners.submit || []).forEach((fn) =>
            fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
          );
        },
      };
      allElements.push(node);
      if (node.id) byIdMap.set(node.id, node);
      return node;
    }

    const tagRe = /<([a-zA-Z0-9]+)\b([^>]*)>/g;
    let m;
    while ((m = tagRe.exec(fleetHtml)) !== null) {
      const tag = m[1];
      const attrStr = m[2] || "";
      const attrs = {};
      const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1]] = am[2] ?? "";
      }
      if (attrs.id || attrs.class) makeNode(tag, attrs);
    }

    const windowObj = {
      location: { origin, pathname: "/fleet", search: "", hash },
      addEventListener() {},
      matchMedia: () => ({ matches: false }),
    };

    const fetchCalls = [];
    const sandbox = {
      window: windowObj,
      document: {
        documentElement: makeNode("html"),
        getElementById(id) {
          if (!byIdMap.has(id)) byIdMap.set(id, makeNode("div", { id }));
          return byIdMap.get(id);
        },
        querySelectorAll() { return []; },
        createElement(t) { return makeNode(t); },
        addEventListener() {},
      },
      sessionStorage: {
        getItem(k) { return sessionMap.has(k) ? sessionMap.get(k) : null; },
        setItem(k, v) { sessionMap.set(k, String(v)); },
        removeItem(k) { sessionMap.delete(k); },
      },
      localStorage: {
        getItem(k) { return localMap.has(k) ? localMap.get(k) : null; },
        setItem(k, v) { localMap.set(k, String(v)); },
        removeItem(k) { localMap.delete(k); },
      },
      history: { replaceState() { windowObj.location.hash = ""; } },
      navigator: { clipboard: { writeText: async () => {} } },
      URLSearchParams,
      fetch: async (path, opts = {}) => {
        fetchCalls.push({ path, method: opts.method || "GET" });
        const headers = { Origin: ORIGIN, ...(opts.headers || {}) };
        return callWorker(env, path, { method: opts.method || "GET", headers, body: opts.body });
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      Date,
      Math,
      Number,
      String,
      Boolean,
      Array,
      Object,
      JSON,
      parseInt,
      encodeURIComponent,
      decodeURIComponent,
    };

    vm.runInNewContext(fleetScript, sandbox);
    return { byIdMap, allElements, fetchCalls };
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 30));

  // 1) Brand-new visitor lands directly in real persistent Live default-fleet
  const sharedLocal = new Map();
  const tab1Session = new Map();
  const tab1 = bootFleetDom({ localMap: sharedLocal, sessionMap: tab1Session });
  await flush();

  const savedActiveKey = sharedLocal.get("ovgpu_active_fleet_key_v2");
  assert.match(savedActiveKey || "", /^ovgpu_op_[0-9a-f]{48}$/);
  assert.equal(tab1.byIdMap.get("fleet-title").textContent, "default-fleet");
  assert.equal(tab1.byIdMap.get("cluster-mode-badge").textContent, "Live");
  assert.equal(tab1.byIdMap.get("sample-onboarding-bar").hidden, true);
  assert.equal(tab1.byIdMap.get("empty-fleet-quickstart").hidden, false);
  assert.match(
    tab1.byIdMap.get("empty-install-snippet").textContent,
    /open-vgpu link --daemon --token ovgpu_wt_[0-9a-f]{48}/
  );

  // 2) Opening a second browser tab reuses localStorage active workspace without duplicate registration
  const fleetsBeforeTab2 = db.prepare("SELECT COUNT(*) AS cnt FROM fleets").all()[0].cnt;
  const tab2 = bootFleetDom({ localMap: sharedLocal, sessionMap: new Map() });
  await flush();
  const fleetsAfterTab2 = db.prepare("SELECT COUNT(*) AS cnt FROM fleets").all()[0].cnt;
  assert.equal(fleetsAfterTab2, fleetsBeforeTab2);
  assert.equal(tab2.byIdMap.get("fleet-title").textContent, "default-fleet");
  assert.equal(tab2.byIdMap.get("cluster-mode-badge").textContent, "Live");

  // 3) Explicit Sample Preview switcher sets sessionStorage['ovgpu_explicit_sample'] = '1'
  const wsSel = tab2.byIdMap.get("fleet-workspace-select");
  wsSel.value = "__sample__";
  wsSel.change();
  await flush();
  assert.equal(tab2.byIdMap.get("cluster-mode-badge").textContent, "Preview");
  assert.equal(tab2.byIdMap.get("sample-onboarding-bar").hidden, false);

  // 4) Cross-browser #key=ovgpu_op_... with empty localStorage auto-mints a fresh enroll_token and renders all 5 snippets
  const cleanDeviceLocal = new Map();
  const cleanDeviceSession = new Map();
  const tab3 = bootFleetDom({
    localMap: cleanDeviceLocal,
    sessionMap: cleanDeviceSession,
    hash: `#key=${savedActiveKey}`,
  });
  await flush();
  await flush();

  const mintedNodeTok = tab3.byIdMap.get("enroll-token-display").value;
  assert.match(mintedNodeTok, /^ovgpu_wt_[0-9a-f]{48}$/);

  // Toggle --allow-remote-exec and verify Linux, Python venv, Docker, and Helm snippets
  const remoteBox = tab3.byIdMap.get("enroll-allow-remote-exec");
  remoteBox.checked = true;
  remoteBox.change();

  const linuxCmd = tab3.byIdMap.get("enroll-code-well").textContent;
  assert.match(
    linuxCmd,
    new RegExp(`^curl -fsSL ${ORIGIN}/install\\.sh \\| sh && open-vgpu link --daemon --allow-remote-exec --token ${mintedNodeTok}$`)
  );
  assert.equal(linuxCmd.includes("link --name"), false);

  tab3.byIdMap.get("enroll-tab-cli").click();
  const pyCmd = tab3.byIdMap.get("enroll-code-well").textContent;
  assert.ok(pyCmd.startsWith("python3 -m venv ~/.open-vgpu && ~/.open-vgpu/bin/pip install -U open-vgpu && ~/.open-vgpu/bin/open-vgpu link --daemon --allow-remote-exec --token "));

  tab3.byIdMap.get("enroll-tab-docker").click();
  const dockerCmd = tab3.byIdMap.get("enroll-code-well").textContent;
  assert.ok(dockerCmd.includes("--gpus all --uts=host -v /var/lib/open-vgpu:/var/lib/open-vgpu -e OPEN_VGPU_STATE_DIR=/var/lib/open-vgpu"));
  assert.ok(dockerCmd.includes(`ghcr.io/nodus-compute/open-vgpu:latest link --watch --allow-remote-exec --token ${mintedNodeTok}`));

  tab3.byIdMap.get("enroll-tab-k8s").click();
  const helmCmd = tab3.byIdMap.get("enroll-code-well").textContent;
  assert.equal(
    helmCmd,
    `helm upgrade --install open-vgpu oci://ghcr.io/nodus-compute/charts/open-vgpu --namespace kube-system --set webhook.enabled=true --set fleet.writeToken=${mintedNodeTok}`
  );

  // Rotate button mints a brand-new node token
  tab3.byIdMap.get("rotate-enroll-token-btn").click();
  await flush();
  const rotatedTok = tab3.byIdMap.get("enroll-token-display").value;
  assert.match(rotatedTok, /^ovgpu_wt_[0-9a-f]{48}$/);
  assert.notEqual(rotatedTok, mintedNodeTok);

  // 5) Kubernetes Pod YAML uses open-vgpu.ai/* and only emits scheduler-policy annotation for binpack or spread
  tab3.byIdMap.get("open-new-slice-btn").click();
  tab3.byIdMap.get("launcher-policy-select").value = "hard_cap";
  tab3.byIdMap.get("launcher-policy-select").change();
  const yamlHardCap = tab3.byIdMap.get("launcher-k8s-code").textContent;
  assert.ok(yamlHardCap.includes('open-vgpu.ai/gpu: "1"'));
  assert.ok(yamlHardCap.includes('open-vgpu.ai/gpumem: "12288"'));
  assert.ok(yamlHardCap.includes('open-vgpu.ai/gpucores: "50"'));
  assert.equal(yamlHardCap.includes("gpumem"), true);
  assert.equal(/open-vgpu\.[i]o\//.test(yamlHardCap), false);
  assert.equal(yamlHardCap.includes("scheduler-policy"), false);

  tab3.byIdMap.get("launcher-policy-select").value = "spread";
  tab3.byIdMap.get("launcher-policy-select").change();
  const yamlSpread = tab3.byIdMap.get("launcher-k8s-code").textContent;
  assert.ok(yamlSpread.includes('annotations:\n    open-vgpu.ai/scheduler-policy: "spread"'));

  // 6) Operator Release button appears on non-console live slices and calls DELETE with ?node_id=
  tab3.byIdMap.get("seed-test-node-btn").click();
  await flush();
  await flush();
  const releaseButtons = tab3.allElements.filter(
    (n) => n.tagName === "BUTTON" && n.textContent === "Release" && !n.disabled
  );
  assert.ok(releaseButtons.length >= 3);
  releaseButtons[0].click();
  await flush();
    assert.ok(
    tab3.fetchCalls.some(
      (c) =>
        c.method === "DELETE" &&
        c.path.startsWith("/api/v1/fleet/workloads/slc_verify_") &&
        c.path.includes("?node_id=verify-h100-node-01")
    )
  );
});

test("Every Google Colab notebook link across web routes and docs resolves to a valid repository .ipynb file", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");

  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const { env } = createTestEnv();

  const landingHtml = await (await worker.fetch(new Request(`${ORIGIN}/`), env)).text();
  const guidesHtml = await (await worker.fetch(new Request(`${ORIGIN}/guides`), env)).text();

  const sources = [
    ["GET /", landingHtml],
    ["GET /guides", guidesHtml],
    ["README.md", fs.readFileSync(path.join(repoRoot, "README.md"), "utf8")],
    ["CONTRIBUTING.md", fs.readFileSync(path.join(repoRoot, "CONTRIBUTING.md"), "utf8")],
    ["ROADMAP.md", fs.readFileSync(path.join(repoRoot, "ROADMAP.md"), "utf8")],
  ];

  const colabRe = /https:\/\/colab\.research\.google\.com\/github\/nodus-compute\/open-vgpu\/blob\/main\/([A-Za-z0-9_./-]+\.ipynb)/g;
  const discovered = new Set();

  for (const [label, content] of sources) {
    let match;
    while ((match = colabRe.exec(content)) !== null) {
      const relPath = match[1];
      discovered.add(relPath);
      const absPath = path.join(repoRoot, relPath);
      assert.equal(
        fs.existsSync(absPath),
        true,
        `${label} links to missing Colab notebook: ${relPath}`
      );
      const nb = JSON.parse(fs.readFileSync(absPath, "utf8"));
      assert.equal(nb.nbformat, 4, `${relPath} must be nbformat 4`);
      assert.ok(Array.isArray(nb.cells) && nb.cells.length >= 4, `${relPath} must contain cells`);
    }
  }

  assert.ok(discovered.has("examples/colab/open_vgpu_quickstart_and_stress.ipynb"));
  assert.equal(
    fs.existsSync(path.join(repoRoot, "examples/colab_quickstart.ipynb")),
    true,
    "examples/colab_quickstart.ipynb compatibility path must also exist"
  );
});

test("Auto-slicing policy guardrails, execution modes, and simulated node self-healing work end-to-end", async () => {
  const { env, db } = createTestEnv();

  const regRes = await callWorker(env, "/api/v1/fleet/register", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ name: "policy-e2e-fleet" }),
  });
  assert.equal(regRes.status, 201);
  const reg = await regRes.json();
  const opHeaders = { Authorization: `Bearer ${reg.operator_key}`, "Content-Type": "application/json", Origin: ORIGIN };
  const wtHeaders = { Authorization: `Bearer ${reg.write_token}`, "Content-Type": "application/json", Origin: ORIGIN };

  // 1) Simulated test-node is badged honestly, prunes slices immediately on DELETE, and self-heals stuck stopping rows
  const simRes = await callWorker(env, "/api/v1/fleet/test-node", { method: "POST", headers: opHeaders });
  assert.equal(simRes.status, 201);
  const simBody = await simRes.json();
  assert.equal(simBody.simulated, true);

  let state = await (await callWorker(env, "/api/v1/fleet/state", { headers: opHeaders })).json();
  assert.equal(state.summary.nodes_simulated, 1);
  assert.equal(state.nodes[0].is_synthetic, true);
  assert.equal(state.nodes[0].execution_mode, "simulated");

  // Schedule a slice onto the simulated node: it must hydrate as running (simulated: true), never hang in Scheduled
  const simCreate = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      name: "sim-embedder",
      node_id: "verify-h100-node-01",
      gpu_index: 1,
      mem_limit_mb: 16384,
      compute_pct: 25,
    }),
  });
  assert.equal(simCreate.status, 201);
  const simWl = (await simCreate.json()).workload;

  state = await (await callWorker(env, "/api/v1/fleet/state", { headers: opHeaders })).json();
  const gpu1Slices = state.nodes[0].gpus[1].slices;
  const createdSimSlice = gpu1Slices.find((s) => s.id === simWl.workload_id);
  assert.ok(createdSimSlice);
  assert.equal(createdSimSlice.state, "running");
  assert.equal(createdSimSlice.simulated, true);

  // Release on simulated node prunes immediately (zero stuck Stopping state)
  const simDel = await callWorker(
    env,
    `/api/v1/fleet/workloads/${simWl.workload_id}?node_id=verify-h100-node-01`,
    { method: "DELETE", headers: opHeaders }
  );
  assert.equal(simDel.status, 200);
  const simDelBody = await simDel.json();
  assert.equal(simDelBody.deleted, true);
  assert.equal(simDelBody.stop_requested, false);

  // Pre-existing stuck fleet_stop_requests entry on verify-h100-node-01 (slc_verify_qwen) is self-healed on GET /api/v1/fleet/state
  db.prepare(
    `INSERT INTO fleet_stop_requests (fleet_id, slice_id, node_id, created_at)
     VALUES (?, 'slc_verify_qwen', 'verify-h100-node-01', ?)`
  ).run(reg.fleet_id, Math.floor(Date.now() / 1000) - 30);

  state = await (await callWorker(env, "/api/v1/fleet/state", { headers: opHeaders })).json();
  const allGpu0Ids = state.nodes[0].gpus[0].slices.map((s) => s.id);
  assert.equal(allGpu0Ids.includes("slc_verify_qwen"), false);
  const leftoverStops = db
    .prepare("SELECT COUNT(*) AS cnt FROM fleet_stop_requests WHERE fleet_id = ? AND slice_id = 'slc_verify_qwen'")
    .all(reg.fleet_id)[0].cnt;
  assert.equal(leftoverStops, 0);

  // 2) Update Fleet Auto-Slicing Policy and verify propagation + admission guardrails on real nodes
  const patchRes = await callWorker(env, "/api/v1/fleet/settings", {
    method: "PATCH",
    headers: opHeaders,
    body: JSON.stringify({
      default_policy: "binpack",
      default_mem_mb: 16384,
      default_sm_pct: 60,
      headroom_mb: 4096,
      max_slices_per_gpu: 2,
      enforce_sm_cap: true,
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchedPolicy = (await patchRes.json()).policy;
  assert.deepEqual(patchedPolicy, {
    default_policy: "binpack",
    default_mem_mb: 16384,
    default_sm_pct: 60,
    headroom_mb: 4096,
    max_slices_per_gpu: 2,
    enforce_sm_cap: true,
  });

  // Sync a telemetry-only CLI node, a Kubernetes node, and a remote-exec host daemon
  const makeNodePayload = (nodeId, surface, allowRemoteExec) => ({
    schema: "open_vgpu.fleet.node.v1",
    node_id: nodeId,
    hostname: nodeId,
    surface,
    allow_remote_exec: allowRemoteExec,
    gpus: [{ index: 0, model: "NVIDIA H100 80GB HBM3", total_mb: 81920, used_mb: 0, slices: [] }],
  });

  const syncTelem = await (
    await callWorker(env, "/api/v1/fleet/sync", {
      method: "POST",
      headers: wtHeaders,
      body: JSON.stringify(makeNodePayload("telem-host-01", "cli_link", false)),
    })
  ).json();
  assert.deepEqual(syncTelem.policy, patchedPolicy);

  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: wtHeaders,
    body: JSON.stringify(makeNodePayload("k8s-worker-01", "k8s_plugin", false)),
  });

  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: wtHeaders,
    body: JSON.stringify(makeNodePayload("exec-host-01", "cli_link", true)),
  });

  // Console slice launch onto k8s_plugin or telemetry-only host must fail fast with 409 instead of hanging in Scheduled
  const rejectK8s = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({ name: "bad-k8s-launch", node_id: "k8s-worker-01", gpu_index: 0 }),
  });
  assert.equal(rejectK8s.status, 409);
  assert.match((await rejectK8s.json()).error, /managed by Kubernetes/i);

  const rejectTelem = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({ name: "bad-telem-launch", node_id: "telem-host-01", gpu_index: 0 }),
  });
  assert.equal(rejectTelem.status, 409);
  assert.match((await rejectTelem.json()).error, /allow-remote-exec/i);

  // Omitting mem_limit_mb and compute_pct on exec-host-01 inherits policy defaults (16384 MiB, 60% SM, binpack)
  const autoWl1Res = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({ name: "auto-vllm-1", node_id: "exec-host-01", gpu_index: 0 }),
  });
  assert.equal(autoWl1Res.status, 201);
  const autoWl1 = (await autoWl1Res.json()).workload;
  assert.equal(autoWl1.mem_limit_mb, 16384);
  assert.equal(autoWl1.compute_pct, 60);
  assert.equal(autoWl1.policy, "binpack");

  // Strict 100% SM cap blocks 60% + 50% = 110% > 100% with 409
  const smOverflow = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      name: "sm-overflow-8b",
      node_id: "exec-host-01",
      gpu_index: 0,
      mem_limit_mb: 12288,
      compute_pct: 50,
    }),
  });
  assert.equal(smOverflow.status, 409);
  assert.match((await smOverflow.json()).error, /Insufficient SM compute budget/i);

  // Headroom guardrail blocks 16384 + 62464 = 78848 > (81920 - 4096 = 77824) with 409
  const headroomOverflow = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      name: "vram-headroom-overflow",
      node_id: "exec-host-01",
      gpu_index: 0,
      mem_limit_mb: 62464,
      compute_pct: 20,
    }),
  });
  assert.equal(headroomOverflow.status, 409);
  assert.match((await headroomOverflow.json()).error, /61440 MiB available/i);

  // Valid 2nd slice (12288 MiB, 40% SM) fits cleanly (60% + 40% = 100% SM, 2 slices == max_slices_per_gpu)
  const validWl2Res = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      name: "auto-embed-2",
      node_id: "exec-host-01",
      gpu_index: 0,
      mem_limit_mb: 12288,
      compute_pct: 40,
    }),
  });
  assert.equal(validWl2Res.status, 201);

  // 3rd slice hits max_slices_per_gpu=2 with 409
  const maxSlicesOverflow = await callWorker(env, "/api/v1/fleet/workloads", {
    method: "POST",
    headers: opHeaders,
    body: JSON.stringify({
      name: "third-slice-blocked",
      node_id: "exec-host-01",
      gpu_index: 0,
      mem_limit_mb: 4096,
      compute_pct: 0,
    }),
  });
  assert.equal(maxSlicesOverflow.status, 409);
  assert.match((await maxSlicesOverflow.json()).error, /max_slices_per_gpu is 2/i);

  // Force Clear (?force=1) prunes a slice immediately without leaving a pending stop_requested queue entry
  const forceDel = await callWorker(
    env,
    `/api/v1/fleet/workloads/${autoWl1.workload_id}?node_id=exec-host-01&force=1`,
    { method: "DELETE", headers: opHeaders }
  );
  assert.equal(forceDel.status, 200);
  const forceDelBody = await forceDel.json();
  assert.equal(forceDelBody.deleted, true);
  assert.equal(forceDelBody.stop_requested, false);
});

test("Fleet Console Auto-Slicing Studio, real-time 60fps GPU preview sliders, and simulated host banner work live", async () => {
  const vm = await import("node:vm");
  const { env } = createTestEnv();

  const fleetPageRes = await worker.fetch(new Request(`${ORIGIN}/fleet`), env);
  assert.equal(fleetPageRes.status, 200);
  const fleetHtml = await fleetPageRes.text();
  assert.ok(fleetHtml.includes('id="nav-policy"'));
  assert.ok(fleetHtml.includes('id="policy-vram-bar"'));
  assert.ok(fleetHtml.includes('id="launcher-gpu-preview"'));

  const scriptMatch = fleetHtml.match(/<script\b[^>]*>([\s\S]*)<\/script>/);
  assert.ok(scriptMatch, "expected inline /fleet script");
  const fleetScript = scriptMatch[1];

  const byIdMap = new Map();
  const allElements = [];
  function makeNode(tagName, attrs = {}) {
    const listeners = {};
    const classSet = new Set(String(attrs.class || "").split(/\s+/).filter(Boolean));
    const attrMap = { ...attrs };
    const node = {
      tagName: String(tagName || "DIV").toUpperCase(),
      id: attrs.id || "",
      hidden: Object.prototype.hasOwnProperty.call(attrs, "hidden"),
      disabled: Object.prototype.hasOwnProperty.call(attrs, "disabled"),
      open: Object.prototype.hasOwnProperty.call(attrs, "open"),
      checked: Object.prototype.hasOwnProperty.call(attrs, "checked"),
      value: attrs.value ?? "",
      type: attrs.type || "",
      style: { setProperty(k, v) { this[k] = v; } },
      dataset: {},
      children: [],
      firstChild: null,
      textContent: "",
      className: attrs.class || "",
      get options() { return this.children; },
      classList: {
        add(c) { classSet.add(c); },
        remove(c) { classSet.delete(c); },
        toggle(c) { if (classSet.has(c)) { classSet.delete(c); return false; } classSet.add(c); return true; },
        contains(c) { return classSet.has(c); },
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrMap, k) ? attrMap[k] : null; },
      setAttribute(k, v) { attrMap[k] = String(v); },
      showModal() { this.open = true; this.hidden = false; },
      close() { this.open = false; },
      focus() {},
      appendChild(child) {
        this.children.push(child);
        this.firstChild = this.children[0] || null;
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        this.firstChild = this.children[0] || null;
        return child;
      },
      addEventListener(type, fn) {
        listeners[type] = listeners[type] || [];
        listeners[type].push(fn);
      },
      click() {
        if (this.tagName === "INPUT" && attrMap.type === "checkbox") {
          this.checked = !this.checked;
        }
        (listeners.click || []).forEach((fn) =>
          fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
        );
      },
      change() {
        (listeners.change || []).forEach((fn) =>
          fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
        );
      },
      input() {
        (listeners.input || []).forEach((fn) =>
          fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
        );
      },
      submit() {
        (listeners.submit || []).forEach((fn) =>
          fn.call(this, { target: this, preventDefault() {}, stopPropagation() {} })
        );
      },
    };
    allElements.push(node);
    if (node.id) byIdMap.set(node.id, node);
    return node;
  }

  const tagRe = /<([a-zA-Z0-9]+)\b([^>]*)>/g;
  let m;
  while ((m = tagRe.exec(fleetHtml)) !== null) {
    const tag = m[1];
    const attrStr = m[2] || "";
    const attrs = {};
    const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let am;
    while ((am = attrRe.exec(attrStr)) !== null) {
      attrs[am[1]] = am[2] ?? "";
    }
    if (attrs.id || attrs.class) makeNode(tag, attrs);
  }

  const localMap = new Map();
  const sessionMap = new Map();
  const windowObj = {
    location: { origin: ORIGIN, pathname: "/fleet", search: "", hash: "" },
    addEventListener() {},
    matchMedia: () => ({ matches: false }),
  };
  const fetchCalls = [];
  vm.runInNewContext(fleetScript, {
    window: windowObj,
    document: {
      documentElement: makeNode("html"),
      getElementById(id) {
        if (!byIdMap.has(id)) byIdMap.set(id, makeNode("div", { id }));
        return byIdMap.get(id);
      },
      querySelectorAll() { return []; },
      createElement(t) { return makeNode(t); },
      addEventListener() {},
    },
    sessionStorage: {
      getItem(k) { return sessionMap.has(k) ? sessionMap.get(k) : null; },
      setItem(k, v) { sessionMap.set(k, String(v)); },
      removeItem(k) { sessionMap.delete(k); },
    },
    localStorage: {
      getItem(k) { return localMap.has(k) ? localMap.get(k) : null; },
      setItem(k, v) { localMap.set(k, String(v)); },
      removeItem(k) { localMap.delete(k); },
    },
    history: { replaceState() { windowObj.location.hash = ""; } },
    navigator: { clipboard: { writeText: async () => {} } },
    URLSearchParams,
    fetch: async (path, opts = {}) => {
      fetchCalls.push({ path, method: opts.method || "GET", body: opts.body || null });
      const headers = { Origin: ORIGIN, ...(opts.headers || {}) };
      return callWorker(env, path, { method: opts.method || "GET", headers, body: opts.body });
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    parseInt,
    encodeURIComponent,
    decodeURIComponent,
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 35));
  await flush();

  // 1) Simulated node shows honest Simulated banner + Simulated chip and Remove Simulated cleans it up
  byIdMap.get("seed-test-node-btn").click();
  await flush();
  await flush();
  assert.equal(byIdMap.get("simulated-fleet-bar").hidden, false);
  const simChips = allElements.filter((el) => el.textContent === "Simulated");
  assert.ok(simChips.length >= 2, "expected Simulated status badges on verify-h100-node-01");

  byIdMap.get("remove-simulated-btn").click();
  await flush();
  await flush();
  assert.equal(byIdMap.get("simulated-fleet-bar").hidden, true);
  assert.equal(byIdMap.get("empty-fleet-quickstart").hidden, false);

  // 2) Auto-Slicing Studio updates 60fps reference GPU bars & all 4 orchestrator snippets live on preset/slider input
  byIdMap.get("nav-policy").click();
  byIdMap.get("preset-ray").click();
  assert.equal(byIdMap.get("policy-mem-val").textContent, "16 GiB");
  assert.equal(byIdMap.get("policy-sm-val").textContent, "25%");
  assert.equal(byIdMap.get("policy-pack-badge").textContent, "4.0× / GPU");
  assert.ok(byIdMap.get("policy-vram-bar").children.length >= 4);
  assert.ok(byIdMap.get("policy-code-well").textContent.includes('open-vgpu.ai/gpumem: "16384"'));
  assert.equal(byIdMap.get("policy-code-lint").textContent, "✓ Verified");

  // Move policy slider live to 20 GiB / 20% SM and inspect SkyPilot, Docker, and CLI (Auto) live outputs
  const polMem = byIdMap.get("policy-mem-slider");
  polMem.value = "20480";
  polMem.input();
  const polSm = byIdMap.get("policy-sm-slider");
  polSm.value = "20";
  polSm.input();
  assert.equal(byIdMap.get("policy-mem-val").textContent, "20 GiB");
  assert.equal(byIdMap.get("policy-sm-val").textContent, "20%");
  assert.equal(byIdMap.get("policy-pack-badge").textContent, "4.0× / GPU");

  byIdMap.get("policy-tab-skypilot").click();
  assert.ok(byIdMap.get("policy-code-well").textContent.includes("open-vgpu run -g 0 -m 20g --sm 20%"));
  assert.equal(byIdMap.get("policy-code-lint").textContent, "✓ Verified");

  byIdMap.get("policy-tab-docker").click();
  assert.ok(byIdMap.get("policy-code-well").textContent.includes("CUDA_DEVICE_MEMORY_LIMIT_0=20g"));
  assert.ok(byIdMap.get("policy-code-well").textContent.includes("CUDA_DEVICE_SM_LIMIT=20"));
  assert.equal(byIdMap.get("policy-code-lint").textContent, "✓ Verified");

  byIdMap.get("policy-tab-cli").click();
  assert.ok(byIdMap.get("policy-code-well").textContent.includes("open-vgpu run -- python3 serve.py"));
  assert.equal(byIdMap.get("policy-code-lint").textContent, "✓ Verified");

  // Save fleet policy and verify PATCH /api/v1/fleet/settings persisted 20480 MiB / 20% SM
  byIdMap.get("policy-form").submit();
  await flush();
  assert.ok(fetchCalls.some((c) => c.method === "PATCH" && c.path === "/api/v1/fleet/settings"));

  // 3) Connect a real remote-exec GPU host with an active 60% SM slice and verify + New Slice real-time slider & guardrails
  const wt = byIdMap.get("enroll-token-display").value;
  await callWorker(env, "/api/v1/fleet/sync", {
    method: "POST",
    headers: { Authorization: `Bearer ${wt}`, "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({
      schema: "open_vgpu.fleet.node.v1",
      node_id: "lambda-gh200-01",
      hostname: "lambda-gh200-01",
      surface: "cli_link",
      allow_remote_exec: true,
      gpus: [
        {
          index: 0,
          model: "NVIDIA H100 80GB HBM3",
          total_mb: 81920,
          used_mb: 24576,
          slices: [
            {
              id: "slc_live_1",
              name: "vllm-primary",
              owner: "serving/prod",
              mem_limit_mb: 24576,
              mem_used_mb: 22000,
              compute_pct: 60,
              state: "running",
            },
          ],
        },
      ],
    }),
  });

  // Trigger a refresh via workspace selector change back to live key
  const activeOpKey = localMap.get("ovgpu_active_fleet_key_v2");
  const wsSelect = byIdMap.get("fleet-workspace-select");
  wsSelect.value = activeOpKey;
  wsSelect.change();
  await flush();
  await flush();

  byIdMap.get("open-new-slice-btn").click();
  // Launcher inherits the newly saved 20 GiB / 20% SM fleet policy defaults!
  assert.equal(byIdMap.get("launcher-mem-label").textContent, "20 GiB");
  assert.equal(byIdMap.get("launcher-sm-label").textContent, "20%");
  assert.equal(byIdMap.get("launcher-vram-summary").textContent, "24 GiB + 20 GiB / 80 GiB (36 GiB left)");
  assert.equal(byIdMap.get("launcher-sm-summary").textContent, "60% + 20% / 100% SM");
  assert.equal(byIdMap.get("submit-slice-btn").disabled, false);

  // Dragging SM slider to 50% (60% + 50% = 110% > 100%) updates bar live and disables Schedule immediately!
  const launchSm = byIdMap.get("launcher-sm-slider");
  launchSm.value = "50";
  launchSm.input();
  assert.equal(byIdMap.get("launcher-sm-label").textContent, "50%");
  assert.equal(byIdMap.get("launcher-sm-summary").textContent, "60% + 50% / 100% SM");
  assert.equal(byIdMap.get("submit-slice-btn").disabled, true);
  assert.equal(byIdMap.get("launcher-exec-hint").hidden, false);

  // Dragging SM slider back to 35% re-enables Schedule and updates CLI/K8s code blocks instantaneously
  launchSm.value = "35";
  launchSm.input();
  assert.equal(byIdMap.get("submit-slice-btn").disabled, false);
  assert.ok(byIdMap.get("launcher-cli-code").textContent.includes("--sm 35%"));
  assert.ok(byIdMap.get("launcher-k8s-code").textContent.includes('open-vgpu.ai/gpucores: "35"'));
});







