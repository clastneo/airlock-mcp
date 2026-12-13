import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomId } from "./crypto.mjs";

const MAX_AUTH_FAILURES = 5;
const LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ARTIFACT_BYTES = 20_000_000; // 20 MB per artifact

export class HubDatabase {
  constructor(dbPath, { onEvent = null } = {}) {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.onEvent = typeof onEvent === "function" ? onEvent : null;
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.initSchema();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS oauth_codes (
        code TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT,
        code_challenge_method TEXT,
        scope TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_tokens (
        access_token TEXT PRIMARY KEY,
        refresh_token TEXT UNIQUE NOT NULL,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        refresh_expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS auth_guard (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        failed_count INTEGER NOT NULL DEFAULT 0,
        locked_until INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO auth_guard (id, failed_count, locked_until) VALUES (1, 0, 0);

      CREATE TABLE IF NOT EXISTS directions (
        slug TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        key TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content_type TEXT NOT NULL,
        content TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        sender TEXT NOT NULL,
        content TEXT NOT NULL,
        artifact_keys TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        read_by_remote_at TEXT,
        read_by_local_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_messages_topic ON messages(topic, created_at);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        direction_slug TEXT,
        instructions TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, updated_at);

      CREATE TABLE IF NOT EXISTS results (
        id TEXT PRIMARY KEY,
        task_id TEXT,
        direction_slug TEXT,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        data TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        consumed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_results_consumed ON results(consumed_at, created_at);

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        actor TEXT NOT NULL,
        ref_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_events_actor_seq ON events(actor, seq);

      CREATE TABLE IF NOT EXISTS sync_cursors (
        consumer TEXT PRIMARY KEY,
        last_seq INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
    `);
  }

  recordEvent({ kind, actor, ref_id, title = "", summary = "" }) {
    const now = new Date().toISOString();
    const cleanActor = actor === "local" ? "local" : "remote";
    const res = this.db
      .prepare(
        `INSERT INTO events (kind, actor, ref_id, title, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        String(kind),
        cleanActor,
        String(ref_id ?? ""),
        String(title ?? "").slice(0, 200),
        String(summary ?? "").slice(0, 400),
        now,
      );
    const seq = Number(res.lastInsertRowid);
    const event = {
      seq,
      kind: String(kind),
      actor: cleanActor,
      ref_id: String(ref_id ?? ""),
      title: String(title ?? "").slice(0, 200),
      summary: String(summary ?? "").slice(0, 400),
      created_at: now,
    };
    if (this.onEvent) {
      try {
        this.onEvent(event);
      } catch (err) {
        console.warn(`[events] listener error: ${err?.message || err}`);
      }
    }
    return event;
  }

  getLatestEventSeq() {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) as max_seq FROM events").get();
    return Number(row?.max_seq ?? 0);
  }

  listEventsSince(sinceSeq = 0, { actor = "", limit = 50 } = {}) {
    const safeSince = Math.max(0, Math.floor(Number(sinceSeq) || 0));
    const maxLimit = Math.max(1, Math.min(100, Math.floor(Number(limit ?? 50) || 50)));
    if (actor === "remote" || actor === "local") {
      return this.db
        .prepare("SELECT * FROM events WHERE seq > ? AND actor = ? ORDER BY seq ASC LIMIT ?")
        .all(safeSince, actor, maxLimit);
    }
    return this.db
      .prepare("SELECT * FROM events WHERE seq > ? ORDER BY seq ASC LIMIT ?")
      .all(safeSince, maxLimit);
  }

  getSyncCursor(consumer) {
    const clean = String(consumer || "").trim().slice(0, 80);
    if (!clean) return 0;
    const row = this.db.prepare("SELECT last_seq FROM sync_cursors WHERE consumer = ?").get(clean);
    return Number(row?.last_seq ?? 0);
  }

  setSyncCursor(consumer, lastSeq) {
    const clean = String(consumer || "").trim().slice(0, 80);
    if (!clean) return 0;
    const seq = Math.max(0, Math.floor(Number(lastSeq) || 0));
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sync_cursors (consumer, last_seq, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(consumer) DO UPDATE SET
           last_seq = excluded.last_seq,
           updated_at = excluded.updated_at`,
      )
      .run(clean, seq, now);
    return seq;
  }

  syncEvents({
    consumer = "",
    since_seq = null,
    reader = "remote",
    only_other_actor = true,
    limit = 30,
    advance_cursor = false,
  } = {}) {
    const cleanConsumer = String(consumer || "").trim().slice(0, 80);
    const cleanReader = reader === "local" ? "local" : "remote";
    const filterActor = only_other_actor ? (cleanReader === "local" ? "remote" : "local") : "";
    const hasExplicitSince = since_seq !== null && since_seq !== undefined && since_seq !== "";
    const effectiveSince = hasExplicitSince
      ? Math.max(0, Math.floor(Number(since_seq) || 0))
      : cleanConsumer
        ? this.getSyncCursor(cleanConsumer)
        : 0;

    const events = this.listEventsSince(effectiveSince, { actor: filterActor, limit });
    const latestSeq = this.getLatestEventSeq();
    const nextSeq =
      events.length > 0
        ? Number(events[events.length - 1].seq)
        : Math.max(effectiveSince, latestSeq);

    const advanced = Boolean(advance_cursor && cleanConsumer);
    if (advanced) {
      this.setSyncCursor(cleanConsumer, nextSeq);
    }

    return {
      status: this.getStatus(),
      cursor: {
        consumer: cleanConsumer || null,
        since_seq: effectiveSince,
        next_seq: nextSeq,
        latest_seq: latestSeq,
        advanced,
      },
      count: events.length,
      events,
    };
  }

  getStatus() {
    const openTasks = this.db
      .prepare("SELECT COUNT(*) as c FROM tasks WHERE status IN ('open','in_progress')")
      .get();
    const unreadResults = this.db
      .prepare("SELECT COUNT(*) as c FROM results WHERE consumed_at IS NULL")
      .get();
    const docsCount = this.db.prepare("SELECT COUNT(*) as c FROM directions").get();
    const artifactsCount = this.db.prepare("SELECT COUNT(*) as c FROM artifacts").get();
    const unreadMsgRemote = this.db
      .prepare("SELECT COUNT(*) as c FROM messages WHERE sender = 'local' AND read_by_remote_at IS NULL")
      .get();
    const unreadMsgLocal = this.db
      .prepare("SELECT COUNT(*) as c FROM messages WHERE sender = 'remote' AND read_by_local_at IS NULL")
      .get();

    return {
      mode: "zero-rce-docker-airlock",
      shared_directions_count: Number(docsCount.c ?? 0),
      shared_artifacts_count: Number(artifactsCount.c ?? 0),
      open_or_active_tasks: Number(openTasks.c ?? 0),
      unread_results_for_remote: Number(unreadResults.c ?? 0),
      unread_messages_for_remote: Number(unreadMsgRemote.c ?? 0),
      unread_messages_for_local: Number(unreadMsgLocal.c ?? 0),
      latest_event_seq: this.getLatestEventSeq(),
    };
  }

  // --- Directions ---
  listDirections() {
    return this.db.prepare("SELECT * FROM directions ORDER BY updated_at DESC").all();
  }

  getDirection(slug) {
    return this.db.prepare("SELECT * FROM directions WHERE slug = ?").get(slug) ?? null;
  }

  upsertDirection({ slug, title, content, updated_by = "remote" }) {
    const now = new Date().toISOString();
    const actor = updated_by === "local" ? "local" : "remote";
    this.db
      .prepare(
        `INSERT INTO directions (slug, title, content, version, updated_by, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET
           title = excluded.title,
           content = excluded.content,
           version = directions.version + 1,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(slug, title, content, actor, now);
    const saved = this.getDirection(slug);
    this.recordEvent({
      kind: "direction.updated",
      actor,
      ref_id: saved.slug,
      title: saved.title,
      summary: `v${saved.version} (${saved.content.length} chars)`,
    });
    return saved;
  }

  // --- Artifacts ---
  listArtifacts(tag = "") {
    const rows = this.db
      .prepare(
        "SELECT key, title, content_type, size_bytes, tags, created_by, updated_at FROM artifacts ORDER BY updated_at DESC",
      )
      .all();
    let list = rows.map((r) => ({
      ...r,
      tags: JSON.parse(String(r.tags || "[]")),
    }));
    if (tag) {
      list = list.filter((a) => a.tags.includes(tag));
    }
    return list;
  }

  getArtifact(key) {
    const row = this.db.prepare("SELECT * FROM artifacts WHERE key = ?").get(key);
    if (!row) return null;
    return { ...row, tags: JSON.parse(String(row.tags || "[]")) };
  }

  putArtifact({ key, title, content_type = "text/plain", content, tags = [], created_by = "remote" }) {
    const str = String(content ?? "");
    const sizeBytes = Buffer.byteLength(str, "utf8");
    if (sizeBytes > MAX_ARTIFACT_BYTES) {
      const err = new Error(`Artifact too large (${sizeBytes} bytes > ${MAX_ARTIFACT_BYTES} limit)`);
      err.statusCode = 413;
      throw err;
    }
    const now = new Date().toISOString();
    const actor = created_by === "local" ? "local" : "remote";
    const cleanTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)
      : [];
    this.db
      .prepare(
        `INSERT INTO artifacts (key, title, content_type, content, size_bytes, tags, created_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           title = excluded.title,
           content_type = excluded.content_type,
           content = excluded.content,
           size_bytes = excluded.size_bytes,
           tags = excluded.tags,
           created_by = excluded.created_by,
           updated_at = excluded.updated_at`,
      )
      .run(
        key,
        (title || key).trim(),
        (content_type || "text/plain").trim(),
        str,
        sizeBytes,
        JSON.stringify(cleanTags),
        actor,
        now,
      );
    const saved = this.getArtifact(key);
    this.recordEvent({
      kind: "artifact.put",
      actor,
      ref_id: saved.key,
      title: saved.title,
      summary: `${saved.content_type} (${saved.size_bytes} bytes)`,
    });
    return { ...saved, content: undefined };
  }

  deleteArtifact(key, deleted_by = "remote") {
    const actor = deleted_by === "local" ? "local" : "remote";
    this.db.prepare("DELETE FROM artifacts WHERE key = ?").run(key);
    this.recordEvent({
      kind: "artifact.deleted",
      actor,
      ref_id: key,
      title: key,
      summary: "deleted",
    });
    return { deleted: true, key };
  }

  // --- Messages ---
  postMessage({ topic = "general", sender = "remote", content, artifact_keys = [] }) {
    const id = randomId("msg");
    const now = new Date().toISOString();
    const cleanSender = sender === "local" ? "local" : "remote";
    const keys = Array.isArray(artifact_keys)
      ? artifact_keys.map((k) => String(k).trim()).filter(Boolean)
      : [];
    const readByRemote = cleanSender === "remote" ? now : null;
    const readByLocal = cleanSender === "local" ? now : null;
    this.db
      .prepare(
        `INSERT INTO messages (id, topic, sender, content, artifact_keys, created_at, read_by_remote_at, read_by_local_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        (topic || "general").trim(),
        cleanSender,
        String(content ?? ""),
        JSON.stringify(keys),
        now,
        readByRemote,
        readByLocal,
      );
    const row = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id);
    const msg = { ...row, artifact_keys: JSON.parse(String(row.artifact_keys || "[]")) };
    this.recordEvent({
      kind: "message.posted",
      actor: cleanSender,
      ref_id: msg.id,
      title: msg.topic,
      summary: msg.content.slice(0, 240),
    });
    return msg;
  }

  pullMessages({ reader = "remote", topic = "", only_unread = true, limit = 20, mark_read = true }) {
    const cleanReader = reader === "local" ? "local" : "remote";
    const cleanTopic = String(topic || "").trim();
    const maxLimit = Math.max(1, Math.min(50, Number(limit ?? 20)));
    const readCol = cleanReader === "remote" ? "read_by_remote_at" : "read_by_local_at";
    const otherSender = cleanReader === "remote" ? "local" : "remote";

    let rows;
    if (only_unread && cleanTopic) {
      rows = this.db
        .prepare(
          `SELECT * FROM messages WHERE topic = ? AND sender = ? AND ${readCol} IS NULL ORDER BY created_at ASC LIMIT ?`,
        )
        .all(cleanTopic, otherSender, maxLimit);
    } else if (only_unread) {
      rows = this.db
        .prepare(
          `SELECT * FROM messages WHERE sender = ? AND ${readCol} IS NULL ORDER BY created_at ASC LIMIT ?`,
        )
        .all(otherSender, maxLimit);
    } else if (cleanTopic) {
      rows = this.db
        .prepare("SELECT * FROM messages WHERE topic = ? ORDER BY created_at DESC LIMIT ?")
        .all(cleanTopic, maxLimit)
        .reverse();
    } else {
      rows = this.db
        .prepare("SELECT * FROM messages ORDER BY created_at DESC LIMIT ?")
        .all(maxLimit)
        .reverse();
    }

    const messages = rows.map((r) => ({
      ...r,
      artifact_keys: JSON.parse(String(r.artifact_keys || "[]")),
    }));

    if (mark_read && messages.length > 0) {
      const now = new Date().toISOString();
      const stmt = this.db.prepare(`UPDATE messages SET ${readCol} = ? WHERE id = ?`);
      for (const m of messages) {
        if (
          (cleanReader === "remote" && !m.read_by_remote_at) ||
          (cleanReader === "local" && !m.read_by_local_at)
        ) {
          stmt.run(now, m.id);
          if (cleanReader === "remote") m.read_by_remote_at = now;
          else m.read_by_local_at = now;
        }
      }
    }
    return messages;
  }

  // --- Tasks ---
  listTasks(status = "", limit = 20) {
    const maxLimit = Math.max(1, Math.min(50, Number(limit ?? 20)));
    if (status) {
      return this.db
        .prepare("SELECT * FROM tasks WHERE status = ? ORDER BY updated_at DESC LIMIT ?")
        .all(status, maxLimit);
    }
    return this.db.prepare("SELECT * FROM tasks ORDER BY updated_at DESC LIMIT ?").all(maxLimit);
  }

  createTask({ title, instructions, direction_slug = null }) {
    const id = randomId("tsk");
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO tasks (id, title, direction_slug, instructions, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(id, title, direction_slug, instructions, now, now);
    const task = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    this.recordEvent({
      kind: "task.created",
      actor: "remote",
      ref_id: task.id,
      title: task.title,
      summary: task.instructions.slice(0, 240),
    });
    return task;
  }

  updateTaskStatus(id, status, updated_by = "local") {
    const existing = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const actor = updated_by === "remote" ? "remote" : "local";
    this.db
      .prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?")
      .run(status ?? existing.status, now, id);
    const updated = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    this.recordEvent({
      kind: "task.updated",
      actor,
      ref_id: updated.id,
      title: updated.title,
      summary: `status=${updated.status}`,
    });
    return updated;
  }

  // --- Results ---
  pushResult({ task_id = null, direction_slug = null, title, summary, data = null, status = "done" }) {
    const id = randomId("res");
    const now = new Date().toISOString();
    const dataJson = data !== undefined && data !== null ? JSON.stringify(data) : null;
    this.db
      .prepare(
        `INSERT INTO results (id, task_id, direction_slug, title, summary, data, status, created_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(id, task_id, direction_slug, title, summary, dataJson, status, now);
    if (task_id) {
      const nextStatus = status === "failed" ? "open" : "done";
      this.db
        .prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?")
        .run(nextStatus, now, task_id);
    }
    const saved = this.getResult(id);
    this.recordEvent({
      kind: "result.pushed",
      actor: "local",
      ref_id: saved.id,
      title: saved.title,
      summary: saved.summary.slice(0, 240),
    });
    return saved;
  }

  getResult(id) {
    const r = this.db.prepare("SELECT * FROM results WHERE id = ?").get(id);
    if (!r) return null;
    return { ...r, data: r.data != null ? JSON.parse(String(r.data)) : null };
  }

  pullResults({ only_unread = true, limit = 10, mark_read = true }) {
    const maxLimit = Math.max(1, Math.min(50, Number(limit ?? 10)));
    const rows = only_unread
      ? this.db
          .prepare("SELECT * FROM results WHERE consumed_at IS NULL ORDER BY created_at DESC LIMIT ?")
          .all(maxLimit)
      : this.db.prepare("SELECT * FROM results ORDER BY created_at DESC LIMIT ?").all(maxLimit);
    const results = rows.map((r) => ({
      ...r,
      data: r.data != null ? JSON.parse(String(r.data)) : null,
    }));
    if (mark_read && results.length > 0) {
      const now = new Date().toISOString();
      const stmt = this.db.prepare("UPDATE results SET consumed_at = ? WHERE id = ?");
      for (const item of results) {
        if (!item.consumed_at) {
          stmt.run(now, item.id);
          item.consumed_at = now;
        }
      }
    }
    return results;
  }

  // --- OAuth Guard ---
  checkAuthGuard() {
    const row = this.db.prepare("SELECT * FROM auth_guard WHERE id = 1").get();
    const lockedUntil = Number(row.locked_until ?? 0);
    const now = Date.now();
    return {
      locked: lockedUntil > now,
      retry_after_seconds: lockedUntil > now ? Math.ceil((lockedUntil - now) / 1000) : 0,
      failed_count: Number(row.failed_count ?? 0),
    };
  }

  recordAuthFailure() {
    const row = this.db.prepare("SELECT * FROM auth_guard WHERE id = 1").get();
    const nextCount = Number(row.failed_count ?? 0) + 1;
    const lockedUntil = nextCount >= MAX_AUTH_FAILURES ? Date.now() + LOCKOUT_MS : 0;
    this.db
      .prepare("UPDATE auth_guard SET failed_count = ?, locked_until = ? WHERE id = 1")
      .run(nextCount, lockedUntil);
    return {
      failed_count: nextCount,
      locked: lockedUntil > 0,
      retry_after_seconds: lockedUntil > 0 ? Math.ceil(LOCKOUT_MS / 1000) : 0,
    };
  }

  resetAuthGuard() {
    this.db.prepare("UPDATE auth_guard SET failed_count = 0, locked_until = 0 WHERE id = 1").run();
  }

  // --- OAuth Codes & Tokens ---
  saveAuthCode(rec) {
    this.db
      .prepare(
        `INSERT INTO oauth_codes (code, client_id, redirect_uri, code_challenge, code_challenge_method, scope, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.code,
        rec.client_id,
        rec.redirect_uri,
        rec.code_challenge,
        rec.code_challenge_method,
        rec.scope,
        rec.expires_at,
      );
  }

  consumeAuthCode(code) {
    const row = this.db.prepare("SELECT * FROM oauth_codes WHERE code = ?").get(code);
    if (!row) return null;
    this.db.prepare("DELETE FROM oauth_codes WHERE code = ?").run(code);
    return row;
  }

  saveToken(rec) {
    this.db
      .prepare(
        `INSERT INTO oauth_tokens (access_token, refresh_token, client_id, scope, expires_at, refresh_expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.access_token,
        rec.refresh_token,
        rec.client_id,
        rec.scope,
        rec.expires_at,
        rec.refresh_expires_at,
      );
  }

  verifyAccessToken(token) {
    const row = this.db.prepare("SELECT * FROM oauth_tokens WHERE access_token = ?").get(token);
    if (!row) return false;
    return Date.now() <= Number(row.expires_at);
  }

  rotateRefreshToken(oldRefresh, { access_token, refresh_token, expires_at, refresh_expires_at }) {
    const row = this.db.prepare("SELECT * FROM oauth_tokens WHERE refresh_token = ?").get(oldRefresh);
    if (!row) return null;
    if (Date.now() > Number(row.refresh_expires_at)) {
      this.db.prepare("DELETE FROM oauth_tokens WHERE refresh_token = ?").run(oldRefresh);
      return null;
    }
    this.db.prepare("DELETE FROM oauth_tokens WHERE refresh_token = ?").run(oldRefresh);
    this.saveToken({
      access_token,
      refresh_token,
      client_id: row.client_id,
      scope: row.scope,
      expires_at,
      refresh_expires_at,
    });
    return { client_id: row.client_id, scope: row.scope };
  }
}
