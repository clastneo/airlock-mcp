import http from "node:http";
import { timingSafeEqualStr } from "./crypto.mjs";
import { HubDatabase } from "./db.mjs";
import { EventBroadcaster, notifyWebhook } from "./events.mjs";
import { handleMcpPost } from "./mcp.mjs";
import {
  getAuthorizationServerMetadata,
  getProtectedResourceMetadata,
  handleOAuthAuthorizeGet,
  handleOAuthAuthorizePost,
  handleOAuthToken,
} from "./oauth.mjs";

const PORT = Number(process.env.PORT || 8787);
const DB_PATH = process.env.DB_PATH || "./data/hub.sqlite";
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");

function parseCsvList(val, fallback = []) {
  const raw = val === undefined || String(val).trim() === "" ? fallback.join(",") : String(val);
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

const CFG = {
  oauthClientId: process.env.OAUTH_CLIENT_ID || "",
  oauthClientSecret: process.env.OAUTH_CLIENT_SECRET || "",
  ownerPassword: process.env.OWNER_PASSWORD || "",
  workerSecret: process.env.WORKER_SECRET || "",
  allowLocalhostRedirect: process.env.ALLOW_LOCALHOST_REDIRECT === "true",
  allowedRedirectDomains: parseCsvList(process.env.ALLOWED_REDIRECT_DOMAINS, [
    "googleusercontent.com",
    "google.com",
  ]),
  webhookUrl: (process.env.NOTIFY_WEBHOOK_URL || "").trim(),
  webhookFormat: (process.env.NOTIFY_WEBHOOK_FORMAT || "auto").trim(),
  webhookToken: (process.env.NOTIFY_WEBHOOK_TOKEN || "").trim(),
  webhookActors: new Set(parseCsvList(process.env.NOTIFY_WEBHOOK_ACTORS, ["local"])),
  webhookEvents: new Set(
    parseCsvList(process.env.NOTIFY_WEBHOOK_EVENTS, [
      "result.pushed",
      "message.posted",
      "direction.updated",
      "task.updated",
    ]),
  ),
};

if (!CFG.oauthClientId || !CFG.oauthClientSecret || !CFG.ownerPassword || !CFG.workerSecret) {
  console.error(
    "[fatal] Required env vars missing: OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, OWNER_PASSWORD, WORKER_SECRET",
  );
  process.exit(1);
}

const broadcaster = new EventBroadcaster();
const db = new HubDatabase(DB_PATH, {
  onEvent(event) {
    broadcaster.broadcast(event);
    notifyWebhook(event, CFG);
  },
});

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, X-Worker-Secret",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
};

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB (supports 20MB artifacts + JSON overhead)

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Payload too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = data === null ? "" : JSON.stringify(data);
  res.writeHead(status, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function getOrigin(req) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers.host || `127.0.0.1:${PORT}`;
  return `${proto}://${host}`;
}

function isFromCloudflareTunnel(req) {
  return Boolean(req.headers["cf-ray"] || req.headers["cf-connecting-ip"]);
}

