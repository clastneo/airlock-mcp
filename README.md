# Airlock MCP — Zero-RCE Bidirectional Data Airlock for Cloud AI ⇄ Local Coding Agents

> **English** | [한국어 (Korean)](./README.ko.md)

A **Docker-based Zero-RCE bidirectional pull & push data airlock** connecting cloud AI apps (such as the **Gemini App** or other Remote MCP clients) with local coding agents (**T3 Code / Antigravity / Claude Code / Codex**, etc.).

Exchange direction specs, task briefs, and datasets discussed in your cloud AI without ever exposing your local machine's shell or filesystem—then push execution results, artifacts, and messages back from your local agent for follow-up review.

- **Zero-RCE Airlock**: The Hub container only mounts `./data` (SQLite DB) with zero shell execution, host filesystem browsing, or remote command capabilities.
- **Zero Dependencies (Hub)**: Built strictly on Node.js 24 built-ins (`node:http`, `node:crypto`, `node:sqlite`) — zero external npm dependencies.
- **Bidirectional Pull & Push**:
  - **Shared Event Log + Isolated Consumer Cursors (`sync`)**: Monotonic `seq` event log and per-consumer cursors (`sync_cursors`) ensure scheduled polling never collides with or clears main-chat `unread` flags.
  - **Remote → Local Real-Time Push**: Localhost-only SSE stream (`GET 127.0.0.1:8787/api/local/events`) + lightweight watcher (`local-mcp/watch.py`).
  - **Local → User Instant Push Notifications**: Optional outbound webhook (`NOTIFY_WEBHOOK_URL` — auto-detects Discord, Slack, ntfy, or generic JSON) + Gemini Scheduled Actions integration.
- **Double-Locked Local API**: `/api/local/*` (including SSE) is blocked with `403` at **both** the Cloudflare Tunnel ingress layer and the Hub application layer.
- **Physical Kill Switch**: One-click ON/OFF (`up.ps1`/`down.ps1` or `up.sh`/`down.sh`) immediately cuts all external HTTPS access.
- **Cross-Platform & 100% Local Data Ownership**: Supports Windows, macOS, and Linux; all state lives exclusively in `./data/hub.sqlite`.

---

## Architecture

```text
 [Cloud AI App: Gemini Web / Mobile / Windows, etc.]
   │  ▲
   │  ├─ Pull / Scheduled Briefing: HTTPS https://<your-domain>/mcp (OAuth 2.1 + PKCE S256, hub_sync)
   │  └─ Push (Optional Instant Alert): Hub ──► NOTIFY_WEBHOOK_URL (Discord / Slack / ntfy / JSON)
   ▼  │
 [Cloudflare Tunnel]  (^/api/local blocked with 403 at tunnel ingress)
   ▼
 ┌──────── Docker Compose (One-Click ON / OFF Kill Switch) ─────────────┐
 │  1) cloudflared  ──►  hub:8787                                      │
 │  2) hub (Node 24 + built-in SQLite, ./data mount only, Zero-RCE)    │
 │     └─ events(seq) + sync_cursors + localhost SSE (/api/local/events)│
 └─────────────────────────────────────────────────────────────────────┘
   ▲  │
   │  ├─ Push (Real-Time Stream): http://127.0.0.1:8787/api/local/events (watch.py SSE)
   │  └─ Pull / Push (Tools):     http://127.0.0.1:8787/api/local/* (localhost only, 403 on CF headers)
   ▼  │
 [Local Coding Agent: T3 Code / AGY / Claude Code / Codex (local-mcp/server.py)]
```

See [SECURITY.md](./SECURITY.md) for the full threat model and hardening details.

---

## Repository Structure

