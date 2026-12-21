import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ensureHelixGitignored } from "./gitignore.js";

export type TraceFields = Record<string, unknown>;

export type TraceSummary = {
  runId: string;
  directory: string;
  eventsFile: string;
  manifestFile: string;
};

export type TraceArtifact = {
  relativePath: string;
  file: string;
  bytes: number;
};

export type RunTrace = {
  runId: string;
  directory: string;
  eventsFile: string;
  manifestFile: string;
  enabled: boolean;
  event(name: string, fields?: TraceFields): void;
  artifact(relativePath: string, content: string): TraceArtifact | null;
  redact(...values: string[]): void;
  updateManifest(fields: TraceFields): void;
  finish(fields?: TraceFields): void;
  attachRemote(input: { url: string; token: string }): void;
  flushRemote(): Promise<void>;
  summary(): TraceSummary;
};

const MAX_DEPTH = 8;

/** Selected deterministic/lifecycle events mirrored to engine Langfuse. */
const REMOTE_EVENTS = new Set([
  "run_started",
  "run_finished",
  "steps_planned",
  "step_started",
  "step_done",
  "step_failed",
  "step_skipped",
  "plan_evidence_written",
  "plan_accepted",
  "plan_attempt_failed",
  "plan_written",
  "plan_resumed",
  "plan_session",
  "plan_only_complete",
  "gateway_token_minted",
  "agent_started",
  "agent_session",
  "agent_step",
  "agent_error",
  "agent_transport_error",
  "agent_transport_errors",
  "agent_finished",
  "track_started",
  "track_completed",
  "track_stopped",
  "edits_started",
  "edit_applied",
  "edit_failed",
  "edits_completed",
  "migration_parity",
  "migration_cleanup",
  "next_transpile_updated",
  "fallback_started",
  "fallback_finished",
  "fallback_failed",
  "runtime_capture_completed",
  "engine_sync_started",
  "engine_sync_completed",
  "engine_sync_failed",
  "batch_started",
  "batch_verified",
  "batch_validation_failed",
  "batch_failed",
  "batch_stopped",
  "validation_completed",
  "validation_script",
  "init_complete",
  "init_failed",
  "verify_started",
  "verify_plan_checks",
  "verify_result",
  "sync_complete",
]);

function traceDisabled(env: NodeJS.ProcessEnv): boolean {
  const flag = (env.GROW_TRACE ?? env.GROW_TRACE_ENABLED ?? "").trim().toLowerCase();
  return flag === "0" || flag === "false" || flag === "off" || flag === "no";
}

function newRunId(date = new Date()): string {
  const stamp = date.toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return `grow-${stamp}-${crypto.randomBytes(3).toString("hex")}`;
}

function safeRelativePath(relativePath: string): string | null {
  const cleaned = relativePath
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part.length > 0 && part !== "." && part !== "..")
    .map((part) => part.replace(/[^A-Za-z0-9._-]/g, "_"))
    .join("/");
  return cleaned.length > 0 ? cleaned : null;
}

function envSecrets(env: NodeJS.ProcessEnv | undefined): string[] {
  if (!env) return [];
  const secrets: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (!value || value.trim().length < 8) continue;
    if (!/(?:TOKEN|SECRET|PASSWORD|API_KEY|ACCESS_KEY|CAULDRON_KEY)$/i.test(key)) continue;
    secrets.push(value.trim());
  }
  return secrets;
}

