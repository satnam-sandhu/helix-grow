import fs from "node:fs";
import path from "node:path";

import type { GlobalFlags } from "./args.js";
import { saveInstrumentation, readInstrumentation, type InstrumentStep } from "./checkpoint.js";
import { ApiError, createClient, type HelixClient } from "./client.js";
import { refreshSession } from "./session-refresh.js";
import { writeConfig, type GrowConfig } from "./config.js";
import { detectInstrumentation, describeInstrumentation, type InstrumentationDetection } from "./instrumentation.js";
import { installRoot, launchOpenCode, readOpenCodeLaunch, type SpawnCommand } from "./init.js";
import type { IO } from "./output.js";
import {
  PLAN_FILE,
  completePlan,
  planBrief,
  planScope,
  readApprovedPlan,
  readModelPlan,
  renderPlan,
  writePlan,
  type InstrumentationPlan,
  type ModelPlan,
  type PlanMode,
} from "./plan.js";
import { readJourney, summarizeJourney, type JourneyRead } from "./rhumb.js";
import { findProject, type ProjectMatch, type WhoAmI } from "./session.js";
import { LoggedError, beginRun, toolLog, type RunReporter } from "./tui.js";

export type Prepared = {
  dir: string;
  config: GrowConfig;
  client: HelixClient;
  plan: InstrumentationPlan;
  journey: JourneyRead | null;
  completed: InstrumentStep[];
  trackedEvents: string[];
  resumed: boolean;
};

