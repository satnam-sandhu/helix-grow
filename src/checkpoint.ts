import fs from "node:fs";
import path from "node:path";

import { ensureHelixGitignored } from "./gitignore.js";
import type { JourneyRead } from "./rhumb.js";

export const CHECKPOINT_FILE = ".helix/grow-checkpoint.json";

export const INSTRUMENT_STEPS = [
  "plan",
  "journey",
  "funnels",
  "analytics",
  "sdk",
  "install",
  "track",
  "commit",
  "report",
] as const;

export type InstrumentStep = (typeof INSTRUMENT_STEPS)[number];

export type ImplementationKind = "instrumentation" | "experiment";

export type SavedRun = {
  implementation: ImplementationKind;
  id: string;
  projectId: string;
  completed: InstrumentStep[];
  journeyDocument?: unknown;
  journeyBrief?: string;
  branch?: string;
  commit?: string;
  gatewayRunId?: string;
  /** Approved plan event names already verified in application source. */
  trackedEvents?: string[];
  /** Approved event names that passed full repo validation. */
  validatedEvents?: string[];
  /** Deterministic plan edit ids already applied. */
  appliedEdits?: string[];
  /** Explicit fallback task ids already finished. */
  appliedFallbacks?: string[];
  /** Hash of the approved plan written with this run. */
  planHash?: string;
  /** OpenCode session continued across implementation batches. */
  opencodeSessionId?: string;
};

type CheckpointFile = { runs: SavedRun[] };

const INSTRUMENT_ID = "instrumentation";

export function readInstrumentation(
  dir: string,
  projectId: string,
): {
  journey: JourneyRead | null;
  completed: InstrumentStep[];
  trackedEvents: string[];
  validatedEvents: string[];
  appliedEdits: string[];
  appliedFallbacks: string[];
  planHash: string | null;
  opencodeSessionId: string | null;
} | null {
  const run = readRun(dir, "instrumentation", INSTRUMENT_ID);
  if (!run || run.projectId !== projectId) return null;
  return {
    journey: journeyFrom(run),
    completed: run.completed,
    trackedEvents: run.trackedEvents ?? [],
    validatedEvents: run.validatedEvents ?? [],
    appliedEdits: run.appliedEdits ?? [],
    appliedFallbacks: run.appliedFallbacks ?? [],
    planHash: run.planHash ?? null,
    opencodeSessionId: run.opencodeSessionId ?? null,
  };
}

export function saveInstrumentation(
  dir: string,
  input: {
    projectId: string;
    completed: InstrumentStep[];
    journey?: JourneyRead | null;
    trackedEvents?: string[];
    validatedEvents?: string[];
    appliedEdits?: string[];
    appliedFallbacks?: string[];
    planHash?: string | null;
    opencodeSessionId?: string | null;
  },
): void {
  const completed = INSTRUMENT_STEPS.filter((step) => input.completed.includes(step));
  const existing = readRun(dir, "instrumentation", INSTRUMENT_ID);
  const planHash = input.planHash ?? existing?.planHash;
  const trackedEvents =
    input.trackedEvents !== undefined ? input.trackedEvents : existing?.trackedEvents;
  const validatedEvents =
    input.validatedEvents !== undefined ? input.validatedEvents : existing?.validatedEvents;
  const appliedEdits =
    input.appliedEdits !== undefined ? input.appliedEdits : existing?.appliedEdits;
  const appliedFallbacks =
    input.appliedFallbacks !== undefined
      ? input.appliedFallbacks
      : existing?.appliedFallbacks;
  const opencodeSessionId =
    input.opencodeSessionId !== undefined
      ? input.opencodeSessionId
      : existing?.opencodeSessionId;
  const run: SavedRun = {
    implementation: "instrumentation",
    id: INSTRUMENT_ID,
    projectId: input.projectId,
    completed,
  };
  if (input.journey) {
    run.journeyDocument = input.journey.document;
    run.journeyBrief = input.journey.brief;
  } else if (existing?.journeyDocument !== undefined) {
    run.journeyDocument = existing.journeyDocument;
    if (typeof existing.journeyBrief === "string") run.journeyBrief = existing.journeyBrief;
  }
  if (trackedEvents && trackedEvents.length > 0) {
    run.trackedEvents = [...new Set(trackedEvents)];
  }
  if (validatedEvents && validatedEvents.length > 0) {
    run.validatedEvents = [...new Set(validatedEvents)];
  }
  if (appliedEdits && appliedEdits.length > 0) {
    run.appliedEdits = [...new Set(appliedEdits)];
  }
  if (appliedFallbacks && appliedFallbacks.length > 0) {
    run.appliedFallbacks = [...new Set(appliedFallbacks)];
  }
  if (planHash) run.planHash = planHash;
  if (opencodeSessionId) run.opencodeSessionId = opencodeSessionId;
  writeRun(dir, run);
}

export function clearInstrumentation(dir: string): void {
  const file = path.join(dir, CHECKPOINT_FILE);
  const body = readFile(file);
  const runs = body.runs.filter((run) => run.implementation !== "instrumentation");
  if (runs.length === 0) {
    fs.rmSync(file, { force: true });
    return;
  }
  writeFile(file, { runs });
}