```text
airlock-mcp/
├── hub/                          # Zero-RCE Docker Hub (Node 24, 0 external npm deps)
│   ├── Dockerfile
│   ├── package.json
│   ├── src/
│   │   ├── server.mjs            # HTTP router, OAuth / MCP / local API & SSE endpoints
│   │   ├── mcp.mjs               # Remote MCP Streamable HTTP server (15 tools)
│   │   ├── events.mjs            # Local SSE broadcaster + optional outbound webhook notifier
│   │   ├── oauth.mjs             # OAuth 2.1 + PKCE S256 + 5-strike lockout consent UI
│   │   ├── db.mjs                # Built-in SQLite schema (includes events & sync_cursors)
│   │   └── crypto.mjs            # Token, hash, and timing-safe comparison helpers
│   └── test/
│       └── e2e.mjs               # End-to-end security & bidirectional pull/push test suite
├── local-mcp/                    # Local stdio MCP server & SSE watcher (Python + uv)
│   ├── server.py                 # Local stdio MCP server (16 tools + secret-file upload guard)
│   ├── watch.py                  # Localhost-only real-time SSE watcher (Remote → Local push)
│   ├── pyproject.toml
│   ├── uv.lock
│   └── .env.example
├── cloudflared/
│   └── config.yml.example        # Double-lock ingress template
├── docker-compose.yml
├── .env.example
├── setup-cloudflare.ps1 / .sh    # One-time setup (secrets + Cloudflare Tunnel + DNS)
├── up.ps1 / down.ps1 / status.ps1
├── up.sh / down.sh / status.sh   # macOS / Linux one-click scripts
├── README.ko.md                  # Korean documentation
├── SECURITY.md
└── LICENSE
```

---

## Prerequisites

