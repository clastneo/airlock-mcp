import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HUB_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = process.env.E2E_ROOT_DIR || path.resolve(HUB_DIR, "..");

const PORT = Number(process.env.E2E_PORT || 18788);
const EXTERNAL_BASE = process.env.E2E_BASE_URL || "";
const BASE = EXTERNAL_BASE || `http://127.0.0.1:${PORT}`;
const PUBLIC_BASE_URL = (process.env.E2E_PUBLIC_BASE_URL || "https://mcp.example.com").replace(/\/+$/, "");
const CLIENT_ID = process.env.E2E_CLIENT_ID || "airlock-mcp-client";
const CLIENT_SECRET = process.env.E2E_CLIENT_SECRET || "e2e-client-secret";
const OWNER_PASSWORD = process.env.E2E_OWNER_PASSWORD || "e2e-owner-pass";
const WORKER_SECRET = process.env.E2E_WORKER_SECRET || "e2e-worker-secret";

function b64url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function waitForHealth(baseUrl, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Hub server did not become healthy within ${timeoutMs}ms at ${baseUrl}`);
}

async function waitForCondition(fn, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("Condition timed out");
}

function startMockWebhookServer() {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      try {
        received.push({ headers: req.headers, body: JSON.parse(raw) });
      } catch {
        received.push({ headers: req.headers, body: raw });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/webhook`,
        received,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

async function remoteMcpCall(token, method, params = {}, id = 1) {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return {
    status: res.status,
    headers: res.headers,
    body: res.status === 202 ? null : await res.json(),
  };
}

function createStdioMcpClient(cwd, env) {
  const proc = spawn("uv", ["run", "server.py"], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let buffer = "";
  let nextId = 1;
  const pending = new Map();

  proc.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });

  const stderrChunks = [];
  proc.stderr.on("data", (c) => stderrChunks.push(c.toString("utf8")));

  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`stdio MCP timeout on ${method}; stderr: ${stderrChunks.join("")}`)),
          30000,
        );
        pending.set(id, {
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
        proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    },
    notify(method, params = {}) {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
    },
    close() {
      proc.kill();
    },
  };
}