export function readExperiment(
  dir: string,
  projectId: string,
  experimentId: string,
): {
  journey: JourneyRead | null;
  completed: InstrumentStep[];
  branch: string | null;
  commit: string | null;
  gatewayRunId: string | null;
} | null {
  const run = readRun(dir, "experiment", experimentId);
  if (!run || run.projectId !== projectId) return null;
  return {
    journey: journeyFrom(run),
    completed: run.completed,
    branch: run.branch ?? null,
    commit: run.commit ?? null,
    gatewayRunId: run.gatewayRunId ?? null,
  };
}

export function saveExperiment(
  dir: string,
  input: {
    projectId: string;
    experimentId: string;
    completed: InstrumentStep[];
    journey?: JourneyRead | null;
    branch?: string | null;
    commit?: string | null;
    gatewayRunId?: string | null;
  },
): void {
  const completed = INSTRUMENT_STEPS.filter((step) => input.completed.includes(step));
  const run: SavedRun = {
    implementation: "experiment",
    id: input.experimentId,
    projectId: input.projectId,
    completed,
  };
  if (input.journey) {
    run.journeyDocument = input.journey.document;
    run.journeyBrief = input.journey.brief;
  }
  if (input.branch) run.branch = input.branch;
  if (input.commit) run.commit = input.commit;
  if (input.gatewayRunId) run.gatewayRunId = input.gatewayRunId;
  writeRun(dir, run);
}

function readRun(dir: string, implementation: ImplementationKind, id: string): SavedRun | null {
  const match = readFile(path.join(dir, CHECKPOINT_FILE)).runs.find(
    (run) => run.implementation === implementation && run.id === id,
  );
  return match ?? null;
}

function writeRun(dir: string, run: SavedRun): void {
  const file = path.join(dir, CHECKPOINT_FILE);
  ensureHelixGitignored(dir);
  const body = readFile(file);
  const runs = body.runs.filter((item) => !(item.implementation === run.implementation && item.id === run.id));
  runs.push(run);
  writeFile(file, { runs });
}

function journeyFrom(run: SavedRun): JourneyRead | null {
  if (run.journeyDocument === undefined || typeof run.journeyBrief !== "string" || run.journeyBrief.length === 0) {
    return null;
  }
  return { document: run.journeyDocument, brief: run.journeyBrief };
}

function readFile(file: string): CheckpointFile {
  if (!fs.existsSync(file)) return { runs: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object") return { runs: [] };
    const runs = (parsed as { runs?: unknown }).runs;
    if (!Array.isArray(runs)) return { runs: [] };
    return { runs: runs.map(normalizeRun).filter((run): run is SavedRun => run !== null) };
  } catch {
    return { runs: [] };
  }
}

function writeFile(file: string, body: CheckpointFile): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

function normalizeRun(value: unknown): SavedRun | null {
  if (!value || typeof value !== "object") return null;
  const run = value as Record<string, unknown>;
  if (run.implementation !== "instrumentation" && run.implementation !== "experiment") return null;
  if (typeof run.id !== "string" || run.id.length === 0) return null;
  if (typeof run.projectId !== "string" || run.projectId.length === 0) return null;
  const completed = Array.isArray(run.completed)
    ? INSTRUMENT_STEPS.filter((step) => (run.completed as unknown[]).includes(step))
    : [];
  const saved: SavedRun = {
    implementation: run.implementation,
    id: run.id,
    projectId: run.projectId,
    completed,
  };
  if ("journeyDocument" in run) saved.journeyDocument = run.journeyDocument;
  if (typeof run.journeyBrief === "string") saved.journeyBrief = run.journeyBrief;
  if (typeof run.branch === "string" && run.branch.trim()) saved.branch = run.branch.trim();
  if (typeof run.commit === "string" && run.commit.trim()) saved.commit = run.commit.trim();
  if (typeof run.gatewayRunId === "string" && run.gatewayRunId.trim()) {
    saved.gatewayRunId = run.gatewayRunId.trim();
  }
  if (typeof run.planHash === "string" && run.planHash.trim()) {
    saved.planHash = run.planHash.trim();
  }
  if (Array.isArray(run.trackedEvents)) {
    const events = [...new Set(run.trackedEvents
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean))];
    if (events.length > 0) saved.trackedEvents = events;
  }
  if (Array.isArray(run.validatedEvents)) {
    const events = [...new Set(run.validatedEvents
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean))];
    if (events.length > 0) saved.validatedEvents = events;
  }
  if (Array.isArray(run.appliedEdits)) {
    const edits = [...new Set(run.appliedEdits
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean))];
    if (edits.length > 0) saved.appliedEdits = edits;
  }
  if (Array.isArray(run.appliedFallbacks)) {
    const fallbacks = [...new Set(run.appliedFallbacks
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean))];
    if (fallbacks.length > 0) saved.appliedFallbacks = fallbacks;
  }
  if (typeof run.opencodeSessionId === "string" && run.opencodeSessionId.trim()) {
    saved.opencodeSessionId = run.opencodeSessionId.trim();
  }
  return saved;
}
