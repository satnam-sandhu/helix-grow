import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { configPath } from "./config.js";
import { captureSpawn, type SpawnCommand } from "./init.js";

export const RHUMB_REPO_URL = "https://github.com/satnam-sandhu/rhumb.git";
const RHUMB_REV_FILE = ".helix-rhumb-rev";

const MAX_PROJECTS = 3;
const MAX_ENDS = 12;
const MAX_PATHS = 2;
const MAX_GAPS = 8;

type JourneyGap = {
  message?: string;
  source_file?: string;
  source_line?: number;
};

type JourneyProject = {
  framework?: string;
  root?: string;
  ends?: Record<string, unknown>;
  gaps?: JourneyGap[];
};

export type JourneyRead = {
  document: unknown;
  brief: string;
  /** Same map with no omitted ends, paths, gaps, or projects. */
  completeBrief?: string;
};

function rhumbBinDir(venv: string): string {
  return path.join(venv, process.platform === "win32" ? "Scripts" : "bin");
}

function rhumbBinPath(venv: string): string {
  return path.join(
    rhumbBinDir(venv),
    process.platform === "win32" ? "rhumb.exe" : "rhumb",
  );
}

function pipPath(venv: string): string {
  return path.join(
    rhumbBinDir(venv),
    process.platform === "win32" ? "pip.exe" : "pip",
  );
}

function readRhumbRev(venv: string): string {
  try {
    return fs.readFileSync(path.join(venv, RHUMB_REV_FILE), "utf8").trim();
  } catch {
    return "";
  }
}

function hasRhumb(venv: string): boolean {
  try {
    fs.accessSync(rhumbBinPath(venv), fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function rhumbEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env, GIT_TERMINAL_PROMPT: "0" };
  // Do not hand a customer's repo token to the public Rhumb repository.
  delete clean.GIT_ASKPASS;
  delete clean.HELIX_GIT_TOKEN;
  delete clean.HELIX_REPO_TOKEN;
  return clean;
}

async function findPython(
  env: NodeJS.ProcessEnv,
  run: SpawnCommand,
): Promise<string | null> {
  const candidates = [
    env.HELIX_RHUMB_PYTHON?.trim(),
    "python3",
    "python3.13",
    "python3.12",
    "python3.11",
    "python",
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      const check = await run(
        candidate,
        ["-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 11) else 1)"],
        { cwd: os.tmpdir(), env },
      );
      if (check.code === 0) return candidate;
    } catch {
      // Try the next interpreter.
    }
  }
  // uv-managed Pythons are not always on PATH.
  for (const version of ["3.11", ">=3.11"]) {
    try {
      const found = await run("uv", ["python", "find", version], {
        cwd: os.tmpdir(),
        env,
      });
      const candidate = (found.stdout ?? "").trim().split(/\r?\n/)[0] ?? "";
      if (found.code === 0 && candidate) return candidate;
    } catch {
      // Keep looking.
    }
  }
  return null;
}

async function installRhumb(input: {
  cacheDir: string;
  tmpDir: string;
  repoUrl: string;
  rev: string;
  env: NodeJS.ProcessEnv;
  run: SpawnCommand;
}): Promise<boolean> {
  const parent = path.dirname(input.cacheDir);
  const backup = `${input.cacheDir}.prev-${process.pid}`;
  let hadCache = false;
  try {
    const python = await findPython(input.env, input.run);
    if (!python) return false;
    fs.mkdirSync(parent, { recursive: true });
    fs.mkdirSync(input.tmpDir, { recursive: true });
    fs.rmSync(backup, { recursive: true, force: true });
    if (fs.existsSync(input.cacheDir)) {
      fs.renameSync(input.cacheDir, backup);
      hadCache = true;
    }
    const created = await input.run(python, ["-m", "venv", input.cacheDir], {
      cwd: parent,
      env: input.env,
    });
    if (created.code !== 0) throw new Error(created.stderr || "venv failed");
    const install = await input.run(
      pipPath(input.cacheDir),
      [
        "install",
        "--quiet",
        "--no-cache-dir",
        "--disable-pip-version-check",
        `git+${input.repoUrl}@${input.rev}`,
      ],
      {
        cwd: parent,
        env: {
          ...input.env,
          TMPDIR: input.tmpDir,
          PIP_NO_INPUT: "1",
        },
      },
    );
    if (install.code !== 0 || !hasRhumb(input.cacheDir)) {
      throw new Error(install.stderr || "pip install failed");
    }
    fs.writeFileSync(
      path.join(input.cacheDir, RHUMB_REV_FILE),
      `${input.rev}\n`,
    );
    if (hadCache) fs.rmSync(backup, { recursive: true, force: true });
    return true;
  } catch {
    fs.rmSync(input.cacheDir, { recursive: true, force: true });
    if (hadCache) {
      try {
        fs.renameSync(backup, input.cacheDir);
      } catch {
        // Keep the caller's existing install if the restore also fails.
      }
    }
    return false;
  }
}

