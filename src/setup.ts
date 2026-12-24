import fs from "node:fs";
import path from "node:path";

import type { GlobalFlags } from "./args.js";
import { saveInstrumentation, readInstrumentation, type InstrumentStep } from "./checkpoint.js";
import { ApiError, createClient, type HelixClient } from "./client.js";
import { ensureHelixGitignored } from "./gitignore.js";
import { refreshSession } from "./session-refresh.js";
import { writeConfig, type GrowConfig } from "./config.js";
import { detectInstrumentation, describeInstrumentation, type InstrumentationDetection } from "./instrumentation.js";
import { buildExistingInventory } from "./plan-inventory.js";
import {
  detectFramework,
  envNames,
  installRoot,
  launchOpenCode,
  readOpenCodeLaunch,
  type SpawnCommand,
} from "./init.js";
import { applyMigrationRecipe } from "./migration-recipe.js";
import { openCodeMissingMessage, resolveOpenCode } from "./opencode.js";
import type { IO } from "./output.js";
import {
  PLAN_FILE,
  completePlan,
  planBrief,
  planHashForBody,
  planRevisionBrief,
  planScope,
  readApprovedPlan,
  readModelPlan,
  renderPlan,
  writePlan,
  type InstrumentationPlan,
  type ModelPlan,
  type PlanBriefInput,
  type PlanMode,
  type PlanPolicyRef,
  type PlanRouteMeta,
} from "./plan.js";
import { criticScorePlan, validatePlan } from "./plan-validate.js";
import { resolvePolicy, routePolicy, type Policy, type PolicySignals } from "./policy.js";
import {
  eventMappableRequirements,
  fetchPlanRequirementsOptional,
  requiredEventConcepts,
  type PlanRequirementsPayload,
} from "./plan-requirements.js";
import { scanRepoEvidence, type RepoEvidence } from "./repo-scan.js";
import { writePlanEvidence } from "./plan-evidence.js";
import { readJourney, summarizeJourney, type JourneyRead } from "./rhumb.js";
import { findProject, type ProjectMatch, type WhoAmI } from "./session.js";
import { LoggedError, beginRun, toolLog, type RunReporter } from "./tui.js";
import type { RunTrace } from "./trace.js";

