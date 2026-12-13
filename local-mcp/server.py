"""Local stdio MCP server for Airlock MCP to exchange directions, artifacts/files,
discussion messages, tasks, and execution results with remote AI clients (e.g. Gemini App)
via the isolated local Docker Airlock Hub.

Security model:
- Localhost-only HTTP calls to the isolated Docker Hub (http://127.0.0.1:8787/api/local/*).
- Zero inbound ports exposed from local MCP, zero WebSockets, zero remote code execution.
- Local file upload/download happens ONLY when explicitly invoked by the local coding agent.
"""

from __future__ import annotations

import json
import mimetypes
import os
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from dotenv import load_dotenv
from mcp.server.mcpserver import MCPServer

load_dotenv(Path(__file__).with_name(".env"))

mcp = MCPServer("airlock-mcp")

BLOCKED_FILENAMES = {
    ".env",
    ".env.local",
    ".env.production",
    ".dev.vars",
    "id_rsa",
    "id_ed25519",
    "credentials.json",
}
BLOCKED_EXTENSIONS = {".pem", ".key", ".p12", ".pfx", ".kdbx"}


def _config() -> tuple[str, str]:
    hub_url = os.getenv("HUB_URL", "").strip().rstrip("/")
    secret = os.getenv("WORKER_SECRET", "").strip()
    if not hub_url or not secret:
        raise RuntimeError(
            "HUB_URL and WORKER_SECRET must be set (via environment variables or local-mcp/.env)."
        )
    return hub_url, secret