/**
 * Ensure the runtime Rhumb install is current with GitHub HEAD.
 *
 * The CLI owns a managed venv (``~/.helix/rhumb`` by default, or
 * ``HELIX_RHUMB_VENV``) and checks ``git ls-remote`` on every run. A cloud
 * runner also bakes a baseline under ``/opt/rhumb``; when its stamp matches
 * HEAD it is used directly, and when GitHub moved on the updated copy is
 * installed into the writable workspace venv. Offline runs fall back to the
 * cached/baked install, or to ``rhumb`` on PATH.
 */
export async function ensureRhumb(
  input: {
    env?: NodeJS.ProcessEnv;
    run?: SpawnCommand;
  } = {},
): Promise<string> {
  const env = input.env ?? process.env;
  const run = input.run ?? captureSpawn;
  const repoUrl = env.HELIX_RHUMB_REPO_URL?.trim() || RHUMB_REPO_URL;
  const cacheDir = (
    env.HELIX_RHUMB_VENV?.trim() ||
    path.join(path.dirname(configPath(env)), "rhumb")
  ).trim();
  const baseDir = env.HELIX_RHUMB_BASE?.trim() || "/opt/rhumb";
  const tmpDir = (
    env.HELIX_RHUMB_TMP?.trim() || path.join(path.dirname(cacheDir), "tmp")
  ).trim();
  const cleanEnv = rhumbEnv(env);

  let remoteRev = "";
  try {
    const probe = await run("git", ["ls-remote", repoUrl, "HEAD"], {
      cwd: os.tmpdir(),
      env: cleanEnv,
    });
    if (probe.code === 0) {
      const first = (probe.stdout ?? "").trim().split(/\s+/)[0] ?? "";
      if (/^[0-9a-f]{7,40}$/i.test(first)) remoteRev = first;
    }
  } catch {
    // Offline: use whatever install is already available.
  }

  const cacheReady = hasRhumb(cacheDir);
  if (remoteRev && cacheReady && readRhumbRev(cacheDir) === remoteRev) {
    return rhumbBinPath(cacheDir);
  }
  if (remoteRev && hasRhumb(baseDir) && readRhumbRev(baseDir) === remoteRev) {
    return rhumbBinPath(baseDir);
  }
  if (!remoteRev) {
    if (cacheReady) return rhumbBinPath(cacheDir);
    if (hasRhumb(baseDir)) return rhumbBinPath(baseDir);
    return "rhumb";
  }

  const installed = await installRhumb({
    cacheDir,
    tmpDir,
    repoUrl,
    rev: remoteRev,
    env: cleanEnv,
    run,
  });
  if (installed) return rhumbBinPath(cacheDir);
  if (cacheReady) return rhumbBinPath(cacheDir);
  if (hasRhumb(baseDir)) return rhumbBinPath(baseDir);
  return "rhumb";
}