export type Prepared = {
  dir: string;
  config: GrowConfig;
  client: HelixClient;
  plan: InstrumentationPlan;
  journey: JourneyRead | null;
  completed: InstrumentStep[];
  trackedEvents: string[];
  validatedEvents: string[];
  opencodeSessionId: string | null;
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
  lookupBin?: (name: string) => Promise<string | null>;
  spawnCommand?: SpawnCommand;
  requireOpenCode: boolean;
  reporter?: RunReporter;
  trace?: RunTrace;
}): Promise<Prepared | { exitCode: number }> {
  const quiet = input.flags.json;
  const hintedDir = installRoot(input.flags.installDir, input.cwd);
  if (input.flags.apply && !fs.existsSync(path.join(hintedDir, PLAN_FILE))) {
    return stop(
      input.io,
      quiet,
      `No approved plan found in ${hintedDir}. Run grow init --plan-only first.`,
    );
  }
  const me = await input.client.whoami();
  const ready = readyProjects(me);
  if (ready.length === 0) {
    return stop(
      input.io,
      quiet,
      "No project has Product DNA complete. Finish Product DNA in Helix, then run grow init again.",
    );
  }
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

  ensureHelixGitignored(dir);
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

  if (input.requireOpenCode) {
    let opencode;
    try {
      opencode = await resolveOpenCode({ env: input.env, lookupBin: input.lookupBin });
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : String(err));
    }
    if (!opencode) {
      throw new Error(openCodeMissingMessage());
    }
  }

  const saved = readApprovedPlan(dir);
  if (input.flags.apply) {
    const gateError = applyGateError(dir, saved, selected.project.id);
    if (gateError) return stop(input.io, quiet, gateError);
  }
  const savedMatches = Boolean(saved && saved.projectId === selected.project.id);
  if (savedMatches && saved) {
    try {
      const requirements = await fetchPlanRequirementsOptional(
        client,
        selected.project.id,
      );
      if (requirements) {
        const checkpoint = readInstrumentation(dir, selected.project.id);
        const validation = validatePlan(saved, {
          dir,
          requiredConcepts: requiredEventConcepts(requirements),
          requirementsHash: requirements.requirements_hash,
          appliedEditIds: checkpoint?.appliedEdits ?? [],
        });
        if (!validation.ok) {
          return stop(
            input.io,
            quiet,
            `Saved plan no longer matches current KPI requirements: ${validation.errors.join("; ")} Re-run grow init --plan-only.`,
          );
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return stop(input.io, quiet, `Could not verify saved plan requirements: ${message}`);
    }
  }
  if (saved && saved.projectId === selected.project.id && !input.flags.apply && !input.flags.planOnly) {
    const resumed = await resumePlan({
      io: input.io,
      quiet,
      client,
      dir,
      projectId: selected.project.id,
      plan: saved,
      reporter: input.reporter,
      trace: input.trace,
    });
    return { dir, config, client, ...resumed };
  }
  if (saved && saved.projectId === selected.project.id && input.flags.apply) {
    const resumed = await resumePlan({
      io: input.io,
      quiet,
      client,
      dir,
      projectId: selected.project.id,
      plan: saved,
      reporter: input.reporter,
      trace: input.trace,
    });
    return { dir, config, client, ...resumed };
  }

  const dna = asRecord(await client.get(`/projects/${selected.project.id}/product-dna`));
  if (dna.complete !== true) {
    return stop(input.io, quiet, "Product DNA for this project is not complete.");
  }
  const answers = stringMap(dna.answers);
  const planTier = typeof dna.plan_tier === "string" ? dna.plan_tier : selected.org.planTier;
  let requirements: PlanRequirementsPayload | null;
  try {
    requirements = await fetchPlanRequirementsOptional(
      client,
      selected.project.id,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return stop(input.io, quiet, `Could not read KPI requirements for planning: ${message}`);
  }
  const requiredConcepts = requirements
    ? eventMappableRequirements(requirements)
    : [];
  const requiredConceptIds = requirements
    ? requiredEventConcepts(requirements)
    : [];
  const instrumentation = detectInstrumentation(dir);
  let mode: PlanMode = "instrument";
  let existingChoice: "migrate" | "keep" | null = null;
  if (instrumentation.providers.length > 0) {
    if (!quiet) {
      input.io.stdout(`Existing instrumentation detected.\n${describeInstrumentation(instrumentation)}\n\n`);
    }
    const migrate = await chooseMigration(input.io, input.flags, instrumentation);
    existingChoice = migrate ? "migrate" : "keep";
    mode = migrate ? "migrate" : "funnels-only";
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
    trace: input.trace,
  });
  view.done("check", detectionLabel(instrumentation));

  view.start("map");
  let journey: JourneyRead;
  try {
    journey = await readJourney({
      cwd: dir,
      env: input.env,
      spawnCommand: input.spawnCommand,
      onWarning: (warning) =>
        input.trace?.event("rhumb_warning", {
          message: warning.message,
          rev: warning.rev ?? null,
        }),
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
    const evidence = scanRepoEvidence(dir);
    const inventory = buildExistingInventory(evidence);
    let framework = "node";
    try {
      framework = detectFramework(
        JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<
          string,
          unknown
        >,
      );
    } catch {
      framework = "node";
    }
    const sdkEnv = envNames(framework);
    const evidenceFile = writePlanEvidence(dir, {
      evidence,
      journeyComplete: journey.completeBrief ?? journey.brief,
    });
    input.trace?.event("plan_evidence_written", {
      path: path.join(dir, evidenceFile),
      filesScanned: evidence.filesScanned,
      routes: evidence.routes.length,
      existingCalls: evidence.existingCalls.length,
      surfaces: evidence.surfaces.length,
    });
    const policy = resolvePolicy(dir);
    const journeyAvailable = journeyMapAvailable(journey.document);
    const sourceReadable =
      fs.existsSync(path.join(dir, "package.json")) ||
      evidence.filesScanned > 0 ||
      journeyAvailable;
    const signals: PolicySignals = {
      hasExistingInstrumentation: instrumentation.providers.length > 0,
      sourceReadable,
      journeyMapAvailable: journeyAvailable,
      wouldInventRequirements: !sourceReadable && !journeyAvailable,
      userMigratesExisting: existingChoice === "migrate",
      userKeepsExistingInstrumentation: existingChoice === "keep",
    };
    const decision = routePolicy(signals, policy);
    const mappedMode = modeForPlaybook(decision.playbook);
    if (mappedMode) mode = mappedMode;
    const policyRef: PlanPolicyRef = {
      name: policy.metadata.files.length > 0 ? "overlay" : "default",
      version: policy.version,
    };
    const routeMeta: PlanRouteMeta = {
      signals,
      playbook: decision.playbook,
      ...(decision.vagueness !== undefined ? { vagueness: decision.vagueness } : {}),
      ...(decision.why !== undefined ? { why: decision.why } : {}),
      ruleId: decision.ruleId,
    };
    const existingEventNames =
      mode === "funnels-only" ? existingNamesFromEvidence(evidence) : undefined;
    const briefInput: PlanBriefInput = {
      mode,
      scope: planScope(planTier),
      existing: instrumentation,
      answers,
      journey: journey.brief,
      planFile: PLAN_FILE,
      evidence,
      evidenceFile,
      playbook: playbookText(policy, decision.playbook),
      requiredConcepts,
      ...(requirements ? { requirementsHash: requirements.requirements_hash } : {}),
      planVersion: 3,
      existingInventory: inventory,
      existingEventNames: inventory.eventNames,
      sdkEnv,
    };
    // Strict critic blocking is a plan-mode gate (--plan-only and --apply).
    // Normal interactive init still records critic metadata and proceeds when
    // hard validation passes, preserving the existing no-approval-prompt UX.
    const strictCritic = input.flags.planOnly === true;
    const criticEnabled = policy.gates.critic.enabled !== false;
    const minScore = policy.gates.critic.minScore;
    const maxRevisions = Math.max(0, Math.floor(policy.gates.critic.maxRevisions ?? 1));
    let prompt = planBrief(briefInput);
    let revisionCount = 0;
    while (true) {
      const attempt = revisionCount + 1;
      const model = await draftPlan({
        client,
        projectId: selected.project.id,
        dir,
        env: input.env,
        spawnCommand: input.spawnCommand,
        prompt,
        attempt,
        trace: input.trace,
        redact: (token) => view.redact(token),
      });
      let candidate: InstrumentationPlan | null = null;
      let errors: string[] = [];
      try {
        candidate = completePlan({
          mode,
          planTier,
          projectId: selected.project.id,
          projectName: selected.project.name,
          answers,
          journey: journey.document,
          model,
          existing: instrumentation,
          existingInventory: inventory,
          existingEventNames: inventory.eventNames,
          planVersion: 3,
          policy: policyRef,
          route: routeMeta,
          ...(requirements
            ? {
                requiredConcepts: requiredConceptIds,
                requirementsHash: requirements.requirements_hash,
              }
            : {}),
        });
        applyMigrationRecipe(candidate, dir);
        const validation = validatePlan(candidate, {
          dir,
          existingEventNames:
            existingEventNames ?? inventory.eventNames,
          ...(requirements
            ? {
                requiredConcepts: requiredConceptIds,
                requirementsHash: requirements.requirements_hash,
              }
            : {}),
        });
        if (!validation.ok) errors = validation.errors;
      } catch (err) {
        errors = [err instanceof Error ? err.message : String(err)];
      }
      if (candidate && errors.length === 0) {
        const critic = criticScorePlan(candidate, { minScore });
        candidate.critic = critic;
        const failsGate = strictCritic && criticEnabled && !critic.passed;
        if (!failsGate) {
          plan = candidate;
          input.trace?.event("plan_accepted", {
            attempt,
            mode: candidate.mode,
            events: candidate.events.length,
            funnels: candidate.funnels.length,
            critic,
          });
          break;
        }
        errors =
          critic.findings.length > 0
            ? critic.findings.map((finding) => `Critic: ${finding}`)
            : [`Critic score ${critic.score} is below ${minScore}.`];
      }
      input.trace?.event("plan_attempt_failed", {
        attempt,
        errors,
        candidateEvents: candidate?.events.length ?? null,
      });
      if (revisionCount >= maxRevisions) {
        if (candidate && errors.some((error) => error.startsWith("Critic:"))) {
          const findings = candidate.critic?.findings ?? errors;
          throw new Error(
            `Plan did not pass the critic gate (score ${candidate.critic?.score ?? 0} < ${minScore}): ${findings.join("; ")}`,
          );
        }
        const suffix =
          revisionCount > 0
            ? ` after ${revisionCount} revision${revisionCount === 1 ? "" : "s"}`
            : "";
        throw new Error(`Plan validation failed${suffix}: ${errors.join("; ")}`);
      }
      revisionCount += 1;
      prompt = planRevisionBrief({
        ...briefInput,
        errors,
        previous: JSON.stringify(candidate ?? model, null, 2),
        revision: revisionCount,
        maxRevisions,
      });
    }
  } catch (err) {
    const failure = describe(err);
    view.fail("draft", failure.message, failure.log);
    return failed(quiet, failure.message);
  }
  view.done("draft");

  if (!quiet) input.io.stdout(`${renderPlan(plan)}\n\n`);
  writePlan(dir, plan);
  input.trace?.event("plan_written", {
    planHash: plan.planHash ?? null,
    mode: plan.mode,
    events: plan.events.length,
    funnels: plan.funnels.length,
    policy: plan.policy ?? null,
    route: plan.route?.playbook ?? null,
    critic: plan.critic ?? null,
  });
  input.trace?.updateManifest({
    projectId: selected.project.id,
    mode: plan.mode,
    planHash: plan.planHash ?? null,
    plannedEvents: plan.events.length,
    funnels: plan.funnels.length,
  });
  const completed: InstrumentStep[] = ["plan"];
  const trackedEvents: string[] = [];
  const validatedEvents: string[] = [];
  saveInstrumentation(dir, {
    projectId: selected.project.id,
    completed,
    journey,
    trackedEvents,
    validatedEvents,
    planHash: plan.planHash ?? null,
    opencodeSessionId: null,
  });
  return {
    dir,
    config,
    client,
    plan,
    journey,
    completed,
    trackedEvents,
    validatedEvents,
    opencodeSessionId: null,
    resumed: false,
  };
}

async function chooseMigration(
  io: IO,
  flags: GlobalFlags,
  detection: InstrumentationDetection,
): Promise<boolean> {
  const names = detection.providers.map((provider) => provider.name).join(", ");
  if (flags.keepExisting) return false;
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
  trace?: RunTrace;
}): Promise<{
  plan: InstrumentationPlan;
  journey: JourneyRead | null;
  completed: InstrumentStep[];
  trackedEvents: string[];
  validatedEvents: string[];
  opencodeSessionId: string | null;
  resumed: boolean;
}> {
  const stored = readInstrumentation(input.dir, input.projectId);
  const trackedEvents = stored?.trackedEvents ?? [];
  const validatedEvents = stored?.validatedEvents ?? [];
  const opencodeSessionId = stored?.opencodeSessionId ?? null;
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
  saveInstrumentation(input.dir, {
    projectId: input.projectId,
    completed,
    journey,
    trackedEvents,
    validatedEvents,
    opencodeSessionId,
    planHash: input.plan.planHash ?? null,
  });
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
    trace: input.trace,
  });
  view.skip("map", "Already approved");
  view.skip("draft", "Already approved");
  input.trace?.event("plan_resumed", {
    projectId: input.projectId,
    planHash: input.plan.planHash ?? null,
    mode: input.plan.mode,
    events: input.plan.events.length,
    trackedEvents: trackedEvents.length,
    validatedEvents: validatedEvents.length,
    completed,
    opencodeSessionId,
  });
  return {
    plan: input.plan,
    journey,
    completed,
    trackedEvents,
    validatedEvents,
    opencodeSessionId,
    resumed: true,
  };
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
  const encoded = JSON.stringify(document);
  return {
    document,
    brief: summarizeJourney(encoded),
    completeBrief: summarizeJourney(encoded, { complete: true }),
  };
}

