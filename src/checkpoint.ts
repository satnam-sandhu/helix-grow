import fs from "node:fs";
import path from "node:path";

import type { JourneyRead } from "./rhumb.js";

export const CHECKPOINT_FILE = ".helix/grow-checkpoint.json";

export const INSTRUMENT_STEPS = ["plan", "journey", "funnels", "analytics", "sdk", "install", "track"] as const;

export type InstrumentStep = (typeof INSTRUMENT_STEPS)[number];

export type ImplementationKind = "instrumentation" | "experiment";

export type SavedRun = {
  implementation: ImplementationKind;
  id: string;
  projectId: string;
  completed: InstrumentStep[];
  journeyDocument?: unknown;
  journeyBrief?: string;
};

type CheckpointFile = { runs: SavedRun[] };

const INSTRUMENT_ID = "instrumentation";

export function readInstrumentation(
  dir: string,
  projectId: string,
): { journey: JourneyRead | null; completed: InstrumentStep[] } | null {
  const run = readRun(dir, "instrumentation", INSTRUMENT_ID);
  if (!run || run.projectId !== projectId) return null;
  return { journey: journeyFrom(run), completed: run.completed };
}

export function saveInstrumentation(
  dir: string,
  input: { projectId: string; completed: InstrumentStep[]; journey?: JourneyRead | null },
): void {
  const completed = INSTRUMENT_STEPS.filter((step) => input.completed.includes(step));
  const run: SavedRun = {
    implementation: "instrumentation",
    id: INSTRUMENT_ID,
    projectId: input.projectId,
    completed,
  };
  if (input.journey) {
    run.journeyDocument = input.journey.document;
    run.journeyBrief = input.journey.brief;
  }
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

function readRun(dir: string, implementation: ImplementationKind, id: string): SavedRun | null {
  const match = readFile(path.join(dir, CHECKPOINT_FILE)).runs.find(
    (run) => run.implementation === implementation && run.id === id,
  );
  return match ?? null;
}

function writeRun(dir: string, run: SavedRun): void {
  const file = path.join(dir, CHECKPOINT_FILE);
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
  return saved;
}