async def _api(
    method: str,
    path: str,
    *,
    params: dict[str, Any] | None = None,
    json_body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    hub_url, secret = _config()
    async with httpx.AsyncClient(timeout=60.0) as client:
        res = await client.request(
            method,
            f"{hub_url}{path}",
            headers={"X-Worker-Secret": secret, "Content-Type": "application/json"},
            params=params,
            json=json_body,
        )
        res.raise_for_status()
        return res.json()


def _pretty(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2)


def _check_safe_upload_path(path: Path) -> None:
    name_lower = path.name.lower()
    if name_lower in BLOCKED_FILENAMES or name_lower.startswith(".env."):
        raise PermissionError(f"Refusing to upload sensitive file: {path.name}")
    if path.suffix.lower() in BLOCKED_EXTENSIONS:
        raise PermissionError(f"Refusing to upload sensitive key/cert file: {path.name}")


# --- Status & Incremental Sync ---
@mcp.tool()
async def airlock_status() -> str:
    """Check Airlock hub summary: shared directions, artifacts, open tasks, unread results, unread messages, and latest_event_seq."""
    return _pretty(await _api("GET", "/api/local/status"))


@mcp.tool()
async def airlock_sync(
    consumer: str = "",
    since_seq: int | None = None,
    only_other_actor: bool = True,
    limit: int = 30,
    advance_cursor: bool = False,
) -> str:
    """Fetch incremental hub events since a sequence number or named consumer cursor (e.g. 'local-watcher').

    Advancing a named consumer cursor never clears unread message flags.
    """
    payload: dict[str, Any] = {
        "consumer": consumer,
        "reader": "local",
        "only_other_actor": only_other_actor,
        "limit": limit,
        "advance_cursor": advance_cursor,
    }
    if since_seq is not None:
        payload["since_seq"] = since_seq
    return _pretty(await _api("POST", "/api/local/sync", json_body=payload))


# --- Directions (Bidirectional) ---
@mcp.tool()
async def airlock_list_directions() -> str:
    """List all shared direction/spec documents created remotely or updated locally."""
    data = await _api("GET", "/api/local/directions")
    docs = data.get("directions", [])
    summary = [
        {
            "slug": d["slug"],
            "title": d["title"],
            "version": d["version"],
            "updated_by": d["updated_by"],
            "updated_at": d["updated_at"],
            "chars": len(d.get("content", "")),
        }
        for d in docs
    ]
    return _pretty({"count": len(summary), "directions": summary})


@mcp.tool()
async def airlock_get_direction(slug: str) -> str:
    """Read the full markdown content of a shared direction document by slug."""
    return _pretty(await _api("GET", f"/api/local/directions/{quote(slug, safe='')}"))


@mcp.tool()
async def airlock_update_direction(slug: str, title: str, content: str) -> str:
    """Create or update a shared direction document from the local agent so the remote AI can review the latest spec."""
    return _pretty(
        await _api(
            "POST",
            "/api/local/directions",
            json_body={
                "slug": slug,
                "title": title,
                "content": content,
                "updated_by": "local",
            },
        )
    )


# --- Bidirectional Artifacts / File Data Transfer ---
@mcp.tool()
async def airlock_list_artifacts(tag: str = "") -> str:
    """List all shared data artifacts (JSON, CSV, Markdown, code) uploaded by either side."""
    params = {"tag": tag} if tag.strip() else None
    return _pretty(await _api("GET", "/api/local/artifacts", params=params))


@mcp.tool()
async def airlock_get_artifact(key: str, offset: int = 0, max_chars: int = 40000) -> str:
    """Fetch a shared artifact from Airlock. Supports chunked reading via offset/max_chars."""
    return _pretty(
        await _api(
            "GET",
            f"/api/local/artifacts/{quote(key, safe='')}",
            params={"offset": offset, "max_chars": max_chars},
        )
    )


@mcp.tool()
async def airlock_put_artifact(
    key: str,
    content: str,
    title: str = "",
    content_type: str = "text/plain",
    tags_csv: str = "",
) -> str:
    """Upload text/JSON/CSV/Markdown data directly from the local agent to Airlock."""
    tags = [t.strip() for t in tags_csv.split(",") if t.strip()]
    return _pretty(
        await _api(
            "POST",
            "/api/local/artifacts",
            json_body={
                "key": key,
                "title": title or key,
                "content_type": content_type,
                "content": content,
                "tags": tags,
                "created_by": "local",
            },
        )
    )


@mcp.tool()
async def airlock_upload_file(
    local_path: str,
    key: str = "",
    title: str = "",
    tags_csv: str = "",
) -> str:
    """Read a local UTF-8 file (CSV, JSON, Markdown, code, report) and upload it as an artifact to Airlock.

    Refuses sensitive files (.env, .pem, .key, credentials.json, etc.).
    """
    p = Path(local_path).expanduser().resolve()
    if not p.is_file():
        raise FileNotFoundError(f"File not found: {p}")
    _check_safe_upload_path(p)

    content = p.read_text(encoding="utf-8", errors="replace")
    mime, _ = mimetypes.guess_type(str(p))
    content_type = mime or "text/plain"
    artifact_key = key.strip() or p.name
    tags = [t.strip() for t in tags_csv.split(",") if t.strip()]

    return _pretty(
        await _api(
            "POST",
            "/api/local/artifacts",
            json_body={
                "key": artifact_key,
                "title": title or p.name,
                "content_type": content_type,
                "content": content,
                "tags": tags,
                "created_by": "local",
            },
        )
    )


@mcp.tool()
async def airlock_download_artifact(key: str, dest_path: str) -> str:
    """Download a shared artifact in full from Airlock and save it to a local file path."""
    data = await _api(
        "GET",
        f"/api/local/artifacts/{quote(key, safe='')}",
        params={"full": "true"},
    )
    artifact = data["artifact"]
    target = Path(dest_path).expanduser().resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(str(artifact.get("content", "")), encoding="utf-8")
    return _pretty(
        {
            "saved": True,
            "key": artifact["key"],
            "dest_path": str(target),
            "size_bytes": target.stat().st_size,
        }
    )


@mcp.tool()
async def airlock_delete_artifact(key: str) -> str:
    """Delete an artifact from Airlock by key."""
    return _pretty(await _api("DELETE", f"/api/local/artifacts/{quote(key, safe='')}"))


# --- Bidirectional Discussion Messages ---
@mcp.tool()
async def airlock_post_message(
    content: str,
    topic: str = "general",
    artifact_keys_csv: str = "",
) -> str:
    """Send a discussion message, status note, or question from the local agent to the remote client."""
    keys = [k.strip() for k in artifact_keys_csv.split(",") if k.strip()]
    return _pretty(
        await _api(
            "POST",
            "/api/local/messages",
            json_body={
                "topic": topic or "general",
                "sender": "local",
                "content": content,
                "artifact_keys": keys,
            },
        )
    )


@mcp.tool()
async def airlock_pull_messages(
    topic: str = "",
    only_unread: bool = True,
    limit: int = 20,
    mark_read: bool = True,
) -> str:
    """Pull messages/feedback sent from the remote client (or full topic thread when only_unread=False)."""
    return _pretty(
        await _api(
            "POST",
            "/api/local/messages/pull",
            json_body={
                "reader": "local",
                "topic": topic,
                "only_unread": only_unread,
                "limit": limit,
                "mark_read": mark_read,
            },
        )
    )


# --- Tasks & Execution Results ---
@mcp.tool()
async def airlock_list_tasks(status: str = "open", limit: int = 20) -> str:
    """List task briefs created remotely. Use status='open', 'in_progress', 'done', or '' for all."""
    params: dict[str, Any] = {"limit": limit}
    if status:
        params["status"] = status
    return _pretty(await _api("GET", "/api/local/tasks", params=params))


@mcp.tool()
async def airlock_update_task_status(task_id: str, status: str) -> str:
    """Update a task brief's status ('open', 'in_progress', 'done', or 'cancelled')."""
    return _pretty(
        await _api(
            "PATCH",
            f"/api/local/tasks/{quote(task_id, safe='')}",
            json_body={"status": status},
        )
    )


@mcp.tool()
async def airlock_push_result(
    title: str,
    summary: str,
    data_json: str = "",
    task_id: str = "",
    direction_slug: str = "",
    status: str = "done",
) -> str:
    """Push local execution results/data to Airlock so you can review and discuss them in your remote AI app."""
    parsed_data: Any = None
    if data_json.strip():
        try:
            parsed_data = json.loads(data_json)
        except json.JSONDecodeError:
            parsed_data = {"raw": data_json}

    payload: dict[str, Any] = {
        "title": title,
        "summary": summary,
        "status": status,
    }
    if parsed_data is not None:
        payload["data"] = parsed_data
    if task_id.strip():
        payload["task_id"] = task_id.strip()
    if direction_slug.strip():
        payload["direction_slug"] = direction_slug.strip()

    return _pretty(await _api("POST", "/api/local/results", json_body=payload))


if __name__ == "__main__":
    mcp.run(transport="stdio")
