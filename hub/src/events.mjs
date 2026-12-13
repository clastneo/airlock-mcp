export class EventBroadcaster {
  constructor() {
    this.clients = new Set();
  }

  addClient(res) {
    this.clients.add(res);
    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        this.removeClient(res, heartbeat);
      }
    }, 25_000);
    if (typeof heartbeat.unref === "function") heartbeat.unref();

    const cleanup = () => this.removeClient(res, heartbeat);
    res.on("close", cleanup);
    res.on("error", cleanup);
  }

  removeClient(res, heartbeat) {
    if (heartbeat) clearInterval(heartbeat);
    this.clients.delete(res);
  }

  broadcast(event) {
    if (!event || this.clients.size === 0) return;
    const payload = `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }
}

function detectFormat(url, configuredFormat) {
  const fmt = String(configuredFormat || "auto").trim().toLowerCase();
  if (fmt && fmt !== "auto") return fmt;
  const lower = url.toLowerCase();
  if (lower.includes("discord.com/api/webhooks/") || lower.includes("discordapp.com/api/webhooks/")) {
    return "discord";
  }
  if (lower.includes("hooks.slack.com/")) return "slack";
  if (lower.includes("ntfy.sh/")) return "ntfy";
  return "generic";
}

function formatSummaryLine(event) {
  const actorTag = event.actor === "local" ? "Local" : "Remote";
  const label = event.title || event.ref_id;
  const extra = event.summary ? ` — ${event.summary.slice(0, 180)}` : "";
  return `[Airlock MCP #${event.seq}] (${actorTag}) ${event.kind}: ${label}${extra}`;
}

export function notifyWebhook(event, cfg) {
  if (!event || !cfg.webhookUrl) return;
  if (cfg.webhookActors.size > 0 && !cfg.webhookActors.has(event.actor)) return;
  if (cfg.webhookEvents.size > 0 && !cfg.webhookEvents.has(event.kind)) return;

  const format = detectFormat(cfg.webhookUrl, cfg.webhookFormat);
  const text = formatSummaryLine(event);
  const headers = {};
  let body;

  if (format === "discord") {
    headers["Content-Type"] = "application/json; charset=utf-8";
    body = JSON.stringify({ content: text });
  } else if (format === "slack") {
    headers["Content-Type"] = "application/json; charset=utf-8";
    body = JSON.stringify({ text });
  } else if (format === "ntfy") {
    headers["Content-Type"] = "text/plain; charset=utf-8";
    headers["Title"] = `Airlock MCP: ${event.kind}`;
    body = text;
  } else {
    headers["Content-Type"] = "application/json; charset=utf-8";
    body = JSON.stringify({ service: "airlock-mcp", text, event });
  }

  if (cfg.webhookToken) {
    headers["Authorization"] = `Bearer ${cfg.webhookToken}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  if (typeof timer.unref === "function") timer.unref();

  fetch(cfg.webhookUrl, {
    method: "POST",
    headers,
    body,
    signal: controller.signal,
  })
    .then((res) => {
      if (!res.ok) {
        console.warn(`[webhook] non-OK response ${res.status} for event #${event.seq}`);
      }
    })
    .catch((err) => {
      console.warn(`[webhook] delivery failed for event #${event.seq}: ${err?.message || err}`);
    })
    .finally(() => clearTimeout(timer));
}