async function draftPlan(input: {
  client: HelixClient;
  projectId: string;
  dir: string;
  env: NodeJS.ProcessEnv;
  spawnCommand?: SpawnCommand;
  prompt: string;
  attempt?: number;
  trace?: RunTrace;
  redact: (token: string) => void;
}): Promise<ModelPlan> {
  const gateway = asRecord(
    await input.client.post(`/projects/${input.projectId}/grow/gateway-token`, { purpose: "init" }),
  );
  const token = requiredField(gateway, "token");
  const runId = requiredField(gateway, "run_id");
  const launch = readOpenCodeLaunch(gateway);
  input.redact(token);
  input.trace?.updateManifest({ gatewayRunId: runId });
  input.trace?.event("gateway_token_minted", {
    purpose: "init",
    phase: "plan",
    attempt: input.attempt ?? 1,
    gatewayRunId: runId,
    model: launch.model,
  });
  let result;
  try {
    result = await launchOpenCode({
      cwd: input.dir,
      env: input.env,
      model: launch.model,
      providers: launch.providers,
      apiKeyEnv: launch.apiKeyEnv,
      clearEnv: launch.clearEnv,
      modelPricing: launch.modelPricing,
      token,
      stage: "plan",
      planFile: PLAN_FILE,
      prompt: input.prompt,
      trace: input.trace,
      traceLabel: `plan-attempt-${input.attempt ?? 1}`,
      traceContext: {
        phase: "plan",
        attempt: input.attempt ?? 1,
        gatewayRunId: runId,
      },
      spawnCommand: input.spawnCommand,
    });
  } finally {
    await input.trace?.flushRemote();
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


function modeForPlaybook(playbook: string): PlanMode | null {
  if (playbook === "funnels-only") return "funnels-only";
  if (playbook === "migration") return "migrate";
  if (playbook === "instrumentation") return "instrument";
  return null;
}

function playbookText(policy: Policy, playbook: string): string {
  const entry = policy.playbooks[playbook];
  if (!entry) return playbook;
  const prompt = entry.prompt?.trim();
  return prompt ? `${entry.label}: ${prompt}` : entry.label;
}

function existingNamesFromEvidence(evidence: RepoEvidence): string[] {
  return buildExistingInventory(evidence).eventNames;
}

function journeyMapAvailable(document: unknown): boolean {
  if (!document || typeof document !== "object") return false;
  const projects = (document as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return false;
  return projects.some((project) => {
    if (!project || typeof project !== "object") return false;
    const ends = (project as { ends?: unknown }).ends;
    return Boolean(ends && typeof ends === "object" && Object.keys(ends as Record<string, unknown>).length > 0);
  });
}

/** Gate for local --apply: only an approved, hash-valid, critic-passed plan may run. */
function applyGateError(
  dir: string,
  plan: InstrumentationPlan | null,
  projectId: string,
): string | null {
  const file = path.join(dir, PLAN_FILE);
  if (!fs.existsSync(file)) {
    return `No approved plan found in ${dir}. Run grow init --plan-only first.`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return "The approved plan file is not valid JSON. Run grow init --plan-only first.";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "The approved plan file is not valid JSON. Run grow init --plan-only first.";
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.approved !== true) {
    return "The saved plan is not approved. Run grow init --plan-only first.";
  }
  if (typeof raw.planHash !== "string" || raw.planHash.length === 0) {
    return "The approved plan has no planHash. Run grow init --plan-only first.";
  }
  if (planHashForBody(raw) !== raw.planHash) {
    return "The approved plan hash does not match its contents. The plan was modified after approval.";
  }
  if (!plan) {
    return "The saved plan is not a valid approved plan. Run grow init --plan-only first.";
  }
  if (plan.projectId !== projectId) {
    return `The saved plan belongs to project ${plan.projectId}, not ${projectId}.`;
  }
  if (plan.planHash !== raw.planHash) {
    return "The approved plan hash is invalid. Run grow init --plan-only first.";
  }
  const checkpoint = readInstrumentation(dir, projectId);
  if (checkpoint?.planHash && checkpoint.planHash !== plan.planHash) {
    return "The saved checkpoint planHash does not match the approved plan. Run grow init --plan-only first.";
  }
  if (!plan.critic || plan.critic.passed !== true) {
    return "The approved plan has no passing critic score. Run grow init --plan-only to produce a reviewed plan.";
  }
  const validation = validatePlan(plan, {
    dir,
    appliedEditIds: checkpoint?.appliedEdits ?? [],
  });
  if (!validation.ok) {
    return `The approved plan is invalid: ${validation.errors.join("; ")}`;
  }
  return null;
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
