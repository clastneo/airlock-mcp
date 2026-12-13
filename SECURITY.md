# Security Model

**Airlock MCP** is designed as a **Zero-RCE (Remote Code Execution) bidirectional data airlock** between cloud AI apps (such as the Gemini App) and local coding agents (such as T3 Code, Antigravity, Claude Code, or Codex).

## Core Security Guarantees

1. **Zero Remote Code Execution (Zero-RCE)**
   - The Airlock Hub container only stores and serves structured data (directions, artifacts, messages, tasks, results, and event cursors) in an isolated SQLite database (`./data/hub.sqlite`).
   - It exposes no shell execution, filesystem browsing, or host-process APIs.
   - The container runs as a non-root `node` user with `no-new-privileges:true` and only mounts `./data:/data`.

2. **Double-Locked Local API (`/api/local/*`, including SSE `/api/local/events`)**
   - **Network & Tunnel layer**: `cloudflared/config.yml` explicitly routes `^/api/local` to `http_status:403`.
   - **Application layer**: `hub/src/server.mjs` rejects any `/api/local/*` request (including `GET /api/local/events` SSE and `POST /api/local/sync`) carrying Cloudflare proxy headers (`cf-ray` or `cf-connecting-ip`) with `403`, and requires a timing-safe `X-Worker-Secret` (or `Bearer`) match.
   - **Host port binding**: Docker binds `127.0.0.1:8787:8787` so the local API and SSE stream are never exposed on LAN interfaces.

3. **Optional Outbound Webhook Privacy (`NOTIFY_WEBHOOK_URL`)**
   - Disabled by default (zero outbound HTTP calls from the Hub when `NOTIFY_WEBHOOK_URL` is unset).
   - When enabled, only short event metadata/summaries (up to ~180–400 chars, never full artifacts or direction bodies) are sent over a 5-second fire-and-forget request.

4. **Hardened OAuth 2.1 + PKCE (`S256`)**
   - Dynamic Client Registration (`/oauth/register`) is disabled (`403`).
   - Only pre-configured `OAUTH_CLIENT_ID` and `OAUTH_CLIENT_SECRET` are accepted.
   - `redirect_uri` is strictly allowlisted to HTTPS domains in `ALLOWED_REDIRECT_DOMAINS` (defaults to `googleusercontent.com,google.com`; localhost redirect is disabled by default unless `ALLOW_LOCALHOST_REDIRECT=true`).
   - Consent approval requires `OWNER_PASSWORD` and enforces a **5-strike brute-force lockout** (15 minutes) persisted in SQLite.
   - Refresh tokens rotate on every use; access tokens expire in 24 hours.

5. **Local File Upload Guardrails (`local-mcp`)**
   - Local file reads/writes only happen when explicitly invoked locally by the user's coding agent via stdio MCP.
   - `airlock_upload_file` refuses common secret filenames (`.env`, `.env.*`, `.dev.vars`, `id_rsa`, `id_ed25519`, `credentials.json`) and key/cert extensions (`.pem`, `.key`, `.p12`, `.pfx`, `.kdbx`).
   - `local-mcp/watch.py` is display/JSON-output only and never executes remote commands.

6. **Physical Kill Switch**
   - Running `docker compose down` (or `.\down.ps1` / `./down.sh`) immediately shuts down both the Hub and `cloudflared`, cutting all external HTTPS access.

## Operational Checklist

- Never commit `.env`, `local-mcp/.env`, `cloudflared/*.json`, `cloudflared/config.yml`, or `data/hub.sqlite*`.
- Rotate `OAUTH_CLIENT_SECRET`, `OWNER_PASSWORD`, and `WORKER_SECRET` immediately if you suspect exposure.
- Keep `ALLOW_LOCALHOST_REDIRECT` unset or `false` in production.