function verifyLocalAuth(req) {
  const headerSecret = req.headers["x-worker-secret"];
  if (typeof headerSecret === "string" && timingSafeEqualStr(headerSecret, CFG.workerSecret)) {
    return true;
  }
  const auth = req.headers.authorization || "";
  if (auth.startsWith("Bearer ") && timingSafeEqualStr(auth.slice(7).trim(), CFG.workerSecret)) {
    return true;
  }
  return false;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    const origin = getOrigin(req);
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    console.log(`[http] ${req.method} ${pathname} accept=${req.headers.accept || "-"}`);

    // Health check
    if (pathname === "/" || pathname === "/health") {
      sendJson(res, 200, {
        service: "airlock-mcp",
        mode: "zero-rce-docker-airlock",
        status: "ok",
        mcp_endpoint: `${origin}/mcp`,
      });
      return;
    }

    // OAuth 2.1 Discovery
    if (
      pathname === "/.well-known/oauth-protected-resource" ||
      pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      sendJson(res, 200, getProtectedResourceMetadata(origin));
      return;
    }
    if (
      pathname === "/.well-known/oauth-authorization-server" ||
      pathname === "/.well-known/openid-configuration"
    ) {
      sendJson(res, 200, getAuthorizationServerMetadata(origin));
      return;
    }

    // Dynamic Client Registration disabled
    if (pathname === "/oauth/register") {
      sendJson(res, 403, {
        error: "registration_not_supported",
        error_description: "Use pre-configured OAUTH_CLIENT_ID and OAUTH_CLIENT_SECRET.",
      });
      return;
    }

    // OAuth 2.1 Authorize
    if (pathname === "/oauth/authorize") {
      if (req.method === "GET") {
        const out = handleOAuthAuthorizeGet(url, CFG, db);
        res.writeHead(out.status, {
          "Content-Type": out.contentType,
          "Cache-Control": "no-store",
        });
        res.end(out.body);
        return;
      }
      if (req.method === "POST") {
        const raw = await readBody(req);
        const out = handleOAuthAuthorizePost(raw, CFG, db);
        if (out.status === 302) {
          res.writeHead(302, { Location: out.location, "Cache-Control": "no-store" });
          res.end();
          return;
        }
        res.writeHead(out.status, {
          "Content-Type": out.contentType,
          "Cache-Control": "no-store",
        });
        res.end(out.body);
        return;
      }
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }

    // OAuth 2.1 Token
    if (pathname === "/oauth/token") {
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }
      const raw = await readBody(req);
      const out = handleOAuthToken(
        raw,
        req.headers["content-type"],
        req.headers.authorization,
        CFG,
        db,
      );
      sendJson(res, out.status, out.json, { Pragma: "no-cache" });
      return;
    }

    // Remote MCP Streamable HTTP (e.g. Gemini App)
    if (pathname === "/mcp") {
      const auth = req.headers.authorization || "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
      if (!token || !db.verifyAccessToken(token)) {
        sendJson(
          res,
          401,
          { error: "unauthorized", error_description: "Valid OAuth Bearer token required" },
          {
            "WWW-Authenticate": `Bearer realm="airlock-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          },
        );
        return;
      }

      if (req.method === "DELETE") {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { ...CORS_HEADERS, Allow: "POST, DELETE, OPTIONS" });
        res.end("Method Not Allowed");
        return;
      }

      const raw = await readBody(req);
      try {
        const parsed = JSON.parse(raw);
        const methods = Array.isArray(parsed)
          ? parsed.map((p) => p?.method).join(",")
          : `${parsed?.method || "?"}${parsed?.params?.protocolVersion ? ` v=${parsed.params.protocolVersion}` : ""}${parsed?.params?.name ? ` tool=${parsed.params.name}` : ""}`;
        console.log(`[mcp] rpc=${methods}`);
      } catch {}
      const out = handleMcpPost(raw, db);
      if (out.status === 202) {
        res.writeHead(202, { ...CORS_HEADERS, ...out.headers });
        res.end();
        return;
      }
      sendJson(res, out.status, out.json, out.headers);
      return;
    }

    // Local Agent API (Localhost ONLY - blocked over Cloudflare Tunnel!)
    if (pathname.startsWith("/api/local/")) {
      if (isFromCloudflareTunnel(req)) {
        sendJson(res, 403, { error: "Forbidden: /api/local/* is localhost-only" });
        return;
      }
      if (!verifyLocalAuth(req)) {
        sendJson(res, 403, { error: "Forbidden: invalid X-Worker-Secret" });
        return;
      }

      if (pathname === "/api/local/status" && req.method === "GET") {
        sendJson(res, 200, db.getStatus());
        return;
      }
      if (pathname === "/api/local/sync" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}");
        const out = db.syncEvents({
          consumer: body.consumer || "",
          since_seq: body.since_seq ?? null,
          reader: body.reader || "local",
          only_other_actor: body.only_other_actor !== false,
          limit: body.limit ?? 30,
          advance_cursor: body.advance_cursor === true,
        });
        sendJson(res, 200, out);
        return;
      }
      if (pathname === "/api/local/events" && req.method === "GET") {
        const sinceRaw = url.searchParams.get("since_seq") ?? req.headers["last-event-id"] ?? "";
        const sinceSeq = sinceRaw !== "" ? Math.max(0, Math.floor(Number(sinceRaw) || 0)) : null;
        res.writeHead(200, {
          ...CORS_HEADERS,
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        res.write(
          `event: ready\ndata: ${JSON.stringify({ latest_seq: db.getLatestEventSeq() })}\n\n`,
        );
        if (sinceSeq !== null) {
          const missed = db.listEventsSince(sinceSeq, { limit: 100 });
          for (const ev of missed) {
            res.write(`id: ${ev.seq}\nevent: ${ev.kind}\ndata: ${JSON.stringify(ev)}\n\n`);
          }
        }
        broadcaster.addClient(res);
        return;
      }
      if (pathname === "/api/local/directions") {
        if (req.method === "GET") {
          sendJson(res, 200, { directions: db.listDirections() });
          return;
        }
        if (req.method === "POST") {
          const body = JSON.parse(await readBody(req));
          const doc = db.upsertDirection({
            slug: body.slug,
            title: body.title,
            content: body.content,
            updated_by: body.updated_by || "local",
          });
          sendJson(res, 200, { direction: doc });
          return;
        }
      }
      if (pathname.startsWith("/api/local/directions/") && req.method === "GET") {
        const slug = decodeURIComponent(pathname.slice("/api/local/directions/".length));
        const doc = db.getDirection(slug);
        if (!doc) return sendJson(res, 404, { error: "Direction not found" });
        sendJson(res, 200, { direction: doc });
        return;
      }
      if (pathname === "/api/local/artifacts") {
        if (req.method === "GET") {
          const tag = url.searchParams.get("tag") || "";
          sendJson(res, 200, { artifacts: db.listArtifacts(tag) });
          return;
        }
        if (req.method === "POST") {
          const body = JSON.parse(await readBody(req));
          const saved = db.putArtifact({
            key: body.key,
            title: body.title,
            content_type: body.content_type,
            content: body.content,
            tags: body.tags,
            created_by: body.created_by || "local",
          });
          sendJson(res, 200, { artifact: saved });
          return;
        }
      }
      if (pathname.startsWith("/api/local/artifacts/")) {
        const key = decodeURIComponent(pathname.slice("/api/local/artifacts/".length));
        if (req.method === "GET") {
          const art = db.getArtifact(key);
          if (!art) return sendJson(res, 404, { error: "Artifact not found" });
          const full = url.searchParams.get("full") === "true";
          if (full) {
            sendJson(res, 200, { artifact: art });
            return;
          }
          const totalChars = art.content.length;
          const offset = Math.max(0, Number(url.searchParams.get("offset") || 0));
          const maxChars = Math.max(1000, Math.min(200_000, Number(url.searchParams.get("max_chars") || 40_000)));
          const slice = art.content.slice(offset, offset + maxChars);
          const nextOffset = offset + slice.length;
          sendJson(res, 200, {
            artifact: { ...art, content: slice },
            pagination: {
              offset,
              returned_chars: slice.length,
              total_chars: totalChars,
              has_more: nextOffset < totalChars,
              next_offset: nextOffset < totalChars ? nextOffset : null,
            },
          });
          return;
        }
        if (req.method === "DELETE") {
          sendJson(res, 200, db.deleteArtifact(key, "local"));
          return;
        }
      }
      if (pathname === "/api/local/messages" && req.method === "POST") {
        const body = JSON.parse(await readBody(req));
        const msg = db.postMessage({
          topic: body.topic,
          sender: body.sender || "local",
          content: body.content,
          artifact_keys: body.artifact_keys,
        });
        sendJson(res, 200, { message: msg });
        return;
      }
      if (pathname === "/api/local/messages/pull" && req.method === "POST") {
        const body = JSON.parse(await readBody(req));
        const messages = db.pullMessages({
          reader: body.reader || "local",
          topic: body.topic || "",
          only_unread: body.only_unread !== false,
          limit: body.limit ?? 20,
          mark_read: body.mark_read !== false,
        });
        sendJson(res, 200, { messages });
        return;
      }
      if (pathname === "/api/local/tasks" && req.method === "GET") {
        const status = url.searchParams.get("status") || "";
        const limit = Number(url.searchParams.get("limit") || 20);
        sendJson(res, 200, { tasks: db.listTasks(status, limit) });
        return;
      }
      if (pathname.startsWith("/api/local/tasks/") && req.method === "PATCH") {
        const id = decodeURIComponent(pathname.slice("/api/local/tasks/".length));
        const body = JSON.parse(await readBody(req));
        const updated = db.updateTaskStatus(id, body.status, "local");
        if (!updated) return sendJson(res, 404, { error: "Task not found" });
        sendJson(res, 200, { task: updated });
        return;
      }
      if (pathname === "/api/local/results" && req.method === "POST") {
        const body = JSON.parse(await readBody(req));
        const saved = db.pushResult(body);
        sendJson(res, 200, { result: saved });
        return;
      }
      if (pathname === "/api/local/results/pull" && req.method === "POST") {
        const body = JSON.parse(await readBody(req));
        const results = db.pullResults(body);
        sendJson(res, 200, { results });
        return;
      }
    }

    sendJson(res, 404, { error: "Not Found" });
  } catch (err) {
    const code = err?.statusCode || 500;
    sendJson(res, code, { error: err?.message || "Internal Server Error" });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[airlock-hub] Zero-RCE Docker Airlock listening on :${PORT} (db=${DB_PATH})`);
});