export function createRunTrace(input: {
  dir: string;
  command: string;
  cliVersion: string;
  env?: NodeJS.ProcessEnv;
  runId?: string;
  metadata?: TraceFields;
  fetchImpl?: typeof fetch;
}): RunTrace {
  const env = input.env ?? process.env;
  const enabled = !traceDisabled(env);
  const runId = input.runId?.trim() || newRunId();
  const customTraceDir = (env.GROW_TRACE_DIR ?? "").trim();
  const baseDir = customTraceDir
    ? path.resolve(env.GROW_TRACE_DIR as string)
    : path.join(path.resolve(input.dir), ".helix", "grow-runs");
  const directory = path.join(baseDir, runId);
  const eventsFile = path.join(directory, "events.jsonl");
  const manifestFile = path.join(directory, "manifest.json");
  const secrets = new Set<string>(envSecrets(env));
  let finished = false;
  let remote: { url: string; token: string } | null = null;
  const remoteQueue: Record<string, unknown>[] = [];
  const fetchImpl = input.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  if (enabled) {
    if (!customTraceDir) ensureHelixGitignored(input.dir);
    try {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(
        manifestFile,
        `${JSON.stringify(
          {
            runId,
            command: input.command,
            cliVersion: input.cliVersion,
            nodeVersion: process.version,
            platform: process.platform,
            cwd: process.cwd(),
            startedAt: new Date().toISOString(),
            ...(input.metadata ?? {}),
          },
          null,
          2,
        )}\n`,
        { mode: 0o600 },
      );
    } catch {
      // Tracing must never break the command.
    }
  }

  const sanitizeText = (value: string): string => {
    let cleaned = value;
    for (const secret of secrets) {
      if (!secret || secret.length < 8) continue;
      cleaned = cleaned.split(secret).join("[redacted]");
    }
    return cleaned;
  };

  const sanitize = (
    value: unknown,
    depth = 0,
    seen = new WeakSet<object>(),
  ): unknown => {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return sanitizeText(value);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) {
      return {
        name: value.name,
        message: sanitizeText(value.message),
        ...(value.stack ? { stack: sanitizeText(value.stack) } : {}),
      };
    }
    if (typeof value !== "object") return sanitizeText(String(value));
    if (depth >= MAX_DEPTH) return "[truncated]";
    if (seen.has(value)) return "[circular]";
    seen.add(value);
    if (Array.isArray(value)) {
      return value.map((item) => sanitize(item, depth + 1, seen));
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) continue;
      out[key] = sanitize(item, depth + 1, seen);
    }
    return out;
  };

  const writeJsonSafe = (file: string, body: unknown): void => {
    if (!enabled) return;
    try {
      fs.writeFileSync(file, `${JSON.stringify(sanitize(body), null, 2)}\n`, {
        mode: 0o600,
      });
    } catch {
      // Tracing must never break the command.
    }
  };

  const trace: RunTrace = {
    runId,
    directory,
    eventsFile,
    manifestFile,
    enabled,
    event(name, fields = {}) {
      if (!enabled) return;
      try {
        const line = {
          ts: new Date().toISOString(),
          runId,
          event: name,
          ...(sanitize(fields) as TraceFields),
        };
        fs.appendFileSync(eventsFile, `${JSON.stringify(line)}\n`, { mode: 0o600 });
        if (REMOTE_EVENTS.has(name)) {
          remoteQueue.push(line);
          if (remoteQueue.length > 2000) remoteQueue.splice(0, remoteQueue.length - 2000);
        }
      } catch {
        // Tracing must never break the command.
      }
    },
    artifact(relativePath, content) {
      if (!enabled) return null;
      const safe = safeRelativePath(relativePath);
      if (!safe) return null;
      const file = path.join(directory, safe);
      const body = sanitizeText(String(content ?? ""));
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, body, { mode: 0o600 });
        return {
          relativePath: safe,
          file,
          bytes: Buffer.byteLength(body),
        };
      } catch {
        return null;
      }
    },
    redact(...values) {
      for (const value of values) {
        const secret = String(value ?? "").trim();
        if (secret.length >= 8) secrets.add(secret);
      }
    },
    updateManifest(fields) {
      if (!enabled) return;
      let existing: Record<string, unknown> = {};
      try {
        if (fs.existsSync(manifestFile)) {
          const parsed = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            existing = parsed as Record<string, unknown>;
          }
        }
      } catch {
        existing = {};
      }
      writeJsonSafe(manifestFile, {
        ...existing,
        ...(sanitize(fields) as Record<string, unknown>),
        updatedAt: new Date().toISOString(),
      });
    },
    finish(fields = {}) {
      if (finished) return;
      finished = true;
      trace.event("run_finished", fields);
      trace.updateManifest({
        finishedAt: new Date().toISOString(),
        ...(sanitize(fields) as Record<string, unknown>),
      });
    },
    attachRemote(input) {
      if (!enabled || !input.url.trim() || !input.token.trim()) return;
      trace.redact(input.token);
      remote = { url: input.url.trim(), token: input.token.trim() };
    },
    async flushRemote() {
      if (!enabled || !remote || remoteQueue.length === 0) return;
      const batch = remoteQueue.splice(0, remoteQueue.length);
      const target = remote;
      try {
        await fetchImpl(target.url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${target.token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ events: batch }),
        });
      } catch {
        // Remote trace forwarding must never break or delay a command.
      }
    },
    summary() {
      return { runId, directory, eventsFile, manifestFile };
    },
  };

  trace.event("run_started", {
    command: input.command,
    cliVersion: input.cliVersion,
    cwd: process.cwd(),
    ...(input.metadata ?? {}),
  });
  return trace;
}

/** A trace that discards everything. Useful for direct unit calls. */
export function noopRunTrace(): RunTrace {
  const summary = { runId: "grow-noop", directory: "", eventsFile: "", manifestFile: "" };
  return {
    runId: summary.runId,
    directory: "",
    eventsFile: "",
    manifestFile: "",
    enabled: false,
    event() {},
    artifact() {
      return null;
    },
    redact() {},
    updateManifest() {},
    finish() {},
    attachRemote() {},
    async flushRemote() {},
    summary() {
      return { ...summary };
    },
  };
}
