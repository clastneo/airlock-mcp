import { randomId } from "./crypto.mjs";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "hub_status",
    title: "Airlock 허브 상태 확인",
    description:
      "Check hub counts: shared directions, shared data artifacts, open tasks for the local agent, unread local results, unread discussion messages, and latest_event_seq.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "hub_sync",
    title: "Airlock 이벤트 증분 동기화",
    description:
      "Fetch incremental hub events since a sequence number or named consumer cursor (e.g. 'remote-scheduled'). Advancing a consumer cursor never clears main-chat unread flags.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        consumer: {
          type: "string",
          description: "Optional named cursor (e.g. 'remote-scheduled', 'remote-chat').",
        },
        since_seq: {
          type: "number",
          description: "Optional explicit event sequence number to read after (overrides stored consumer cursor).",
        },
        only_other_actor: {
          type: "boolean",
          description: "If true (default), return only events pushed by the local agent.",
        },
        limit: { type: "number", description: "Max events to return (1-100, default 30)." },
        advance_cursor: {
          type: "boolean",
          description: "If true and consumer is set, advance that consumer's cursor without affecting unread flags (default false).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "save_direction",
    title: "공유 방향 문서 저장",
    description:
      "Save or update a shared direction/spec/plan markdown document. Your local coding agent can read and update it.",
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Short identifier (e.g. 'project-roadmap')." },
        title: { type: "string", description: "Document title." },
        content: { type: "string", description: "Full markdown content." },
      },
      required: ["slug", "title", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "list_directions",
    title: "공유 방향 문서 목록",
    description: "List all shared direction documents.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_direction",
    title: "공유 방향 문서 읽기",
    description: "Read a shared direction document by slug.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "put_artifact",
    title: "데이터·아티팩트 업로드",
    description:
      "Upload/transfer a dataset, JSON, CSV, markdown report, or code snippet to Airlock so your local agent can pull or download it.",
    annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Unique key (e.g. 'specs/targets.json', 'notes.md')." },
        title: { type: "string" },
        content_type: { type: "string" },
        content: { type: "string", description: "Full text/JSON/CSV content (up to 20MB)." },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["key", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "list_artifacts",
    title: "데이터·아티팩트 목록",
    description: "List all shared data artifacts uploaded by either the remote client or the local agent.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: { tag: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "get_artifact",
    title: "데이터·아티팩트 가져오기",
    description:
      "Pull content of a shared data artifact. Supports chunked pagination via offset and max_chars (default 40,000 chars) for large files.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Artifact key." },
        offset: {
          type: "number",
          description: "Character offset to start reading from (default 0).",
        },
        max_chars: {
          type: "number",
          description: "Max characters to return in one call (1,000-120,000, default 40,000).",
        },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_artifact",
    title: "데이터·아티팩트 삭제",
    description: "Delete a shared artifact by key.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: { key: { type: "string" } },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "post_message",
    title: "로컬 에이전트로 메시지 보내기",
    description: "Post a message/feedback/discussion note to the local coding agent.",
    annotations: { readOnlyHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Topic name (default 'general')." },
        content: { type: "string" },
        artifact_keys: { type: "array", items: { type: "string" } },
      },
      required: ["content"],
      additionalProperties: false,
    },
  },
  {
    name: "pull_messages",
    title: "로컬 에이전트 메시지 가져오기",
    description: "Pull messages sent from the local agent (or full topic thread when only_unread=false).",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string" },
        only_unread: { type: "boolean" },
        limit: { type: "number" },
        mark_read: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_task_brief",
    title: "로컬 실행 작업 등록",
    description: "Queue an execution task brief for the local coding agent to execute locally.",
    annotations: { readOnlyHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        instructions: { type: "string" },
        direction_slug: { type: "string" },
      },
      required: ["title", "instructions"],
      additionalProperties: false,
    },
  },
  {
    name: "list_tasks",
    title: "작업 목록 확인",
    description: "List task briefs queued for the local agent and check their status.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "in_progress", "done", "cancelled"] },
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "pull_results",
    title: "로컬 실행 결과 가져오기",
    description: "Pull execution results, datasets, and summaries pushed by the local agent.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        only_unread: { type: "boolean" },
        limit: { type: "number" },
        mark_read: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_result",
    title: "실행 결과 상세 읽기",
    description: "Read a specific execution result by ID (res_...).",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: { result_id: { type: "string" } },
      required: ["result_id"],
      additionalProperties: false,
    },
  },
];

