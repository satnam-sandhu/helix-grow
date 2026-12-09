import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { parseArgs, type GlobalFlags } from "./args.js";
import { browserLogin, refreshAccessToken } from "./browser-login.js";
import { ApiError, createClient } from "./client.js";
import {
  configPath,
  readConfig,
  resolveApiUrl,
  writeConfig,
  type GrowConfig,
} from "./config.js";
import { readInstrumentation, saveInstrumentation, type InstrumentStep } from "./checkpoint.js";
import {
  findExperiment,
  formatExperiment,
  formatExperimentList,
  parseExperimentList,
} from "./experiments.js";
import { readApprovedPlan } from "./plan.js";
import { prepareSetup } from "./setup.js";
import { HELP, VERSION } from "./help.js";
import {
  ENV_FILE,
  copySdk,
  defaultSpawn,
  detectFramework,
  envNames,
  installerCandidates,
  installBrief,
  installRoot,
  launchOpenCode,
  readOpenCodeLaunch,
  vendorDir,
  writePackageDependency,
  writeProjectEnv,
  type InstallCommand,
  type SpawnCommand,
} from "./init.js";
import { emit, type IO, consoleIO } from "./output.js";
import { phaseNotice } from "./phase.js";
import { readJourney } from "./rhumb.js";
import { beginRun, errorLog, LoggedError, toolLog } from "./tui.js";
import { findProject, type WhoAmI } from "./session.js";

const execFileAsync = promisify(execFile);

export type RunOptions = {
  io?: IO;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  configFile?: string;
  lookupBin?: (name: string) => Promise<string | null>;
  openBrowser?: (url: string) => Promise<void>;
  spawnCommand?: SpawnCommand;
  sdkDir?: string;
  prompt?: (question: string) => Promise<string>;
};

export async function run(argv: string[], options: RunOptions = {}): Promise<number> {
  const io = options.io ?? consoleIO();
  if (options.prompt) io.prompt = options.prompt;
  const env = options.env ?? process.env;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`${message}\n`);
    return 1;
  }

  if (parsed.kind === "error") {
    io.stderr(`${parsed.message}\n`);
    return 1;
  }
  if (parsed.kind === "help") {
    io.stdout(HELP.endsWith("\n") ? HELP : `${HELP}\n`);
    return 0;
  }
  if (parsed.kind === "version") {
    emit(io, parsed.flags.json, { version: VERSION }, VERSION);
    return 0;
  }

  const file = options.configFile ?? configPath(env);
  let config = readConfig(file);
  const apiUrl = resolveApiUrl(parsed.flags.apiUrl, env, config);
  if (
    parsed.kind === "whoami" ||
    parsed.kind === "project-list" ||
    parsed.kind === "project-use" ||
    parsed.kind === "doctor" ||
    parsed.kind === "init" ||
    parsed.kind === "sync" ||
    parsed.kind === "exp-list" ||
    parsed.kind === "exp-show"
  ) {
    config = await refreshSession(config, file, apiUrl, options.fetchImpl);
  }
  const client = createClient({
    apiUrl,
    accessToken: config.accessToken,
    auth: config.tokenType === "bearer" ? "bearer" : "cookie",
    fetchImpl: options.fetchImpl,
  });

  try {
    switch (parsed.kind) {
      case "login":
        return await login(parsed.token, { io, env, apiUrl, file, config, flags: parsed.flags, options });
      case "logout":
        return logout(io, parsed.flags, file, config, apiUrl);
      case "whoami":
        return await whoami(io, parsed.flags, client, config);
      case "project-list":
        return await projectList(io, parsed.flags, client);
      case "project-use":
        return await projectUse(io, parsed.flags, client, file, config, apiUrl, parsed.id);
      case "doctor":
        return await doctor(io, parsed.flags, client, config, options.lookupBin ?? whichBin);
      case "init":
        return await init(io, parsed.flags, client, config, env, file, apiUrl, options);
      case "sync":
        return await sync(io, parsed.flags, client, config);
      case "status":
        return later(io, parsed.flags, "status");
      case "exp-list":
        return await experimentList(io, parsed.flags, client, config);
      case "exp-show":
        return await experimentShow(io, parsed.flags, client, config, parsed.id);
      case "exp-select":
      case "exp-implement":
        return later(io, parsed.flags, "experiments");
      default:
        return 1;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const flags = "flags" in parsed ? parsed.flags : undefined;
    if (flags?.json) {
      emit(io, true, { ok: false, error: message }, message);
    } else {
      io.stderr(`${message}\n`);
    }
    return 1;
  }
}