function connectSse(baseUrl, secret) {
  const events = [];
  let ready = false;
  const controller = new AbortController();

  const readyPromise = (async () => {
    const res = await fetch(`${baseUrl}/api/local/events`, {
      headers: {
        "X-Worker-Secret": secret,
        Accept: "text/event-stream",
      },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let eventName = "message";
    let dataLines = [];

    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, idx).replace(/\r$/, "");
            buf = buf.slice(idx + 1);
            if (!line) {
              if (dataLines.length > 0) {
                const parsed = JSON.parse(dataLines.join("\n"));
                if (eventName === "ready") {
                  ready = true;
                } else {
                  events.push({ event: eventName, data: parsed });
                }
                dataLines = [];
              }
              eventName = "message";
              continue;
            }
            if (line.startsWith(":")) continue;
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          }
        }
      } catch {}
    })();

    await waitForCondition(() => ready, 5000);
  })();

  return {
    ready: readyPromise,
    events,
    close: () => controller.abort(),
  };
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "airlock-mcp-e2e-"));
  let serverProc = null;
  let webhookServer = null;

  try {
    if (!EXTERNAL_BASE) {
      webhookServer = await startMockWebhookServer();
      serverProc = spawn(process.execPath, [path.join(HUB_DIR, "src", "server.mjs")], {
        cwd: HUB_DIR,
        env: {
          ...process.env,
          PORT: String(PORT),
          DB_PATH: path.join(tmpDir, "e2e-hub.sqlite"),
          PUBLIC_BASE_URL,
          OAUTH_CLIENT_ID: CLIENT_ID,
          OAUTH_CLIENT_SECRET: CLIENT_SECRET,
          OWNER_PASSWORD,
          WORKER_SECRET,
          NOTIFY_WEBHOOK_URL: webhookServer.url,
          NOTIFY_WEBHOOK_FORMAT: "generic",
          NOTIFY_WEBHOOK_ACTORS: "local",
          NOTIFY_WEBHOOK_EVENTS: "result.pushed",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      await waitForHealth(BASE);
    }

    console.log("1. Airlock Health & Security Checks (including SSE CF-header block)...");
    const health = await (await fetch(`${BASE}/health`)).json();
    assert.equal(health.service, "airlock-mcp");
    assert.equal(health.status, "ok");
    assert.equal(health.mode, "zero-rce-docker-airlock");
    assert.equal(health.mcp_endpoint, `${PUBLIC_BASE_URL}/mcp`);

    for (const p of ["/api/local/status", "/api/local/events"]) {
      const cfBlocked = await fetch(`${BASE}${p}`, {
        headers: {
          "X-Worker-Secret": WORKER_SECRET,
          "CF-Ray": "fake-cf-ray-header",
        },
      });
      assert.equal(cfBlocked.status, 403, `${p} must block Cloudflare tunnel requests`);
    }

    assert.equal((await fetch(`${BASE}/oauth/register`, { method: "POST" })).status, 403);
    const evilAuth = await fetch(
      `${BASE}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(CLIENT_ID)}&redirect_uri=https://evil.example.com/cb`,
    );
    assert.equal(evilAuth.status, 400);

    console.log("2. OAuth 2.1 + PKCE S256 (Google redirect + >1500-char state)...");
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
    const longState = "st_" + "s".repeat(1500);
    const redirectUri = "https://oauth-redirect.googleusercontent.com/r/airlock-mcp-e2e";

    const okPost = await fetch(`${BASE}/oauth/authorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: redirectUri,
        state: longState,
        scope: "mcp:tools",
        code_challenge: challenge,
        code_challenge_method: "S256",
        password: OWNER_PASSWORD,
        decision: "approve",
      }),
      redirect: "manual",
    });
    assert.equal(okPost.status, 302);
    const loc = new URL(okPost.headers.get("location"));
    assert.equal(loc.searchParams.get("state"), longState);
    const code = loc.searchParams.get("code");

    const tokenRes = await fetch(`${BASE}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code_verifier: verifier,
      }),
    });
    assert.equal(tokenRes.status, 200);
    const accessToken = (await tokenRes.json()).access_token;

    console.log("3. Bidirectional Remote MCP <-> Airlock Hub <-> Local MCP + SSE + Webhook + Cursor Sync...");
    const toolsList = await remoteMcpCall(accessToken, "tools/list", {}, 1);
    assert.equal(toolsList.body.result.tools.length, 15);

    const sse = connectSse(BASE, WORKER_SECRET);
    await sse.ready;

    try {
      await remoteMcpCall(
        accessToken,
        "tools/call",
        {
          name: "put_artifact",
          arguments: {
            key: "plans/v1.json",
            title: "초기 방향 JSON",
            content_type: "application/json",
            content: JSON.stringify({ step: "collect-data" }),
          },
        },
        2,
      );

      await remoteMcpCall(
        accessToken,
        "tools/call",
        {
          name: "post_message",
          arguments: {
            topic: "sync-test",
            content: "Remote client pushed a live SSE event.",
          },
        },
        3,
      );

      await waitForCondition(() =>
        sse.events.some((e) => e.event === "message.posted" && e.data.actor === "remote"),
      );

      const localMcp = createStdioMcpClient(path.join(ROOT_DIR, "local-mcp"), {
        HUB_URL: BASE,
        WORKER_SECRET,
      });
      try {
        await localMcp.request("initialize", {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "airlock-mcp-e2e", version: "1.0" },
        });
        localMcp.notify("notifications/initialized");

        const localSync = await localMcp.request("tools/call", {
          name: "airlock_sync",
          arguments: {
            consumer: "local-watcher",
            only_other_actor: true,
            advance_cursor: true,
          },
        });
        assert.notEqual(localSync.result.isError, true);
        const localSyncData = JSON.parse(localSync.result.content[0].text);
        assert.ok(localSyncData.count >= 2, "Local sync must see remote artifact & message pushes");
        assert.equal(localSyncData.cursor.advanced, true);

        const dlPath = path.join(tmpDir, "v1.json");
        const dlRes = await localMcp.request("tools/call", {
          name: "airlock_download_artifact",
          arguments: { key: "plans/v1.json", dest_path: dlPath },
        });
        assert.notEqual(dlRes.result.isError, true);
        assert.equal(JSON.parse(fs.readFileSync(dlPath, "utf8")).step, "collect-data");

        const reportPath = path.join(tmpDir, "summary.md");
        fs.writeFileSync(reportPath, "# 로컬 실행 완료\n\n모든 지표 정상 수집.\n", "utf8");
        const upRes = await localMcp.request("tools/call", {
          name: "airlock_upload_file",
          arguments: { local_path: reportPath, key: "reports/summary.md" },
        });
        assert.notEqual(upRes.result.isError, true);

        const pushRes = await localMcp.request("tools/call", {
          name: "airlock_push_result",
          arguments: {
            title: "배치 검증 완료",
            summary: "정확도 99.2% 달성",
            data_json: JSON.stringify({ accuracy: 0.992 }),
          },
        });
        assert.notEqual(pushRes.result.isError, true);
      } finally {
        localMcp.close();
      }
    } finally {
      sse.close();
    }

    // Verify scheduled sync cursor does NOT steal main-chat unread_results_for_remote
    const schedSync1 = await remoteMcpCall(
      accessToken,
      "tools/call",
      {
        name: "hub_sync",
        arguments: {
          consumer: "remote-scheduled",
          only_other_actor: true,
          advance_cursor: true,
        },
      },
      4,
    );
    const schedData1 = JSON.parse(schedSync1.body.result.content[0].text);
    assert.ok(
      schedData1.events.some((e) => e.kind === "result.pushed" && e.actor === "local"),
      "Scheduled sync must see local result.pushed event",
    );
    assert.equal(
      schedData1.status.unread_results_for_remote,
      1,
      "Advancing scheduled consumer cursor must preserve main-chat unread_results_for_remote",
    );

    const schedSync2 = await remoteMcpCall(
      accessToken,
      "tools/call",
      {
        name: "hub_sync",
        arguments: {
          consumer: "remote-scheduled",
          only_other_actor: true,
          advance_cursor: true,
        },
      },
      5,
    );
    const schedData2 = JSON.parse(schedSync2.body.result.content[0].text);
    assert.equal(schedData2.count, 0, "Second scheduled sync must have 0 duplicate events");
    assert.equal(schedData2.status.unread_results_for_remote, 1);

    const pulled = await remoteMcpCall(
      accessToken,
      "tools/call",
      { name: "get_artifact", arguments: { key: "reports/summary.md" } },
      6,
    );
    const art = JSON.parse(pulled.body.result.content[0].text).artifact;
    assert.ok(art.content.includes("모든 지표 정상 수집."));

    if (webhookServer) {
      await waitForCondition(() => webhookServer.received.length >= 1, 5000);
      assert.equal(webhookServer.received.length, 1, "Only local result.pushed should fire webhook");
      assert.equal(webhookServer.received[0].body.service, "airlock-mcp");
      assert.equal(webhookServer.received[0].body.event.kind, "result.pushed");
      assert.equal(webhookServer.received[0].body.event.actor, "local");
    }

    console.log("4. Brute-force 5-strike lockout...");
    for (let i = 1; i <= 5; i++) {
      const r = await fetch(`${BASE}/oauth/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          redirect_uri: redirectUri,
          state: "bf",
          password: `bad-${i}`,
          decision: "approve",
        }),
        redirect: "manual",
      });
      assert.equal(r.status, i < 5 ? 401 : 429);
    }

    console.log("\nALL AIRLOCK-MCP ZERO-RCE BIDIRECTIONAL PULL & PUSH E2E TESTS PASSED!");
  } finally {
    if (serverProc) {
      await new Promise((resolve) => {
        if (serverProc.exitCode !== null || serverProc.killed) return resolve();
        serverProc.once("exit", resolve);
        serverProc.kill();
        setTimeout(resolve, 2000);
      });
    }
    if (webhookServer) {
      await webhookServer.close();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

run().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
