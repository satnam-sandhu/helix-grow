import type { IO } from "./output.js";
import type { RunTrace } from "./trace.js";

/**
 * Terminal standard for multi-step Grow commands.
 *
 * Use beginRun for every command that does more than one step. The person
 * running the command sees the step they are on. Tool output stays off the
 * terminal.
 *
 * - Declare the steps up front, in order, with short labels.
 * - One line per step. Marks: · pending, → active, ✓ done, – skipped, ✗ failed.
 * - A detail is a short clause. A failure message is the detail.
 * - Do not inherit a child process's stdio. Capture it and pass it as log.
 * - A failed step shows the last 12 captured lines. --verbose shows the last
 *   40 after the step. Success shows none.
 * - Never print secrets. Pass them to redact().
 * - --json prints no steps. The command's final JSON is the only stdout.
 * - A terminal redraws one checklist in place. A pipe prints each change
 *   as a new line.
 * - After the run shows a failure, return that exit code. Do not print the
 *   same error again on stderr.
 */

const FAILURE_TAIL = 12;
const VERBOSE_TAIL = 40;

export type StepDef = { id: string; label: string };

/**
 * A structured observer for a run. The plain CLI renders the checklist; the
 * interactive TUI renders the same events as a timeline.
 */
export type RunReporter = {
  plan?(steps: StepDef[]): void;
  start?(id: string, label: string): void;
  done?(id: string, detail?: string): void;
  fail?(id: string, message: string): void;
  skip?(id: string, detail?: string): void;
};

type StepState = "pending" | "active" | "done" | "failed" | "skipped";

type Step = StepDef & {
  state: StepState;
  detail?: string;
  extra?: string[];
};

export type GrowRun = {
  redact(...values: string[]): void;
  start(id: string, detail?: string): void;
  done(id: string, detail?: string, log?: string): void;
  skip(id: string, detail?: string): void;
  fail(id: string, detail: string, log?: string): void;
};

export class LoggedError extends Error {
  log: string;

  constructor(message: string, log = "") {
    super(message);
    this.name = "LoggedError";
    this.log = log;
  }
}

export function errorLog(err: unknown): string | undefined {
  if (err instanceof LoggedError && err.log.trim().length > 0) return err.log;
  return undefined;
}

export function toolLog(result: { stdout?: string; stderr?: string } | null | undefined): string {
  if (!result) return "";
  return [result.stderr, result.stdout].filter((part) => part && part.trim().length > 0).join("\n");
}

const MARK: Record<StepState, string> = {
  pending: "·",
  active: "→",
  done: "✓",
  failed: "✗",
  skipped: "–",
};