async function login(
  tokenArg: string | undefined,
  ctx: {
    io: IO;
    env: NodeJS.ProcessEnv;
    apiUrl: string;
    file: string;
    config: GrowConfig;
    flags: GlobalFlags;
    options: RunOptions;
  },
): Promise<number> {
  const pasted = tokenArg?.trim() || ctx.env.HELIX_ACCESS_TOKEN?.trim();
  if (pasted) return finishLogin(ctx, { accessToken: pasted, auth: "cookie" });

  ctx.io.stderr("Opening your browser to sign in to Helix.\nSign in, then approve Helix Grow.\n");
  const session = await browserLogin({
    apiUrl: ctx.apiUrl,
    fetchImpl: ctx.options.fetchImpl,
    openBrowser: ctx.options.openBrowser,
    onUrl: (url) => {
      ctx.io.stderr(`If the browser does not open, visit:\n${url}\n`);
    },
  });
  return finishLogin(ctx, {
    accessToken: session.accessToken,
    auth: "bearer",
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
    clientId: session.clientId,
  });
}

async function finishLogin(
  ctx: {
    io: IO;
    apiUrl: string;
    file: string;
    config: GrowConfig;
    flags: GlobalFlags;
    options: RunOptions;
  },
  session: {
    accessToken: string;
    auth: "bearer" | "cookie";
    refreshToken?: string;
    expiresAt?: number;
    clientId?: string;
  },
): Promise<number> {
  const client = createClient({
    apiUrl: ctx.apiUrl,
    accessToken: session.accessToken,
    auth: session.auth,
    fetchImpl: ctx.options.fetchImpl,
  });
  const me = await client.whoami();
  writeConfig(ctx.file, {
    apiUrl: ctx.apiUrl,
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
    clientId: session.clientId ?? ctx.config.clientId,
    tokenType: session.auth,
    projectId: ctx.config.projectId,
    orgId: ctx.config.orgId,
  });
  const payload = {
    ok: true,
    apiUrl: ctx.apiUrl,
    user: publicUser(me),
    config: ctx.file,
  };
  const text = [
    `Logged in as ${me.user.email}`,
    `API ${ctx.apiUrl}`,
    "Next: grow project list",
  ].join("\n");
  emit(ctx.io, ctx.flags.json, payload, text);
  return 0;
}

async function refreshSession(
  config: GrowConfig,
  file: string,
  apiUrl: string,
  fetchImpl: typeof fetch | undefined,
): Promise<GrowConfig> {
  if (config.tokenType !== "bearer" || !config.refreshToken || !config.clientId) return config;
  const now = Math.floor(Date.now() / 1000);
  if (config.accessToken && config.expiresAt && config.expiresAt > now + 60) return config;
  const next = await refreshAccessToken({
    apiUrl,
    clientId: config.clientId,
    refreshToken: config.refreshToken,
    fetchImpl,
  });
  const updated: GrowConfig = {
    ...config,
    apiUrl,
    accessToken: next.accessToken,
    refreshToken: next.refreshToken,
    expiresAt: next.expiresAt,
    clientId: next.clientId,
    tokenType: "bearer",
  };
  writeConfig(file, updated);
  return updated;
}

function logout(
  io: IO,
  flags: GlobalFlags,
  file: string,
  config: GrowConfig,
  apiUrl: string,
): number {
  writeConfig(file, {
    apiUrl,
    clientId: config.clientId,
    projectId: config.projectId,
    orgId: config.orgId,
  });
  emit(io, flags.json, { ok: true, apiUrl }, "Logged out. Project selection was kept.");
  return 0;
}

async function whoami(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
): Promise<number> {
  const me = await client.whoami();
  const payload = {
    apiUrl: client.apiUrl,
    user: publicUser(me),
    projectId: config.projectId ?? null,
    orgId: config.orgId ?? null,
  };
  const lines = [
    me.user.email,
    me.user.displayName ? `Name ${me.user.displayName}` : null,
    `API ${client.apiUrl}`,
    config.projectId ? `Project ${config.projectId}` : "Project not selected",
  ].filter((line): line is string => Boolean(line));
  emit(io, flags.json, payload, lines.join("\n"));
  return 0;
}