export async function readJourney(input: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  spawnCommand?: SpawnCommand;
}): Promise<JourneyRead> {
  const run = input.spawnCommand ?? captureSpawn;
  let command = "rhumb";
  if (!input.spawnCommand || input.spawnCommand === captureSpawn) {
    try {
      command = await ensureRhumb({ env: input.env });
    } catch {
      command = "rhumb";
    }
  }
  let result;
  try {
    result = await run(command, [input.cwd, "--journey"], {
      cwd: input.cwd,
      env: input.env,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return missed(message, "");
  }
  const stdout = result.stdout ?? "";
  if (result.code !== 0) {
    return missed(result.stderr, result.stdout);
  }
  try {
    const document = JSON.parse(stdout);
    const brief = summarizeJourney(stdout);
    return { document, brief, completeBrief: summarizeJourney(stdout, { complete: true }) };
  } catch {
    return missed(result.stderr, stdout);
  }
}

function missed(stderr: string | undefined, stdout: string | undefined): JourneyRead {
  const detail = lastLine(stderr) || lastLine(stdout);
  const brief = [
    "Rhumb did not return a journey map.",
    detail ? `Rhumb said: ${detail}` : "",
    "Read the source and name the user actions that reach the aha moment.",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
  return {
    document: { projects: [] },
    brief,
    completeBrief: brief,
  };
}

function lastLine(text: string | undefined): string {
  const line = (text ?? "")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .at(-1);
  if (!line) return "";
  return line.length > 240 ? `${line.slice(0, 240)}…` : line;
}

export function summarizeJourney(
  stdout: string,
  options: { complete?: boolean } = {},
): string {
  const complete = options.complete === true;
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new Error("rhumb did not return a journey map.");
  }
  const projects = projectsFrom(payload);
  if (projects.length === 0) {
    return [
      "Rhumb journey map: no extracted routes.",
      "React Router, TanStack Router, and Expo Router are the frameworks Rhumb extracts.",
      "An empty map is not proof this app has no routes. Read the source and name the user actions that reach the aha moment.",
    ].join("\n");
  }
  const lines = [
    "Rhumb journey map. Each bullet is one end and the journeys that reach it.",
    "Use these routes as the path map. Read only the files needed to confirm event hints or resolve a listed gap.",
    "The map can be incomplete. Check the complete deterministic evidence for journeys it does not contain, especially the aha moment.",
    "A gap is unresolved, so do not treat it as a path. Read the file it names.",
    "The same map is the input for experiment placement later.",
  ];
  const shown = complete ? projects : projects.slice(0, MAX_PROJECTS);
  for (const project of shown) {
    const root = project.root && project.root.length > 0 ? project.root : ".";
    const framework = project.framework && project.framework.length > 0 ? project.framework : "unknown";
    lines.push(`Project ${root} (${framework}).`);
    const ends = Object.entries(project.ends ?? {});
    const shownEnds = complete ? ends : ends.slice(0, MAX_ENDS);
    for (const [end, paths] of shownEnds) {
      const lists = pathLists(paths);
      const rendered = (complete ? lists : lists.slice(0, MAX_PATHS))
        .map((steps) => steps.join(" -> "))
        .join(" | ");
      lines.push(`- ${end}: ${rendered.length > 0 ? rendered : "no inbound path"}`);
    }
    if (!complete && ends.length > MAX_ENDS) lines.push("Further ends were omitted.");
    const allGaps = Array.isArray(project.gaps) ? project.gaps : [];
    const gaps = complete ? allGaps : allGaps.slice(0, MAX_GAPS);
    for (const gap of gaps) {
      const where =
        gap.source_file && typeof gap.source_line === "number"
          ? `${gap.source_file}:${gap.source_line} `
          : "";
      if (gap.message) lines.push(`Gap: ${where}${gap.message}`);
    }
  }
  if (!complete && projects.length > MAX_PROJECTS) lines.push("Further projects were omitted.");
  return lines.join("\n");
}

function projectsFrom(payload: unknown): JourneyProject[] {
  if (!payload || typeof payload !== "object") return [];
  const projects = (payload as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return [];
  return projects.filter((project): project is JourneyProject => !!project && typeof project === "object");
}

function pathLists(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (steps): steps is string[] => Array.isArray(steps) && steps.every((step) => typeof step === "string"),
  );
}