export function beginRun(
  io: IO,
  options: {
    title: string;
    steps: StepDef[];
    json?: boolean;
    verbose?: boolean;
    tty?: boolean;
    reporter?: RunReporter;
    trace?: RunTrace;
  },
): GrowRun {
  const quiet = options.json === true;
  const tty = !quiet && (options.tty ?? io.tty ?? false);
  const verbose = options.verbose === true;
  const trace = options.trace;
  const secrets: string[] = [];
  const stepStarted = new Map<string, number>();
  const steps: Step[] = options.steps.map((step) => ({ ...step, state: "pending" }));
  options.reporter?.plan?.(options.steps.map((step) => ({ ...step })));
  trace?.event("steps_planned", {
    title: options.title,
    steps: options.steps,
  });
  let painted = 0;
  let opened = false;

  function scrub(text: string): string {
    let cleaned = text.replace(/\x1b\[[0-9;]*m/g, "");
    for (const secret of secrets) {
      if (secret.length < 8) continue;
      cleaned = cleaned.split(secret).join("[redacted]");
    }
    return cleaned;
  }

  function tail(log: string | undefined, limit: number): string[] {
    const cleaned = scrub(log ?? "");
    const lines = cleaned
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
    if (lines.length === 0) return [];
    const shown = lines.slice(-limit);
    const hidden = lines.length - shown.length;
    const extra = shown.map((line) => `     ${scrub(line)}`);
    if (hidden > 0) extra.unshift(`     … ${hidden} lines hidden`);
    return extra;
  }

  function find(id: string): Step {
    const step = steps.find((item) => item.id === id);
    if (!step) throw new Error(`Unknown step ${id}`);
    return step;
  }

  function stepLines(step: Step, includePending: boolean): string[] {
    if (!includePending && step.state === "pending") return [];
    const head = `  ${MARK[step.state]}  ${step.label}`;
    const detail = step.detail ? scrub(step.detail) : "";
    const extra = (step.extra ?? []).map((line) => scrub(line));
    if (detail.length > 0 && detail.length <= 72 && extra.length === 0) {
      return [`${head}  ${detail}`];
    }
    const lines = [head];
    if (detail.length > 0) lines.push(`     ${detail}`);
    lines.push(...extra);
    return lines;
  }

  function paintTTY(): void {
    const frame = [options.title, "", ...steps.flatMap((step) => stepLines(step, true))];
    const height = Math.max(painted, frame.length);
    while (frame.length < height) frame.push("");
    const body = frame.map((line) => `\x1b[2K${line}`).join("\n") + "\n";
    io.stdout(painted === 0 ? body : `\x1b[${painted}A${body}`);
    painted = height;
  }

  function paintLines(id: string): void {
    if (quiet) return;
    const step = find(id);
    if (tty) {
      paintTTY();
      return;
    }
    const lines = stepLines(step, false);
    if (!opened) {
      opened = true;
      io.stdout(`${options.title}\n\n${lines.join("\n")}\n`);
      return;
    }
    if (lines.length > 0) io.stdout(`${lines.join("\n")}\n`);
  }

  return {
    redact(...values: string[]) {
      for (const value of values) {
        const secret = value.trim();
        if (secret.length >= 8) {
          secrets.push(secret);
          trace?.redact(secret);
        }
      }
    },
    start(id: string, detail?: string) {
      const step = find(id);
      step.state = "active";
      step.detail = detail;
      step.extra = undefined;
      stepStarted.set(id, Date.now());
      paintLines(id);
      options.reporter?.start?.(id, step.label);
      trace?.event("step_started", {
        step: id,
        label: step.label,
        ...(detail ? { detail } : {}),
      });
    },
    done(id: string, detail?: string, log?: string) {
      const step = find(id);
      const startedAt = stepStarted.get(id);
      const durationMs = startedAt === undefined ? undefined : Date.now() - startedAt;
      stepStarted.delete(id);
      const logArtifact =
        log && log.trim().length > 0
          ? trace?.artifact(`steps/${id}-log.txt`, log)
          : null;
      step.state = "done";
      step.detail = detail;
      step.extra = verbose ? tail(log, VERBOSE_TAIL) : undefined;
      paintLines(id);
      options.reporter?.done?.(id, detail);
      trace?.event("step_done", {
        step: id,
        label: step.label,
        ...(detail ? { detail } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(logArtifact ? { logPath: logArtifact.file } : {}),
      });
    },
    skip(id: string, detail?: string) {
      const step = find(id);
      const startedAt = stepStarted.get(id);
      const durationMs = startedAt === undefined ? undefined : Date.now() - startedAt;
      stepStarted.delete(id);
      step.state = "skipped";
      step.detail = detail;
      step.extra = undefined;
      paintLines(id);
      options.reporter?.skip?.(id, detail);
      trace?.event("step_skipped", {
        step: id,
        label: step.label,
        ...(detail ? { detail } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
    },
    fail(id: string, detail: string, log?: string) {
      const step = find(id);
      const startedAt = stepStarted.get(id);
      const durationMs = startedAt === undefined ? undefined : Date.now() - startedAt;
      stepStarted.delete(id);
      const logArtifact =
        log && log.trim().length > 0
          ? trace?.artifact(`steps/${id}-failure.log`, log)
          : null;
      step.state = "failed";
      step.detail = detail;
      step.extra = tail(log, verbose ? VERBOSE_TAIL : FAILURE_TAIL);
      paintLines(id);
      options.reporter?.fail?.(id, detail);
      trace?.event("step_failed", {
        step: id,
        label: step.label,
        message: detail,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(logArtifact ? { logPath: logArtifact.file } : {}),
      });
    },
  };
}