async function projectList(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
): Promise<number> {
  const me = await client.whoami();
  const lines: string[] = [];
  if (me.organizations.length === 0) lines.push("No organizations.");
  for (const org of me.organizations) {
    lines.push(`${org.name}  ${org.id}`);
    if (org.projects.length === 0) {
      lines.push("  (no projects)");
      continue;
    }
    for (const project of org.projects) {
      const status = project.status ? `  ${project.status}` : "";
      lines.push(`  ${project.name}  ${project.id}${status}`);
    }
  }
  emit(io, flags.json, { organizations: me.organizations }, lines.join("\n"));
  return 0;
}

async function projectUse(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  file: string,
  config: GrowConfig,
  apiUrl: string,
  projectId: string,
): Promise<number> {
  const me = await client.whoami();
  const match = findProject(me, projectId);
  if (!match) {
    throw new Error(`Project ${projectId} is not in your Helix account. Run grow project list.`);
  }
  writeConfig(file, {
    ...config,
    apiUrl,
    projectId: match.project.id,
    orgId: match.org.id,
  });
  const payload = {
    ok: true,
    project: match.project,
    organization: { id: match.org.id, name: match.org.name },
  };
  emit(
    io,
    flags.json,
    payload,
    `Using ${match.project.name} (${match.project.id}) in ${match.org.name}`,
  );
  return 0;
}

type CheckState = "ok" | "missing" | "fail" | "later" | "warn";type Check = {
  name: string;
  state: CheckState;
  detail: string;
};

type IngestStatus = { receiving: boolean; lastEventAt: string | null };

async function readIngestStatus(
  client: ReturnType<typeof createClient>,
  projectId: string,
): Promise<IngestStatus | null> {
  try {
    const body = asRecord(
      await client.get(`/projects/${projectId}/cauldron/ingest-status`),
    );
    return {
      receiving: body.receiving === true,
      lastEventAt:
        typeof body.last_event_at === "string" ? body.last_event_at : null,
    };
  } catch {
    return null;
  }
}

async function doctor(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
  lookupBin: (name: string) => Promise<string | null>,
): Promise<number> {
  const checks: Check[] = [];
  let me: WhoAmI | null = null;

  try {
    const health = await client.health();
    checks.push({ name: "Helix API", state: "ok", detail: `${client.apiUrl} (${health.status})` });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    checks.push({ name: "Helix API", state: "fail", detail });
  }

  if (!config.accessToken) {
    checks.push({ name: "Session", state: "missing", detail: "Run grow login" });
  } else if (checks[0]?.state === "ok") {
    try {
      me = await client.whoami();
      checks.push({ name: "Session", state: "ok", detail: me.user.email });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      checks.push({ name: "Session", state: "fail", detail });
    }
  } else {
    checks.push({ name: "Session", state: "warn", detail: "Skipped until the API is reachable" });
  }

  if (!config.projectId) {
    checks.push({ name: "Project", state: "missing", detail: "Run grow project use <id>" });
  } else if (me) {
    const match = findProject(me, config.projectId);
    checks.push(
      match
        ? { name: "Project", state: "ok", detail: `${match.project.name} (${match.project.id})` }
        : {
            name: "Project",
            state: "fail",
            detail: `${config.projectId} is not in this account`,
          },
    );
  } else {
    checks.push({ name: "Project", state: "warn", detail: config.projectId });
  }

  if (config.projectId && me) {
    const ingest = await readIngestStatus(client, config.projectId);
    if (ingest === null) {
      checks.push({
        name: "Cauldron ingest",
        state: "warn",
        detail: "Could not read ingest status",
      });
    } else if (ingest.receiving) {
      checks.push({
        name: "Cauldron ingest",
        state: "ok",
        detail: `Receiving events (last ${ingest.lastEventAt})`,
      });
    } else {
      checks.push({
        name: "Cauldron ingest",
        state: ingest.lastEventAt ? "warn" : "missing",
        detail: ingest.lastEventAt
          ? `No event in the last 30 minutes (last ${ingest.lastEventAt})`
          : "No events yet. Run the app, or run grow init to install the SDK.",
      });
    }
  } else if (!config.projectId) {
    checks.push({
      name: "Cauldron ingest",
      state: "later",
      detail: "Set a project first",
    });
  }

  checks.push({
    name: "LiteLLM",
    state: "later",
    detail: "Minted per Grow run once the engine gateway exists",
  });

  const opencode = await lookupBin("opencode");
  checks.push(
    opencode
      ? { name: "OpenCode", state: "ok", detail: opencode }
      : { name: "OpenCode", state: "warn", detail: "opencode is not on PATH" },
  );
  const rhumb = await lookupBin("rhumb");
  checks.push(
    rhumb
      ? { name: "Rhumb", state: "ok", detail: rhumb }
      : { name: "Rhumb", state: "warn", detail: "rhumb is not on PATH" },
  );

  const required = checks.filter((check) => check.state === "fail" || check.state === "missing");
  const payload = { ok: required.length === 0, checks };
  const text = checks
    .map((check) => `${check.name.padEnd(16)} ${check.state.padEnd(8)} ${check.detail}`)
    .join("\n");
  emit(io, flags.json, payload, text);
  return required.length === 0 ? 0 : 1;
}

