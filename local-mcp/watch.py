"""Lightweight local SSE watcher for real-time Remote -> Local push events in Airlock MCP.

Connects ONLY to the localhost Docker Hub (`http://127.0.0.1:8787/api/local/events`).
Does not execute remote commands (Zero-RCE): it displays push events locally or emits JSON lines
that your own local workflow/notifications can consume.

Usage:
    uv --directory local-mcp run watch.py
    uv --directory local-mcp run watch.py --all --bell
    uv --directory local-mcp run watch.py --cursor-file .watch-cursor --json
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).with_name(".env"))


def _load_cursor(cursor_file: Path | None) -> int | None:
    if not cursor_file or not cursor_file.is_file():
        return None
    try:
        return max(0, int(cursor_file.read_text(encoding="utf-8").strip()))
    except ValueError:
        return None


def _save_cursor(cursor_file: Path | None, seq: int) -> None:
    if not cursor_file:
        return
    cursor_file.parent.mkdir(parents=True, exist_ok=True)
    cursor_file.write_text(str(seq), encoding="utf-8")


def _format_event(ev: dict) -> str:
    seq = ev.get("seq", "?")
    actor = ev.get("actor", "?")
    kind = ev.get("kind", "event")
    title = ev.get("title") or ev.get("ref_id") or ""
    summary = ev.get("summary") or ""
    ts = ev.get("created_at", "")
    tail = f" — {summary}" if summary else ""
    return f"[{ts}] #{seq} ({actor}) {kind}: {title}{tail}"


def watch(
    *,
    hub_url: str,
    secret: str,
    show_all: bool,
    as_json: bool,
    bell: bool,
    since_seq: int | None,
    cursor_file: Path | None,
) -> None:
    last_seq = since_seq if since_seq is not None else _load_cursor(cursor_file)
    backoff = 1.0

    print(
        f"[airlock-watch] Connecting to {hub_url}/api/local/events "
        f"(filter={'all' if show_all else 'remote'}, since_seq={last_seq})",
        file=sys.stderr,
        flush=True,
    )

    while True:
        headers = {
            "X-Worker-Secret": secret,
            "Accept": "text/event-stream",
        }
        params: dict[str, str] = {}
        if last_seq is not None:
            headers["Last-Event-ID"] = str(last_seq)
            params["since_seq"] = str(last_seq)

        try:
            with httpx.Client(timeout=None) as client:
                with client.stream(
                    "GET",
                    f"{hub_url}/api/local/events",
                    headers=headers,
                    params=params,
                ) as res:
                    res.raise_for_status()
                    backoff = 1.0
                    event_name = "message"
                    data_lines: list[str] = []

                    for raw_line in res.iter_lines():
                        line = raw_line.rstrip("\r\n")
                        if not line:
                            if data_lines:
                                raw_data = "\n".join(data_lines)
                                data_lines = []
                                try:
                                    payload = json.loads(raw_data)
                                except json.JSONDecodeError:
                                    event_name = "message"
                                    continue

                                if event_name == "ready":
                                    if last_seq is None and "latest_seq" in payload:
                                        last_seq = int(payload["latest_seq"])
                                        _save_cursor(cursor_file, last_seq)
                                    print(
                                        f"[airlock-watch] Connected (latest_seq={payload.get('latest_seq', 0)})",
                                        file=sys.stderr,
                                        flush=True,
                                    )
                                else:
                                    seq = payload.get("seq")
                                    if isinstance(seq, int):
                                        last_seq = seq
                                        _save_cursor(cursor_file, seq)
                                    if show_all or payload.get("actor") == "remote":
                                        if as_json:
                                            print(json.dumps(payload, ensure_ascii=False), flush=True)
                                        else:
                                            print(_format_event(payload), flush=True)
                                        if bell:
                                            print("\a", end="", file=sys.stderr, flush=True)
                            event_name = "message"
                            continue

                        if line.startswith(":"):
                            continue
                        if line.startswith("event:"):
                            event_name = line[6:].strip()
                        elif line.startswith("data:"):
                            data_lines.append(line[5:].lstrip())
        except KeyboardInterrupt:
            print("\n[airlock-watch] Stopped.", file=sys.stderr)
            return
        except Exception as exc:
            print(
                f"[airlock-watch] Disconnected ({exc}). Reconnecting in {backoff:.0f}s...",
                file=sys.stderr,
                flush=True,
            )
            time.sleep(backoff)
            backoff = min(backoff * 2.0, 15.0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Watch Airlock MCP push events via local SSE.")
    parser.add_argument("--all", action="store_true", help="Show both remote and local events (default: remote only).")
    parser.add_argument("--json", action="store_true", help="Emit raw JSON lines to stdout.")
    parser.add_argument("--bell", action="store_true", help="Ring terminal bell on matching events.")
    parser.add_argument("--since-seq", type=int, default=None, help="Replay events after this sequence number.")
    parser.add_argument("--cursor-file", type=Path, default=None, help="Persist last seen seq to a local file.")
    args = parser.parse_args()

    hub_url = os.getenv("HUB_URL", "http://127.0.0.1:8787").strip().rstrip("/")
    secret = os.getenv("WORKER_SECRET", "").strip()
    if not secret:
        print("[airlock-watch] WORKER_SECRET must be set in environment or local-mcp/.env.", file=sys.stderr)
        sys.exit(1)

    watch(
        hub_url=hub_url,
        secret=secret,
        show_all=args.all,
        as_json=args.json,
        bell=args.bell,
        since_seq=args.since_seq,
        cursor_file=args.cursor_file,
    )


if __name__ == "__main__":
    main()
