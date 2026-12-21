export type OpenCodeUsage = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
};

export type OpenCodeStreamEvent =
  | { kind: "session"; sessionId: string }
  | {
      kind: "tool";
      sessionId?: string;
      tool: string;
      callId?: string;
      status?: string;
      inputPreview?: string;
      path?: string;
      durationMs?: number;
      outputBytes?: number;
      error?: string;
    }
  | { kind: "text"; sessionId?: string; text: string }
  | {
      kind: "step";
      sessionId?: string;
      reason?: string;
      cost: number;
      tokens?: Record<string, unknown>;
    }
  | {
      kind: "error";
      sessionId?: string;
      errorType?: string;
      message: string;
      transport: boolean;
    };

export type OpenCodeStreamSummary = {
  sessionId: string | null;
  steps: number;
  errors: number;
  toolCalls: number;
  toolCounts: Record<string, number>;
  usage: OpenCodeUsage;
  transportErrors: { count: number; patterns: string[] };
  repeatedReads: Array<{ path: string; count: number }>;
  lastTool: string | null;
};

export type OpenCodeStream = {
  feed(chunk: string): void;
  flush(): void;
  summary(): OpenCodeStreamSummary;
};

const TRANSPORT_PATTERN =
  /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|socket connection was closed|connection lost while reading|provider\.transport/i;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function errorDetails(value: unknown): { message: string; type?: string } | null {
  if (typeof value === "string" && value.trim()) return { message: value };
  if (!isRecord(value)) return null;
  const nested = isRecord(value.data) ? value.data : null;
  const message =
    str(value.message) ??
    str(value.detail) ??
    str(nested?.message) ??
    str(value.name) ??
    "OpenCode error";
  const type = str(value.type) ?? str(value.name);
  return { message, ...(type ? { type } : {}) };
}

function parseLine(line: string): {
  sessionId?: string;
  events: OpenCodeStreamEvent[];
} | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const part = isRecord(raw.part) ? raw.part : null;
  const sessionId =
    str(raw.sessionID) ?? str(raw.session_id) ?? str(part?.sessionID) ?? str(part?.session_id);
  const events: OpenCodeStreamEvent[] = [];
  const type = str(raw.type) ?? "";

  if (type === "error" || raw.error !== undefined) {
    const detail = errorDetails(raw.error ?? raw.message ?? raw);
    if (detail) {
      events.push({
        kind: "error",
        ...(sessionId ? { sessionId } : {}),
        ...(detail.type ? { errorType: detail.type } : {}),
        message: detail.message,
        transport: TRANSPORT_PATTERN.test(`${detail.type ?? ""} ${detail.message}`),
      });
    }
  }

  if (type === "tool_use" || part?.type === "tool") {
    const toolPart = part ?? raw;
    const state = isRecord(toolPart.state) ? toolPart.state : {};
    const tool =
      str(toolPart.tool) ?? str(toolPart.name) ?? "tool";
    const stateInput = state.input;
    const inputPreview =
      stateInput === undefined
        ? undefined
        : (() => {
            try {
              return JSON.stringify(stateInput).slice(0, 1000);
            } catch {
              return undefined;
            }
          })();
    const path =
      isRecord(stateInput) && typeof stateInput.path === "string"
        ? stateInput.path
        : undefined;
    const time = isRecord(state.time) ? state.time : null;
    const start = num(time?.start);
    const end = num(time?.end);
    const stateError = errorDetails(state.error);
    const output = str(state.output);
    events.push({
      kind: "tool",
      ...(sessionId ? { sessionId } : {}),
      tool,
      ...(str(toolPart.id) ?? str(toolPart.callID)
        ? { callId: str(toolPart.id) ?? str(toolPart.callID) }
        : {}),
      ...(str(state.status) ? { status: str(state.status) } : {}),
      ...(inputPreview ? { inputPreview } : {}),
      ...(path ? { path } : {}),
      ...(start !== undefined && end !== undefined && end >= start
        ? { durationMs: end - start }
        : {}),
      ...(output ? { outputBytes: Buffer.byteLength(output) } : {}),
      ...(stateError?.message ? { error: stateError.message } : {}),
    });
    if (stateError?.message && TRANSPORT_PATTERN.test(stateError.message)) {
      events.push({
        kind: "error",
        ...(sessionId ? { sessionId } : {}),
        ...(stateError.type ? { errorType: stateError.type } : {}),
        message: stateError.message,
        transport: true,
      });
    }
  }

  if (type === "text") {
    const text = str(part?.text) ?? str(raw.text);
    if (text) events.push({ kind: "text", ...(sessionId ? { sessionId } : {}), text });
  }

  if (type === "step_finish") {
    const finishPart = part ?? raw;
    const tokens = isRecord(finishPart.tokens) ? finishPart.tokens : undefined;
    events.push({
      kind: "step",
      ...(sessionId ? { sessionId } : {}),
      ...(str(finishPart.reason) ? { reason: str(finishPart.reason) } : {}),
      cost: num(finishPart.cost) ?? 0,
      ...(tokens ? { tokens } : {}),
    });
  }

  return { sessionId, events };
}

