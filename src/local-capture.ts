import http from "node:http";

export type CapturedLocalEvent = {
  type: string;
  event?: string;
  timestamp?: string;
  anonymousId?: string;
  userId?: string;
  properties?: Record<string, unknown>;
  personProperties?: Record<string, unknown>;
};

export type LocalCaptureServer = {
  url: string;
  host: string;
  port: number;
  events: CapturedLocalEvent[];
  eventNames(): string[];
  waitForEvents(
    names: readonly string[],
    timeoutMs?: number,
  ): Promise<{ ok: boolean; found: string[]; missing: string[] }>;
  close(): Promise<void>;
};

const MAX_BODY_BYTES = 1_000_000;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseItems(body: unknown): CapturedLocalEvent[] {
  const root = asRecord(body);
  const batch = Array.isArray(root.batch) ? root.batch : [];
  const out: CapturedLocalEvent[] = [];
  for (const raw of batch) {
    const item = asRecord(raw);
    const type = typeof item.type === "string" ? item.type : "";
    if (!type) continue;
    const event = typeof item.event === "string" ? item.event : undefined;
    out.push({
      type,
      ...(event ? { event } : {}),
      ...(typeof item.timestamp === "string" ? { timestamp: item.timestamp } : {}),
      ...(typeof item.anonymous_id === "string"
        ? { anonymousId: item.anonymous_id }
        : {}),
      ...(typeof item.user_id === "string" ? { userId: item.user_id } : {}),
      ...(item.properties && typeof item.properties === "object"
        ? { properties: item.properties as Record<string, unknown> }
        : {}),
      ...(item.person_properties && typeof item.person_properties === "object"
        ? { personProperties: item.person_properties as Record<string, unknown> }
        : {}),
    });
  }
  return out;
}

/**
 * Local Cauldron-compatible ingest listener for bounded runtime verification.
 * It accepts the SDK's POST /v1/collect batches and records event names without
 * forwarding anything to the network.
 */
export async function startLocalCaptureServer(options: {
  host?: string;
  port?: number;
} = {}): Promise<LocalCaptureServer> {
  const host = options.host ?? "127.0.0.1";
  const events: CapturedLocalEvent[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== "POST" || url.pathname !== "/v1/collect") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => {
      if (tooLarge) {
        res.writeHead(413, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "too_large" }));
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_json" }));
        return;
      }
      const root = asRecord(parsed);
      if (!Array.isArray(root.batch)) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "missing_batch" }));
        return;
      }
      const items = parseItems(parsed);
      events.push(...items);
      res.writeHead(202, { "content-type": "application/json" });
      res.end(JSON.stringify({ accepted: items.length }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const address = server.address();
  const port =
    address && typeof address === "object" && "port" in address
      ? Number(address.port)
      : 0;
  const url = `http://${host}:${port}`;
  const eventNames = (): string[] => [
    ...new Set(
      events
        .map((event) => event.event)
        .filter((name): name is string => typeof name === "string" && name.length > 0),
    ),
  ];
  return {
    url,
    host,
    port,
    events,
    eventNames,
    async waitForEvents(names, timeoutMs = 2_000) {
      const wanted = [...new Set(names.map((name) => String(name).trim()).filter(Boolean))];
      const deadline = Date.now() + Math.max(0, timeoutMs);
      while (true) {
        const have = new Set(eventNames());
        const found = wanted.filter((name) => have.has(name));
        const missing = wanted.filter((name) => !have.has(name));
        if (missing.length === 0) return { ok: true, found, missing };
        if (Date.now() >= deadline) return { ok: false, found, missing };
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