- **Docker Desktop** (or Docker Engine + Docker Compose v2)
- A **Cloudflare account** with a domain you own (`cloudflared` CLI)
- **Python 3.11+ & [uv](https://docs.astral.sh/uv/)** (for `local-mcp` and `watch.py`)
- *(Optional)* **Node.js 24+** (for running `npm test` directly on the host)

---

## Quick Start

### 1) Windows (PowerShell)

```powershell
# Install cloudflared if not installed
winget install --id Cloudflare.cloudflared -e

# 1) Generate random secrets + Cloudflare login + create tunnel + route DNS + write config.yml
.\setup-cloudflare.ps1 -Hostname mcp.yourdomain.com

# 2) Start Airlock Hub + Cloudflare Tunnel
.\up.ps1
```

Daily controls: `.\up.ps1` (ON) / `.\down.ps1` (OFF — cuts external access) / `.\status.ps1` (health check)

### 2) macOS / Linux (Bash)

```bash
# Install cloudflared (macOS example)
brew install cloudflared

# 1) Generate random secrets + Cloudflare login + create tunnel + route DNS + write config.yml
./setup-cloudflare.sh --hostname mcp.yourdomain.com

# 2) Start Airlock Hub + Cloudflare Tunnel
./up.sh
```

Daily controls: `./up.sh` (ON) / `./down.sh` (OFF — cuts external access) / `./status.sh` (health check)

> **Running without Cloudflare**: If you prefer Tailscale Funnel or your own reverse proxy (Caddy/Nginx), populate `.env` and `local-mcp/.env` and start only the Hub container (`127.0.0.1:8787`) with `docker compose up -d --build hub`. Make sure your reverse proxy blocks `/api/local/*` with `403`.

---

## Connecting Clients & Bidirectional Pull/Push

### 1) Gemini App (Remote MCP Connector)

1. In the Gemini App, open **Customize → Connectors → `+ Custom` → Additional settings**.
2. Enter the values printed by `setup-cloudflare` (or from `.env`):
   - **MCP Server URL**: `https://mcp.yourdomain.com/mcp`
   - **Client ID**: `OAUTH_CLIENT_ID` from `.env`
   - **Client Secret**: `OAUTH_CLIENT_SECRET` from `.env`
3. Click **Next** and approve using `OWNER_PASSWORD` from `.env` on the OAuth consent page.

*(To connect another Remote MCP client, add its official OAuth redirect domain suffix to `ALLOWED_REDIRECT_DOMAINS` in `.env`.)*

### 2) Local Coding Agent (T3 Code / Antigravity / Claude Code / Codex, etc.)

Register `local-mcp/server.py` as a stdio MCP server:

```json
{
  "mcpServers": {
    "airlock-mcp": {
      "command": "uv",
      "args": [
        "--directory",
        "/path/to/airlock-mcp/local-mcp",
        "run",
        "server.py"
      ]
    }
  }
}
```

### 3) Real-Time Local Push Watcher (`watch.py` — Remote → Local)

Subscribe to live events pushed by your cloud AI app directly in a local terminal:

```bash
# Watch only remote AI events with terminal bell alerts
uv --directory local-mcp run watch.py --bell

# Persist cursor to replay missed events on reconnect (JSONL output)
uv --directory local-mcp run watch.py --cursor-file .watch-cursor --json
```

### 4) Optional Instant Webhook Notifications (Local → Phone/PC)

Set `NOTIFY_WEBHOOK_URL` in `.env` to receive immediate push alerts whenever your local agent pushes results, messages, updated directions, or task status changes. (When unset, the Hub makes zero outbound HTTP requests.)

```env
NOTIFY_WEBHOOK_URL=https://discord.com/api/webhooks/...   # Auto-detects Discord / Slack / ntfy / Generic JSON
NOTIFY_WEBHOOK_FORMAT=auto                                # auto | discord | slack | ntfy | generic
NOTIFY_WEBHOOK_ACTORS=local                               # Default: notify on local agent pushes only
NOTIFY_WEBHOOK_EVENTS=result.pushed,message.posted,direction.updated,task.updated
```

### 5) Recommended Gemini Scheduled Actions Prompt

Because data sync between your local agent and Airlock Hub (SQLite) is already real-time, we recommend using Gemini Scheduled Actions lightly as a **2–4x/day checkpoint briefing**. Using a dedicated `consumer` cursor with `hub_sync` avoids duplicate alerts and **never clears main-chat `unread` flags**:

```text
Check Airlock MCP in read-only mode and summarize new updates.
1. Call hub_sync(consumer="remote-scheduled", only_other_actor=true, advance_cursor=true).
2. If events is empty, reply with a single line: "No new Airlock updates."
3. If there are new events, inspect details as needed with get_result or pull_messages(only_unread=true, mark_read=false) and summarize key metrics and decisions needed in at most 5 lines.
4. Never call write tools (create_task_brief, save_direction, post_message, put_artifact, delete_artifact), and always keep mark_read=false if calling pull_messages/pull_results.
```

---

## Tool Reference

### Remote AI Side — Streamable HTTP MCP (15 Tools)

| Category | Tools | Description |
| --- | --- | --- |
| Status & Sync | `hub_status`, `hub_sync` | Hub summary (including `latest_event_seq`) and cursor-based incremental event sync |
| Directions | `save_direction`, `list_directions`, `get_direction` | Versioned shared markdown specs/roadmaps |
| Artifacts | `put_artifact`, `list_artifacts`, `get_artifact`, `delete_artifact` | Transfer JSON/CSV/Markdown/code (up to 20 MB) with chunked pagination |
| Messages | `post_message`, `pull_messages` | Topic-scoped bidirectional discussion threads with read tracking |
| Tasks & Results | `create_task_brief`, `list_tasks`, `pull_results`, `get_result` | Queue local execution briefs and retrieve structured results |

### Local Agent Side — stdio MCP (16 Tools)

| Category | Tools | Description |
| --- | --- | --- |
| Status & Sync | `airlock_status`, `airlock_sync` | Hub summary and cursor-based incremental event sync |
| Directions | `airlock_list_directions`, `airlock_get_direction`, `airlock_update_direction` | List, read, and update shared direction docs |
| Artifacts & Files | `airlock_list_artifacts`, `airlock_get_artifact`, `airlock_put_artifact`, `airlock_upload_file`, `airlock_download_artifact`, `airlock_delete_artifact` | Artifact CRUD plus safe local UTF-8 file upload (blocks `.env`, `.pem`, `.key`, etc.) and download |
| Messages | `airlock_post_message`, `airlock_pull_messages` | Exchange topic-based messages with the remote AI |
| Tasks & Results | `airlock_list_tasks`, `airlock_update_task_status`, `airlock_push_result` | Manage task brief status and push execution results |

---

## Running E2E Tests

With Node.js 24+ and `uv` installed, run the self-contained end-to-end suite (spawns an isolated temporary SQLite DB and local mock webhook server):

```bash
cd hub
npm test
```

Verified behaviors:
1. `/health` check and `403` blocking of `/api/local/*` (including `/api/local/events` SSE) when `CF-Ray` headers are present
2. Disabled Dynamic Client Registration (`403`) and disallowed `redirect_uri` blocking (`400`)
3. OAuth 2.1 + PKCE `S256` token exchange with long (`1500+` char) `state`
4. Bidirectional Remote MCP `put_artifact` → local stdio `airlock_download_artifact` / `airlock_upload_file` → Remote MCP `get_artifact`
5. Isolated cursor sync (`hub_sync` / `airlock_sync`) preserving main-chat `unread_results_for_remote`
6. Real-time localhost SSE event streaming (`/api/local/events`)
7. Outbound webhook filtering and delivery (`NOTIFY_WEBHOOK_URL`)
8. 5-strike `OWNER_PASSWORD` brute-force lockout (`429`)

---

## License

[MIT](./LICENSE)