export async function prepareSetup(input: {
  io: IO;
  flags: GlobalFlags;
  client: HelixClient;
  config: GrowConfig;
  file: string;
  apiUrl: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  fetchImpl?: typeof fetch;
  lookupBin: (name: string) => Promise<string | null>;
  spawnCommand?: SpawnCommand;
  requireOpenCode: boolean;
  reporter?: RunReporter;
}): Promise<Prepared | { exitCode: number }> {
  const quiet = input.flags.json;
  const me = await input.client.whoami();
  const ready = readyProjects(me);
  if (ready.length === 0) {
    return stop(
      input.io,
      quiet,
      "No project has Product DNA complete. Finish Product DNA in Helix, then run grow init again.",
    );
  }
  const hintedDir = installRoot(input.flags.installDir, input.cwd);
  const requested = input.flags.project?.trim();
  if (requested) {
    const known = findProject(me, requested);
    if (!known) {
      return stop(
        input.io,
        quiet,
        `Project ${requested} is not in your Helix account. Run grow project list.`,
      );
    }
    if (!known.project.productDnaComplete) {
      return stop(input.io, quiet, `Product DNA for ${known.project.name} is not complete.`);
    }
  }
  const linkedPlan = readApprovedPlan(hintedDir);
  const linked =
    linkedPlan && (!requested || linkedPlan.projectId === requested)
      ? ready.find((match) => match.project.id === linkedPlan.projectId)
      : undefined;

  let selected: ProjectMatch;
  let dir: string;
  if (linked) {
    selected = linked;
    dir = hintedDir;
  } else {
    const chosen = await selectProject(input.io, input.flags, input.config, ready);
    if (typeof chosen === "number") return { exitCode: chosen };
    selected = chosen;
    const confirmed = await confirmRepo(
      input.io,
      input.flags,
      selected.project.name,
      input.flags.installDir,
      input.cwd,
    );
    if (typeof confirmed === "number") return { exitCode: confirmed };
    dir = confirmed;
  }

  const config: GrowConfig = {
    ...input.config,
    apiUrl: input.apiUrl,
    projectId: selected.project.id,
    orgId: selected.org.id,
  };
  writeConfig(input.file, config);
  const client = createClient({
    apiUrl: input.apiUrl,
    accessToken: config.accessToken,
    auth: config.tokenType === "bearer" ? "bearer" : "cookie",
    fetchImpl: input.fetchImpl,
    onUnauthorized: async () => {
      if (config.tokenType !== "bearer" || !config.refreshToken || !config.clientId) return null;
      const updated = await refreshSession(config, input.file, input.apiUrl, input.fetchImpl, {
        force: true,
      });
      Object.assign(config, updated);
      return updated.accessToken ?? null;
    },
  });

  if (input.requireOpenCode && !(await input.lookupBin("opencode"))) {
    throw new Error("opencode is not on PATH.");
  }

  const saved = readApprovedPlan(dir);
  if (saved && saved.projectId === selected.project.id) {
    const resumed = await resumePlan({
      io: input.io,
      quiet,
      client,
      dir,
      projectId: selected.project.id,
      plan: saved,
      reporter: input.reporter,
    });
    return { dir, config, client, ...resumed };
  }

  const dna = asRecord(await client.get(`/projects/${selected.project.id}/product-dna`));
  if (dna.complete !== true) {
    return stop(input.io, quiet, "Product DNA for this project is not complete.");
  }
  const answers = stringMap(dna.answers);
  const planTier = typeof dna.plan_tier === "string" ? dna.plan_tier : selected.org.planTier;
  const instrumentation = detectInstrumentation(dir);
  let mode: PlanMode = "instrument";
  if (instrumentation.providers.length > 0) {
    if (!quiet) {
      input.io.stdout(`Existing instrumentation detected.\n${describeInstrumentation(instrumentation)}\n\n`);
    }
    mode = (await chooseMigration(input.io, input.flags, instrumentation)) ? "migrate" : "funnels-only";
  }
  const view = beginRun(input.io, {
    title: "Planning",
    steps: [
      { id: "check", label: "Checking instrumentation" },
      { id: "map", label: "Mapping routes" },
      { id: "draft", label: "Drafting the plan" },
    ],
    json: quiet,
    verbose: input.flags.verbose,
    tty: input.io.tty,
    reporter: input.reporter,
  });
  view.done("check", detectionLabel(instrumentation));

  view.start("map");
  let journey: JourneyRead;
  try {
    journey = await readJourney({
      cwd: dir,
      env: input.env,
      spawnCommand: input.spawnCommand,
    });
  } catch (err) {
    const failure = describe(err);
    view.fail("map", failure.message, failure.log);
    return failed(quiet, failure.message);
  }
  view.done("map");

  view.start("draft");
  let plan: InstrumentationPlan;
  try {
    const model = await draftPlan({
      client,
      projectId: selected.project.id,
      dir,
      env: input.env,
      spawnCommand: input.spawnCommand,
      scope: planScope(planTier),
      mode,
      existing: instrumentation,
      answers,
      journey: journey.brief,
      redact: (token) => view.redact(token),
    });
    plan = completePlan({
      mode,
      planTier,
      projectId: selected.project.id,
      projectName: selected.project.name,
      answers,
      journey: journey.document,
      model,
      existing: instrumentation,
    });
  } catch (err) {
    const failure = describe(err);
    view.fail("draft", failure.message, failure.log);
    return failed(quiet, failure.message);
  }
  view.done("draft");

  if (!quiet) input.io.stdout(`${renderPlan(plan)}\n\n`);
  writePlan(dir, plan);
  const completed: InstrumentStep[] = ["plan"];
  const trackedEvents: string[] = [];
  saveInstrumentation(dir, { projectId: selected.project.id, completed, journey, trackedEvents });
  return { dir, config, client, plan, journey, completed, trackedEvents, resumed: false };
}

async function chooseMigration(
  io: IO,
  flags: GlobalFlags,
  detection: InstrumentationDetection,
): Promise<boolean> {
  const names = detection.providers.map((provider) => provider.name).join(", ");
  if (flags.yes) return true;
  const answer = (
    await ask(
      io,
      `Found ${names}. Migrate this repository to Helix Cauldron? Answer yes to replace it and fill gaps, or no to keep it and only save funnels: `,
    )
  ).toLowerCase();
  return answer === "yes" || answer === "y";
}