function toolResult(data, isError = false) {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }], isError };
}

function sanitizeSlug(slug) {
  return String(slug ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9가-힣_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function sanitizeKey(key) {
  return String(key ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.\.+/g, ".")
    .slice(0, 160);
}

function executeTool(name, args, db) {
  try {
    switch (name) {
      case "hub_status":
        return toolResult(db.getStatus());

      case "hub_sync":
        return toolResult(
          db.syncEvents({
            consumer: typeof args.consumer === "string" ? args.consumer : "",
            since_seq: args.since_seq ?? null,
            reader: "remote",
            only_other_actor: args.only_other_actor !== false,
            limit: typeof args.limit === "number" ? args.limit : 30,
            advance_cursor: args.advance_cursor === true,
          }),
        );

      case "save_direction": {
        const slug = sanitizeSlug(args.slug);
        const title = String(args.title ?? "").trim();
        const content = String(args.content ?? "");
        if (!slug || !title) return toolResult("Error: valid slug and title are required.", true);
        const doc = db.upsertDirection({ slug, title, content, updated_by: "remote" });
        return toolResult({
          saved: true,
          direction: {
            slug: doc.slug,
            title: doc.title,
            version: doc.version,
            updated_at: doc.updated_at,
          },
        });
      }

      case "list_directions": {
        const docs = db.listDirections();
        return toolResult({
          count: docs.length,
          directions: docs.map((d) => ({
            slug: d.slug,
            title: d.title,
            version: d.version,
            updated_by: d.updated_by,
            updated_at: d.updated_at,
            chars: d.content.length,
          })),
        });
      }

      case "get_direction": {
        const slug = sanitizeSlug(args.slug);
        const doc = db.getDirection(slug);
        if (!doc) return toolResult(`Direction not found: ${slug}`, true);
        return toolResult({ direction: doc });
      }

      case "put_artifact": {
        const key = sanitizeKey(args.key);
        if (!key) return toolResult("Error: key is required.", true);
        const saved = db.putArtifact({
          key,
          title: typeof args.title === "string" ? args.title : key,
          content_type: typeof args.content_type === "string" ? args.content_type : "text/plain",
          content: String(args.content ?? ""),
          tags: Array.isArray(args.tags) ? args.tags : [],
          created_by: "remote",
        });
        return toolResult({ artifact: saved });
      }

      case "list_artifacts":
        return toolResult({
          artifacts: db.listArtifacts(typeof args.tag === "string" ? args.tag.trim() : ""),
        });

      case "get_artifact": {
        const key = sanitizeKey(args.key);
        const art = db.getArtifact(key);
        if (!art) return toolResult(`Artifact not found: ${key}`, true);
        const totalChars = art.content.length;
        const offset = Math.max(0, Math.floor(Number(args.offset ?? 0) || 0));
        const maxChars = Math.max(
          1000,
          Math.min(120_000, Math.floor(Number(args.max_chars ?? 40_000) || 40_000)),
        );
        const slice = art.content.slice(offset, offset + maxChars);
        const nextOffset = offset + slice.length;
        const hasMore = nextOffset < totalChars;
        return toolResult({
          artifact: { ...art, content: slice },
          pagination: {
            offset,
            returned_chars: slice.length,
            total_chars: totalChars,
            has_more: hasMore,
            next_offset: hasMore ? nextOffset : null,
          },
        });
      }

      case "delete_artifact": {
        const key = sanitizeKey(args.key);
        if (!key) return toolResult("Error: key is required.", true);
        return toolResult(db.deleteArtifact(key, "remote"));
      }

      case "post_message": {
        const content = String(args.content ?? "").trim();
        if (!content) return toolResult("Error: content is required.", true);
        const message = db.postMessage({
          topic: typeof args.topic === "string" ? args.topic : "general",
          sender: "remote",
          content,
          artifact_keys: Array.isArray(args.artifact_keys) ? args.artifact_keys : [],
        });
        return toolResult({ message });
      }

      case "pull_messages": {
        const messages = db.pullMessages({
          reader: "remote",
          topic: typeof args.topic === "string" ? args.topic : "",
          only_unread: args.only_unread !== false,
          limit: typeof args.limit === "number" ? args.limit : 20,
          mark_read: args.mark_read !== false,
        });
        return toolResult({ count: messages.length, messages });
      }

      case "create_task_brief": {
        const title = String(args.title ?? "").trim();
        const instructions = String(args.instructions ?? "").trim();
        const direction_slug =
          typeof args.direction_slug === "string" && args.direction_slug.trim()
            ? sanitizeSlug(args.direction_slug)
            : null;
        if (!title || !instructions) {
          return toolResult("Error: title and instructions are required.", true);
        }
        const task = db.createTask({ title, instructions, direction_slug });
        return toolResult({ queued: true, task });
      }

      case "list_tasks":
        return toolResult({
          tasks: db.listTasks(
            typeof args.status === "string" ? args.status : "",
            typeof args.limit === "number" ? args.limit : 20,
          ),
        });

      case "pull_results": {
        const results = db.pullResults({
          only_unread: args.only_unread !== false,
          limit: typeof args.limit === "number" ? args.limit : 10,
          mark_read: args.mark_read !== false,
        });
        return toolResult({ count: results.length, results });
      }

      case "get_result": {
        const id = String(args.result_id ?? "").trim();
        const res = db.getResult(id);
        if (!res) return toolResult(`Result not found: ${id}`, true);
        return toolResult({ result: res });
      }

      default:
        return toolResult(`Unknown tool: ${name}`, true);
    }
  } catch (err) {
    return toolResult(`Error: ${err.message}`, true);
  }
}

function handleSingleRpc(rpc, db) {
  const id = rpc.id;
  const isNotification = id === undefined;

  if (rpc.method === "initialize") {
    const reqVer =
      typeof rpc.params?.protocolVersion === "string"
        ? rpc.params.protocolVersion
        : SUPPORTED_VERSIONS[0];
    const protocolVersion = SUPPORTED_VERSIONS.includes(reqVer) ? reqVer : SUPPORTED_VERSIONS[0];
    return {
      sessionId: randomId("mcp"),
      response: {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "airlock", title: "Airlock MCP", version: "1.0.0" },
          instructions:
            "Airlock MCP is a Zero-RCE bidirectional data airlock connecting cloud AI clients (e.g. Gemini App) with local coding agents (e.g. T3 Code / Antigravity). Save directions, tasks, and artifacts here and pull results, messages, and artifacts to discuss.",
        },
      },
    };
  }

  if (
    rpc.method === "notifications/initialized" ||
    rpc.method === "notifications/cancelled" ||
    isNotification
  ) {
    return { response: null };
  }

  if (rpc.method === "ping") return { response: { jsonrpc: "2.0", id, result: {} } };
  if (rpc.method === "tools/list") return { response: { jsonrpc: "2.0", id, result: { tools: TOOLS } } };
  if (rpc.method === "tools/call") {
    const toolName = String(rpc.params?.name ?? "");
    const toolArgs = rpc.params?.arguments ?? {};
    return { response: { jsonrpc: "2.0", id, result: executeTool(toolName, toolArgs, db) } };
  }

  return {
    response: {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${rpc.method}` },
    },
  };
}

export function handleMcpPost(rawBody, db) {
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return {
      status: 400,
      headers: {},
      json: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
    };
  }

  const headers = {};
  if (Array.isArray(body)) {
    const responses = [];
    for (const item of body) {
      const { response, sessionId } = handleSingleRpc(item, db);
      if (sessionId) headers["Mcp-Session-Id"] = sessionId;
      if (response) responses.push(response);
    }
    if (responses.length === 0) return { status: 202, headers, json: null };
    return { status: 200, headers, json: responses };
  }

  const { response, sessionId } = handleSingleRpc(body, db);
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  if (!response) return { status: 202, headers, json: null };
  return { status: 200, headers, json: response };
}