const INIT_STEPS = [
  { id: "save", label: "Saving the route map" },
  { id: "funnels", label: "Saving funnels" },
  { id: "analytics", label: "Setting up analytics" },
  { id: "sdk", label: "Adding the SDK" },
  { id: "install", label: "Installing packages" },
  { id: "track", label: "Adding a track call" },
  { id: "finish", label: "Finishing" },
];

async function init(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
  env: NodeJS.ProcessEnv,
  file: string,
  apiUrl: string,
  options: RunOptions,
): Promise<number> {
  const ready = await signedIn(io, flags, client, config, env, file, apiUrl, options);
  if (typeof ready === "number") return ready;
  const prepared = await prepareSetup({
    io,
    flags,
    client: ready.client,
    config: ready.config,
    file,
    apiUrl,
    env,
    cwd: process.cwd(),
    fetchImpl: options.fetchImpl,
    lookupBin: options.lookupBin ?? whichBin,
    spawnCommand: options.spawnCommand,
    requireOpenCode: true,
  });
  if ("exitCode" in prepared) return prepared.exitCode;

  const { dir, plan } = prepared;
  let journey = prepared.journey;
  client = prepared.client;
  const projectId = prepared.config.projectId;
  if (!projectId) throw new Error("No project selected.");
  const instrumenting = plan.mode !== "funnels-only";
  const completed = new Set<InstrumentStep>(prepared.completed);
  const lookup = options.lookupBin ?? whichBin;
  const spawnCommand: SpawnCommand = options.spawnCommand ?? defaultSpawn;
  const pkgPath = path.join(dir, "package.json");
  const pkg = fs.existsSync(pkgPath)
    ? (JSON.parse(fs.readFileSync(pkgPath, "utf8")) as Record<string, unknown>)
    : null;
  const framework = detectFramework(pkg);
  const remember = (step: InstrumentStep): void => {
    completed.add(step);
    saveInstrumentation(dir, { projectId, completed: [...completed], journey });
  };
  const view = beginRun(io, {
    title: "Instrumenting",
    steps: instrumenting
      ? INIT_STEPS
      : INIT_STEPS.filter((step) => step.id === "save" || step.id === "funnels"),
    json: flags.json,
    verbose: flags.verbose,
    tty: io.tty,
  });
  const stop = (step: string, err: unknown): number => {
    const message = err instanceof Error ? err.message : String(err);
    view.fail(step, message, errorLog(err));
    if (flags.json) emit(io, true, { ok: false, error: message }, message);
    return 1;
  };

  if (completed.has("journey") && journey) {
    view.skip("save", "Already saved");
  } else {
    view.start("save");
    try {
      if (!journey) {
        journey = await readJourney({ cwd: dir, env, spawnCommand });
        saveInstrumentation(dir, { projectId, completed: [...completed], journey });
      }
      await client.post(`/projects/${projectId}/journeys`, {
        source: "init",
        document: journey.document,
      });
    } catch (err) {
      if (err instanceof ApiError) return stop("save", new Error("The journey map was not saved."));
      return stop("save", err);
    }
    remember("journey");
    view.done("save");
  }

  if (completed.has("funnels")) {
    view.skip("funnels", "Already saved");
  } else {
    view.start("funnels");
    try {
      if (!plan.funnels || plan.funnels.length === 0) {
        throw new Error("The approved plan has no funnels.");
      }
      await client.post(`/projects/${projectId}/grow/funnels`, {
        source: "init",
        funnels: plan.funnels.map((funnel) => ({
          bucket: funnel.bucket,
          label: funnel.label,
          note: funnel.note,
          steps: funnel.steps,
        })),
      });
    } catch (err) {
      if (err instanceof ApiError) return stop("funnels", new Error(funnelError(err)));
      return stop("funnels", err);
    }
    remember("funnels");
    view.done("funnels");
  }

  if (!instrumenting) {
    const text =
      "Existing instrumentation was kept. The route map and funnels were saved. No source files were changed.";
    emit(
      io,
      flags.json,
      {
        ok: true,
        mode: plan.mode,
        resumed: prepared.resumed,
        projectId,
        ingestUrl: null,
        envFile: null,
        migrated: false,
      },
      `\n${text}`,
    );
    return 0;
  }

  let ingestUrl = "";
  if (completed.has("analytics")) {
    const savedHost = readIngestHost(dir, framework);
    if (savedHost) {
      view.skip("analytics", "Already set up");
      ingestUrl = savedHost;
    } else {
      completed.delete("analytics");
    }
  }
  if (!completed.has("analytics")) {
    view.start("analytics");
    try {
      await client.post(`/projects/${projectId}/cauldron/stream`, {});
      const key = asRecord(await client.post(`/projects/${projectId}/cauldron/keys`, {}));
      const secret = requiredField(key, "secret");
      ingestUrl = requiredField(key, "ingest_url");
      view.redact(secret);
      writeProjectEnv(dir, secret, ingestUrl, envNames(framework));
    } catch (err) {
      return stop("analytics", err);
    }
    remember("analytics");
    view.done("analytics", "Tracking key ready");
  }

  if (completed.has("track")) {
    view.skip("sdk", "Already added");
    view.skip("install", "Already installed");
    view.skip("track", "Already added");
    view.skip("finish", "Already finished");
    const text = `Instrumentation is already in place. ${ENV_FILE} has the Cauldron key. The SDK is @helix/cauldron.`;
    emit(io, flags.json, { ok: true, resumed: true, projectId, ingestUrl, envFile: ENV_FILE }, `\n${text}`);
    return 0;
  }

  let code = 0;
  let failure: LoggedError | null = null;
  let stage: "sdk" | "install" | "track" = "sdk";
  let runId = "";
  try {
    let shouldInstall = true;
    if (completed.has("sdk")) {
      view.skip("sdk", "Already added");
      shouldInstall = !completed.has("install");
    } else {
      view.start("sdk");
      copySdk(dir, options.sdkDir ?? vendorDir());
      shouldInstall = writePackageDependency(dir);
      remember("sdk");
      view.done("sdk", frameworkName(framework));
    }

    if (completed.has("install")) {
      view.skip("install", "Already installed");
    } else if (shouldInstall) {
      stage = "install";
      view.start("install");
      const install = await selectInstaller(dir, lookup);
      const installed = await spawnCommand(install.command, install.args, {
        cwd: dir,
        env: install.env ? { ...env, ...install.env } : env,
      });
      if (installed.code !== 0) {
        throw new LoggedError(
          `${install.command} install failed before OpenCode could add the SDK.`,
          toolLog(installed),
        );
      }
      remember("install");
      view.done("install", install.command);
    } else {
      remember("install");
      view.skip("install", "Already installed");
    }

    stage = "track";
    view.start("track");
    if (!journey) throw new Error("The approved plan has no journey map.");
    const gateway = asRecord(
      await client.post(`/projects/${projectId}/grow/gateway-token`, { purpose: "init" }),
    );
    const token = requiredField(gateway, "token");
    runId = requiredField(gateway, "run_id");
    const launch = readOpenCodeLaunch(gateway);
    view.redact(token);
    const launched = await launchOpenCode({
      cwd: dir,
      env,
      model: launch.model,
      providers: launch.providers,
      apiKeyEnv: launch.apiKeyEnv,
      clearEnv: launch.clearEnv,
      token,
      prompt: installBrief({
        mode: plan.mode,
        migration: plan.migration,
        framework,
        ingestUrl,
        journey: journey.brief,
        events: plan.events,
      }),
      spawnCommand,
    });
    code = launched.code;
    if (code !== 0) {
      view.fail("track", `OpenCode exited ${code}.`, toolLog(launched));
    } else {
      remember("track");
      view.done("track");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const log = err instanceof LoggedError ? err.log : (errorLog(err) ?? "");
    failure = new LoggedError(message, log);
    view.fail(stage, failure.message, failure.log);
  }

  let expireError: string | null = null;
  if (runId) {
    view.start("finish");
    expireError = await expireRun(client, projectId, runId);
    if (expireError) view.fail("finish", expireError);
    else view.done("finish");
  }

  if (failure || expireError) {
    const message = [failure?.message, expireError].filter((part): part is string => Boolean(part)).join(" ");
    if (flags.json) emit(io, true, { ok: false, error: message }, message);
    return 1;
  }
  const ingest = code === 0 ? await readIngestStatus(client, projectId) : null;
  const ingestLine =
    ingest === null
      ? ""
      : ingest.receiving
        ? "\nFirst event arrived. The history backfill has started."
        : "\nNo events yet. Run the app, then `grow doctor` to confirm ingest and start the backfill.";
  const text =
    code === 0
      ? plan.mode === "migrate"
        ? `OpenCode finished the migration. ${ENV_FILE} has the Cauldron key. The SDK is @helix/cauldron.${ingestLine}`
        : `OpenCode finished. ${ENV_FILE} has the Cauldron key. The SDK is @helix/cauldron.${ingestLine}`
      : `OpenCode exited ${code}.`;
  if (flags.json || code === 0) {
    emit(
      io,
      flags.json,
      {
        ok: code === 0,
        mode: plan.mode,
        resumed: prepared.resumed,
        projectId,
        ingestUrl,
        envFile: ENV_FILE,
        migrated: plan.mode === "migrate" && code === 0,
        ingest: ingest ? { receiving: ingest.receiving, lastEventAt: ingest.lastEventAt } : null,
      },
      code === 0 ? `\n${text}` : text,
    );
  }
  return code;
}

async function sync(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
): Promise<number> {
  if (!config.accessToken) {
    const message = "You are not signed in. Run grow login first.";
    if (flags.json) emit(io, true, { ok: false, error: message }, message);
    else io.stderr(`${message}\n`);
    return 1;
  }
  const dir = installRoot(flags.installDir, process.cwd());
  const plan = readApprovedPlan(dir);
  const projectId = plan?.projectId || config.projectId;
  if (!projectId) {
    const message = "No project to sync. Run grow init or grow project use <id> first.";
    if (flags.json) emit(io, true, { ok: false, error: message }, message);
    else io.stderr(`${message}\n`);
    return 1;
  }

  const stored = readInstrumentation(dir, projectId);
  const journey = stored?.journey ?? null;
  const funnels = plan?.funnels ?? [];

  const view = beginRun(io, {
    title: "Syncing",
    steps: [
      { id: "journeys", label: "Syncing journeys" },
      { id: "funnels", label: "Syncing funnels" },
    ],
    json: flags.json,
    verbose: flags.verbose,
    tty: io.tty,
  });

  const stop = (step: string, err: unknown): number => {
    const message = err instanceof Error ? err.message : String(err);
    view.fail(step, message, errorLog(err));
    if (flags.json) emit(io, true, { ok: false, error: message }, message);
    return 1;
  };

  if (journey && journey.document) {
    view.start("journeys");
    try {
      await client.post(`/projects/${projectId}/journeys`, {
        source: "init",
        document: journey.document,
      });
      view.done("journeys");
    } catch (err) {
      if (err instanceof ApiError) return stop("journeys", new Error("The journey map was not synced."));
      return stop("journeys", err);
    }
  } else {
    view.skip("journeys", "No journey map in this repository");
  }

  if (funnels.length > 0) {
    view.start("funnels");
    try {
      await client.post(`/projects/${projectId}/grow/funnels`, {
        source: "init",
        funnels: funnels.map((funnel) => ({
          bucket: funnel.bucket,
          label: funnel.label,
          note: funnel.note,
          steps: funnel.steps,
        })),
      });
      view.done("funnels");
    } catch (err) {
      if (err instanceof ApiError) return stop("funnels", new Error(funnelError(err)));
      return stop("funnels", err);
    }
  } else {
    view.skip("funnels", "No funnels in this repository");
  }

  const syncedJourney = Boolean(journey && journey.document);
  emit(
    io,
    flags.json,
    { ok: true, projectId, journeys: syncedJourney, funnels: funnels.length },
    `Synced${syncedJourney ? " journeys and" : ""} ${funnels.length} funnel(s).`,
  );
  return 0;
}

async function signedIn(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
  env: NodeJS.ProcessEnv,
  file: string,
  apiUrl: string,
  options: RunOptions,
): Promise<{ client: ReturnType<typeof createClient>; config: GrowConfig } | number> {
  if (config.accessToken) return { client, config };
  io.stdout("You are not signed in. Opening Helix to log in.\n");
  const code = await login(undefined, { io, env, apiUrl, file, config, flags, options });
  if (code !== 0) return code;
  const next = readConfig(file);
  return {
    config: next,
    client: createClient({
      apiUrl,
      accessToken: next.accessToken,
      auth: next.tokenType === "bearer" ? "bearer" : "cookie",
      fetchImpl: options.fetchImpl,
    }),
  };
}

function funnelError(err: ApiError): string {
  if (err.message.includes("catalog_ambiguous") || err.message.toLowerCase().includes("more than one")) {
    return err.message;
  }
  if (err.status === 409) return err.message;
  return "The funnels were not saved.";
}

function frameworkName(framework: string): string {
  if (framework === "expo") return "Expo";
  if (framework === "next") return "Next.js";
  if (framework === "vite") return "Vite";
  return "Node";
}

function readIngestHost(dir: string, framework: string): string | null {
  const file = path.join(dir, ENV_FILE);
  if (!fs.existsSync(file)) return null;
  const key = envNames(framework).host;
  const line = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .find((item) => item.startsWith(`${key}=`));
  if (!line) return null;
  const value = line.slice(key.length + 1).trim();
  return value.length > 0 ? value : null;
}

async function expireRun(
  client: ReturnType<typeof createClient>,
  projectId: string,
  runId: string,
): Promise<string | null> {
  try {
    await client.post(`/projects/${projectId}/grow/gateway-token/${runId}/expire`, {});
    return null;
  } catch {
    return "The run token could not be expired.";
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    throw new Error("Helix returned an empty response.");
  }
  return value as Record<string, unknown>;
}

function requiredField(body: Record<string, unknown>, name: string): string {
  const value = body[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Helix response is missing ${name}.`);
  }
  return value.trim();
}

async function experimentList(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
): Promise<number> {
  const projectId = requireProject(config);
  const cards = parseExperimentList(await client.get(`/projects/${projectId}/experiments`));
  emit(io, flags.json, { cards }, formatExperimentList(cards));
  return 0;
}

async function experimentShow(
  io: IO,
  flags: GlobalFlags,
  client: ReturnType<typeof createClient>,
  config: GrowConfig,
  code: string,
): Promise<number> {
  const projectId = requireProject(config);
  const cards = parseExperimentList(await client.get(`/projects/${projectId}/experiments`));
  const card = findExperiment(cards, code);
  if (!card) {
    throw new Error(`No experiment ${code.trim().toUpperCase()}. Run grow exp list.`);
  }
  emit(io, flags.json, { card }, formatExperiment(card));
  return 0;
}

function requireProject(config: GrowConfig): string {
  if (!config.projectId) {
    throw new Error("No project selected. Run grow project use <id>.");
  }
  return config.projectId;
}

function later(io: IO, flags: GlobalFlags, kind: "status" | "experiments"): number {
  const notice = phaseNotice(kind);
  emit(
    io,
    flags.json,
    { ok: false, command: notice.command, phase: notice.phase, message: notice.message },
    notice.message,
  );
  return notice.exitCode;
}

function publicUser(me: WhoAmI): { id: string; email: string; displayName: string | null } {
  return {
    id: me.user.id,
    email: me.user.email,
    displayName: me.user.displayName,
  };
}

async function selectInstaller(
  dir: string,
  lookup: (name: string) => Promise<string | null>,
): Promise<InstallCommand> {
  const candidates = installerCandidates(dir);
  for (const candidate of candidates) {
    if (await lookup(candidate.command)) return candidate;
  }
  const preferred = candidates[0].command;
  throw new Error(`${preferred} is not on PATH. This repository uses ${preferred}.`);
}

async function whichBin(name: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("which", [name]);
    const found = stdout.trim().split("\n")[0];
    return found || null;
  } catch {
    return null;
  }
}