function detectionLabel(detection: InstrumentationDetection): string {
  if (detection.providers.length === 0) return detection.cauldron ? "Cauldron only" : "None found";
  return detection.providers.map((provider) => provider.name).join(", ");
}

async function resumePlan(input: {
  io: IO;
  quiet: boolean;
  client: HelixClient;
  dir: string;
  projectId: string;
  plan: InstrumentationPlan;
  reporter?: RunReporter;
}): Promise<{
  plan: InstrumentationPlan;
  journey: JourneyRead | null;
  completed: InstrumentStep[];
  trackedEvents: string[];
  resumed: boolean;
}> {
  const stored = readInstrumentation(input.dir, input.projectId);
  const trackedEvents = stored?.trackedEvents ?? [];
  let completed: InstrumentStep[] = stored ? [...stored.completed] : ["plan"];
  if (!completed.includes("plan")) completed = ["plan", ...completed];
  let journey = stored?.journey ?? null;
  if (!journey && completed.includes("journey")) {
    completed = completed.filter((step) => step !== "journey");
  }
  if (!journey) {
    journey = await loadStoredJourney(input.client, input.projectId);
    if (journey && !completed.includes("journey")) completed = [...completed, "journey"];
  }
  saveInstrumentation(input.dir, { projectId: input.projectId, completed, journey, trackedEvents });
  if (!input.quiet) {
    input.io.stdout(`Resuming the approved plan for ${input.plan.projectName} in ${input.dir}.\n`);
  }
  const view = beginRun(input.io, {
    title: "Planning",
    steps: [
      { id: "map", label: "Mapping routes" },
      { id: "draft", label: "Drafting the plan" },
    ],
    json: input.quiet,
    tty: input.io.tty,
    reporter: input.reporter,
  });
  view.skip("map", "Already approved");
  view.skip("draft", "Already approved");
  return { plan: input.plan, journey, completed, trackedEvents, resumed: true };
}

async function loadStoredJourney(client: HelixClient, projectId: string): Promise<JourneyRead | null> {
  let body: unknown;
  try {
    body = await client.get(`/projects/${projectId}/journeys`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`The saved journey map could not be read. ${message}`);
  }
  if (!body || typeof body !== "object") return null;
  const document = (body as { document?: unknown }).document;
  if (!document || typeof document !== "object") return null;
  return { document, brief: summarizeJourney(JSON.stringify(document)) };
}

async function draftPlan(input: {
  client: HelixClient;
  projectId: string;
  dir: string;
  env: NodeJS.ProcessEnv;
  spawnCommand?: SpawnCommand;
  scope: "core" | "full";
  mode: PlanMode;
  existing: InstrumentationDetection;
  answers: Record<string, string>;
  journey: string;
  redact: (token: string) => void;
}): Promise<ModelPlan> {
  const gateway = asRecord(
    await input.client.post(`/projects/${input.projectId}/grow/gateway-token`, { purpose: "init" }),
  );
  const token = requiredField(gateway, "token");
  const runId = requiredField(gateway, "run_id");
  const launch = readOpenCodeLaunch(gateway);
  input.redact(token);
  let result;
  try {
    result = await launchOpenCode({
      cwd: input.dir,
      env: input.env,
      model: launch.model,
      providers: launch.providers,
      apiKeyEnv: launch.apiKeyEnv,
      clearEnv: launch.clearEnv,
      token,
      stage: "plan",
      planFile: PLAN_FILE,
      prompt: planBrief({
        mode: input.mode,
        scope: input.scope,
        existing: input.existing,
        answers: input.answers,
        journey: input.journey,
        planFile: PLAN_FILE,
      }),
      spawnCommand: input.spawnCommand,
    });
  } finally {
    await input.client
      .post(`/projects/${input.projectId}/grow/gateway-token/${runId}/expire`, {})
      .catch(() => undefined);
  }
  if (!result || result.code !== 0) {
    throw new LoggedError(`OpenCode exited ${result?.code ?? 1}.`, result ? toolLog(result) : "");
  }
  const file = path.join(input.dir, PLAN_FILE);
  if (!fs.existsSync(file)) {
    throw new LoggedError("OpenCode did not write an instrumentation plan.", toolLog(result));
  }
  return readModelPlan(fs.readFileSync(file, "utf8"));
}