export function createOpenCodeStream(
  onEvent: (event: OpenCodeStreamEvent) => void,
): OpenCodeStream {
  let buffer = "";
  let sessionId: string | null = null;
  let steps = 0;
  let errors = 0;
  let toolCalls = 0;
  let lastTool: string | null = null;
  const toolCounts: Record<string, number> = {};
  const readCounts = new Map<string, number>();
  const usage: OpenCodeUsage = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
  };
  const transportPatterns = new Set<string>();
  let transportCount = 0;

  const emit = (event: OpenCodeStreamEvent): void => {
    try {
      onEvent(event);
    } catch {
      // Trace callbacks must never break the OpenCode process.
    }
  };

  const handleLine = (line: string): void => {
    const parsed = parseLine(line);
    if (!parsed) return;
    if (parsed.sessionId && parsed.sessionId !== sessionId) {
      sessionId = parsed.sessionId;
      emit({ kind: "session", sessionId });
    }
    for (const event of parsed.events) {
      if (event.kind === "tool") {
        toolCalls += 1;
        lastTool = event.tool;
        toolCounts[event.tool] = (toolCounts[event.tool] ?? 0) + 1;
        if (event.tool === "read" && event.path) {
          readCounts.set(event.path, (readCounts.get(event.path) ?? 0) + 1);
        }
      } else if (event.kind === "step") {
        steps += 1;
        usage.cost += event.cost;
        const tokens = event.tokens ?? {};
        usage.input += num(tokens.input) ?? 0;
        usage.output += num(tokens.output) ?? 0;
        usage.reasoning += num(tokens.reasoning) ?? 0;
        const cache = isRecord(tokens.cache) ? tokens.cache : null;
        usage.cacheRead += num(cache?.read) ?? 0;
        usage.cacheWrite += num(cache?.write) ?? 0;
      } else if (event.kind === "error") {
        errors += 1;
        if (event.transport) {
          transportCount += 1;
          for (const match of `${event.errorType ?? ""} ${event.message}`.matchAll(
            /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|socket connection was closed|connection lost while reading|provider\.transport/gi,
          )) {
            transportPatterns.add(match[0].toLowerCase());
          }
          if (transportPatterns.size === 0) transportPatterns.add("provider.transport");
        }
      }
      emit(event);
    }
  };

  return {
    feed(chunk: string) {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        handleLine(line);
        newline = buffer.indexOf("\n");
      }
    },
    flush() {
      if (buffer.trim().length > 0) handleLine(buffer);
      buffer = "";
    },
    summary() {
      return {
        sessionId,
        steps,
        errors,
        toolCalls,
        toolCounts,
        usage,
        transportErrors: {
          count: transportCount,
          patterns: [...transportPatterns].sort(),
        },
        repeatedReads: [...readCounts.entries()]
          .filter(([, count]) => count > 1)
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, 10)
          .map(([path, count]) => ({ path, count })),
        lastTool,
      };
    },
  };
}