function describe(err: unknown): { message: string; log?: string } {
  const message = err instanceof Error ? err.message : String(err);
  return { message, log: err instanceof LoggedError ? err.log : undefined };
}

function failed(json: boolean, message: string): { exitCode: number } {
  if (json) throw new Error(message);
  return { exitCode: 1 };
}

function requiredField(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Helix response is missing ${name}.`);
  }
  return value.trim();
}

export function readyProjects(me: WhoAmI): ProjectMatch[] {
  const ready: ProjectMatch[] = [];
  for (const org of me.organizations) {
    for (const project of org.projects) {
      if (project.productDnaComplete) ready.push({ org, project });
    }
  }
  return ready;
}

async function selectProject(
  io: IO,
  flags: GlobalFlags,
  config: GrowConfig,
  ready: ProjectMatch[],
): Promise<ProjectMatch | number> {
  if (flags.project) {
    const requested = ready.find((match) => match.project.id === flags.project);
    if (requested) return requested;
    return stop(io, flags.json, `Project ${flags.project} is not ready. Run grow project list.`).exitCode;
  }
  if (flags.yes) {
    const saved = config.projectId
      ? ready.find((match) => match.project.id === config.projectId)
      : undefined;
    if (saved) return saved;
    if (ready.length === 1) return ready[0];
    return stop(
      io,
      flags.json,
      "Several projects have Product DNA complete. Pass --project <id>.",
    ).exitCode;
  }
  const lines = ["Projects with Product DNA complete", ""];
  ready.forEach((match, index) => {
    const tier = match.org.planTier ?? "free";
    lines.push(`  ${index + 1}  ${match.project.name}    ${match.org.name}    ${tier}`);
  });
  if (!flags.json) io.stdout(`${lines.join("\n")}\n`);
  const raw = await ask(io, "Select a project: ");
  const choice = Number(raw);
  if (!Number.isInteger(choice) || choice < 1 || choice > ready.length) {
    return stop(io, flags.json, "Select a project by its number.").exitCode;
  }
  return ready[choice - 1];
}

async function confirmRepo(
  io: IO,
  flags: GlobalFlags,
  projectName: string,
  installDir: string | undefined,
  cwd: string,
): Promise<string | number> {
  const candidate = installRoot(installDir, cwd);
  if (flags.yes) return candidate;
  if (!flags.json) io.stdout(`Link ${projectName} to this repository?\n  ${candidate}\n`);
  const answer = (await ask(io, "Answer yes or no: ")).toLowerCase();
  if (answer === "yes" || answer === "y") return candidate;
  if (!flags.json) {
    io.stdout("Give me the path to the repository, or run grow init from inside it.\n");
  }
  const given = await ask(io, "Path: ");
  if (!given) {
    return stop(io, flags.json, "Give me the path to the repository, or run grow init from inside it.").exitCode;
  }
  const resolved = path.resolve(given);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return stop(io, flags.json, `${resolved} is not a directory.`).exitCode;
  }
  return resolved;
}

function stop(io: IO, json: boolean, message: string): { exitCode: number } {
  if (json) throw new Error(message);
  io.stdout(`${message.endsWith("\n") ? message : `${message}\n`}`);
  return { exitCode: 1 };
}

async function ask(io: IO, question: string): Promise<string> {
  if (!io.prompt) {
    throw new Error("Run this command in a terminal so it can ask questions, or pass --yes.");
  }
  return (await io.prompt(question)).trim();
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    throw new Error("Helix returned an empty response.");
  }
  return value as Record<string, unknown>;
}

function stringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === "string" && item.trim().length > 0) out[key] = item.trim();
  }
  return out;
}
