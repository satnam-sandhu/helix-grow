import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { missingPlanEvents, type CoverageEvent } from "./event-coverage.js";
import type { SpawnCommand } from "./init.js";

/** Content hashes of application source files, keyed by repo-relative path. */
export type SourceSnapshot = Record<string, string>;

export type ValidationFailure = {
  step: string;
  message: string;
  output?: string;
};

export type ScriptRunRecord = {
  script: string;
  command: string;
  args: string[];
  exitCode: number | null;
  durationMs: number;
  ok: boolean;
  skipped?: boolean;
  stdout?: string;
  stderr?: string;
  error?: string;
};

export type ValidationCheckRecord = {
  step: string;
  ok: boolean;
  durationMs?: number;
  message?: string;
  changedFiles?: string[];
  missing?: string[];
  covered?: string[];
  script?: {
    script: string;
    command: string;
    args: string[];
    exitCode: number | null;
    durationMs: number;
    ok: boolean;
    skipped?: boolean;
    outputTail?: string;
  };
};

export type ValidationResult = {
  ok: boolean;
  failures: ValidationFailure[];
  changedFiles: string[];
  checks: ValidationCheckRecord[];
  durationMs: number;
};

const SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".vue",
  ".svelte",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".helix",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".vercel",
  "coverage",
  "vendor",
]);

const MAX_FILES = 3000;
const MAX_OUTPUT_TAIL = 2000;

export const DEFAULT_BATCH_SCRIPTS: readonly string[] = ["typecheck", "lint"];
export const DEFAULT_FINAL_SCRIPTS: readonly string[] = [
  "typecheck",
  "lint",
  "build",
  "test",
];

/** Snapshot application source content hashes before an OpenCode pass. */
export function snapshotSourceFiles(dir: string): SourceSnapshot {
  const snapshot: SourceSnapshot = {};
  const walk = (current: string): void => {
    if (Object.keys(snapshot).length >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (Object.keys(snapshot).length >= MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      let content: Buffer;
      try {
        content = fs.readFileSync(full);
      } catch {
        continue;
      }
      const relative = path.relative(dir, full).split(path.sep).join("/");
      snapshot[relative] = crypto.createHash("sha256").update(content).digest("hex");
    }
  };
  walk(dir);
  return snapshot;
}

/** Paths added, removed, or whose contents changed between two snapshots. */
export function changedSourceFiles(
  before: SourceSnapshot,
  after: SourceSnapshot,
): string[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const name of names) {
    if (before[name] !== after[name]) changed.push(name);
  }
  return changed.sort();
}

export function formatValidationFailure(failure: ValidationFailure): string {
  const output = failure.output ? `\n${failure.output}` : "";
  return `${failure.step}: ${failure.message}${output}`;
}

function syntaxFailure(step: string, rel: string, err: unknown): ValidationFailure {
  const detail = err instanceof Error ? err.message : String(err);
  return { step, message: `Syntax error in ${rel}: ${detail}` };
}

function looksLikeModuleSyntax(text: string): boolean {
  return /^\s*(?:import|export)\b/m.test(text);
}

function looksLikeJsx(text: string): boolean {
  return /<[A-Za-z][\w.-]*(?:\s|\/?>)/.test(text);
}

/**
 * Best-effort deterministic syntax check for changed source files. Plain
 * CommonJS/JS files are parsed with Node's vm.Script. TS/JSX/module syntax has
 * no built-in parser here; those are left to the repo's typecheck/lint scripts
 * (or skipped when the repo has none), so this step never fails on a valid file.
 */
function checkSyntax(dir: string, files: readonly string[]): ValidationFailure[] {
  const failures: ValidationFailure[] = [];
  for (const rel of files) {
    const ext = path.extname(rel).toLowerCase();
    if (!SOURCE_EXTENSIONS.has(ext)) continue;
    if (ext !== ".js" && ext !== ".cjs" && ext !== ".mjs") continue;
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) continue;
    let text: string;
    try {
      text = fs.readFileSync(full, "utf8");
    } catch {
      continue;
    }
    if ((ext === ".js" || ext === ".mjs") && (looksLikeModuleSyntax(text) || looksLikeJsx(text))) {
      continue;
    }
    if (ext === ".cjs" && looksLikeJsx(text)) continue;
    try {
      new vm.Script(text, { filename: rel });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Node's script parser does not accept some browser/ESM constructs that
      // are still valid in a bundler project; leave those to repo scripts.
      if (/import statement outside a module|Unexpected token 'export'|Cannot use import/i.test(message)) {
        continue;
      }
      if (ext === ".js" && /Unexpected token '<'|await is only valid/i.test(message)) continue;
      failures.push(syntaxFailure("syntax", rel, err));
    }
  }
  return failures;
}

function readPackageJson(dir: string): Record<string, unknown> | null {
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function objectField(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export type PackageRunner = "npm" | "pnpm" | "yarn" | "bun";

export function detectPackageRunner(
  dir: string,
  pkg: Record<string, unknown> | null = readPackageJson(dir),
): PackageRunner {
  const declared = typeof pkg?.packageManager === "string" ? pkg.packageManager.trim() : "";
  const name = declared.split("@")[0];
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") return name;
  const has = (file: string) => fs.existsSync(path.join(dir, file));
  if (has("pnpm-lock.yaml") || has("pnpm-workspace.yaml")) return "pnpm";
  if (has("yarn.lock")) return "yarn";
  if (has("bun.lock") || has("bun.lockb")) return "bun";
  return "npm";
}

function runArgs(runner: PackageRunner, script: string): string[] {
  return runner === "npm" ? ["run", script, "--silent"] : ["run", script];
}

function outputTail(result: { stdout?: string; stderr?: string }): string | undefined {
  const text = [result.stdout, result.stderr]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join("\n")
    .trim();
  if (text.length === 0) return undefined;
  return text.length > MAX_OUTPUT_TAIL ? text.slice(-MAX_OUTPUT_TAIL) : text;
}

/**
 * Run present package.json scripts in order and stop at the first failure.
 * Missing scripts are skipped and never spawn a process.
 */
export async function runValidationScripts(input: {
  dir: string;
  env: NodeJS.ProcessEnv;
  spawnCommand: SpawnCommand;
  scripts: readonly string[];
  onRun?: (run: ScriptRunRecord) => void;
}): Promise<ValidationFailure[]> {
  const pkg = readPackageJson(input.dir);
  if (!pkg) return [];
  const scripts = objectField(pkg.scripts);
  let runner = detectPackageRunner(input.dir, pkg);
  const failures: ValidationFailure[] = [];
  const run = (command: PackageRunner, name: string) =>
    input.spawnCommand(command, runArgs(command, name), { cwd: input.dir, env: input.env });
  const record = (entry: ScriptRunRecord): void => {
    try {
      input.onRun?.(entry);
    } catch {
      // Observability callbacks must not fail validation.
    }
  };
  for (const name of input.scripts) {
    const command = scripts[name];
    if (typeof command !== "string" || command.trim().length === 0) {
      record({
        script: name,
        command: runner,
        args: runArgs(runner, name),
        exitCode: null,
        durationMs: 0,
        ok: true,
        skipped: true,
      });
      continue;
    }
    let result;
    let durationMs = 0;
    const started = Date.now();
    try {
      result = await run(runner, name);
      durationMs = Date.now() - started;
    } catch (err) {
      durationMs = Date.now() - started;
      const detail = err instanceof Error ? err.message : String(err);
      const missingBinary = /ENOENT|not found|no such file/i.test(detail);
      if (missingBinary && runner !== "npm") {
        // A repo can carry bun.lock/packageManager metadata while CI or a
        // contributor only has npm installed; fall back to npm run rather than
        // failing validation because the preferred runner binary is absent.
        const fallbackStarted = Date.now();
        try {
          result = await run("npm", name);
          durationMs = Date.now() - fallbackStarted;
          runner = "npm";
        } catch (fallbackErr) {
          durationMs = Date.now() - fallbackStarted;
          const fallbackDetail =
            fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          const message = `${name} failed to start (${runner} ${runArgs(runner, name).join(" ")}): ${detail}; npm fallback failed: ${fallbackDetail}`;
          failures.push({ step: name, message });
          record({
            script: name,
            command: runner,
            args: runArgs(runner, name),
            exitCode: null,
            durationMs,
            ok: false,
            error: message,
          });
          break;
        }
      } else {
        const message = `${name} failed to start (${runner} ${runArgs(runner, name).join(" ")}): ${detail}`;
        failures.push({ step: name, message });
        record({
          script: name,
          command: runner,
          args: runArgs(runner, name),
          exitCode: null,
          durationMs,
          ok: false,
          error: message,
        });
        break;
      }
    }
    if (result && result.code !== 0) {
      const args = runArgs(runner, name);
      failures.push({
        step: name,
        message: `${name} failed (${runner} ${args.join(" ")} exited ${result.code}).`,
        ...(outputTail(result) !== undefined ? { output: outputTail(result) } : {}),
      });
      record({
        script: name,
        command: runner,
        args,
        exitCode: result.code,
        durationMs,
        ok: false,
        ...(result.stdout !== undefined ? { stdout: result.stdout } : {}),
        ...(result.stderr !== undefined ? { stderr: result.stderr } : {}),
      });
      break;
    }
    record({
      script: name,
      command: runner,
      args: runArgs(runner, name),
      exitCode: result?.code ?? 0,
      durationMs,
      ok: true,
      ...(result?.stdout !== undefined ? { stdout: result.stdout } : {}),
      ...(result?.stderr !== undefined ? { stderr: result.stderr } : {}),
    });
  }
  return failures;
}

/**
 * Per-batch ladder: changed-file check -> syntax -> coverage -> scripts.
 * `scripts` defaults to typecheck/lint for direct callers; the track loop
 * passes an empty list so full-repo lint/typecheck run once at final validation.
 */
export async function validateBatch(input: {
  dir: string;
  env: NodeJS.ProcessEnv;
  spawnCommand: SpawnCommand;
  events: readonly CoverageEvent[];
  before: SourceSnapshot;
  alreadyCovered?: boolean;
  /** Files already known to be edited, even when the snapshot walk capped out. */
  knownChangedFiles?: readonly string[];
  /** Extra files to inspect for coverage (for example plan hint files). */
  coverageFiles?: readonly string[];
  /** Repo-wide verification has no before/after edit window; skip that check. */
  skipChangedFileCheck?: boolean;
  /** Package scripts to run after coverage passes. Empty skips script execution. */
  scripts?: readonly string[];
  onScriptRun?: (run: ScriptRunRecord) => void;
}): Promise<ValidationResult> {
  const startedAt = Date.now();
  const checks: ValidationCheckRecord[] = [];
  const after = snapshotSourceFiles(input.dir);
  const changedFiles = [
    ...new Set([
      ...changedSourceFiles(input.before, after),
      ...(input.knownChangedFiles ?? []).filter((relative) =>
        fs.existsSync(path.join(input.dir, relative)),
      ),
    ]),
  ].sort();
  const finish = (
    ok: boolean,
    failures: ValidationFailure[],
  ): ValidationResult => ({
    ok,
    failures,
    changedFiles,
    checks,
    durationMs: Date.now() - startedAt,
  });
  if (!input.skipChangedFileCheck && !input.alreadyCovered && changedFiles.length === 0) {
    const message =
      "OpenCode made no source changes and the batch events were not already covered.";
    checks.push({ step: "source_changes", ok: false, message, changedFiles });
    return finish(false, [{ step: "no_source_changes", message }]);
  }
  checks.push({
    step: "source_changes",
    ok: true,
    changedFiles,
    ...(input.alreadyCovered && changedFiles.length === 0 ? { message: "already covered" } : {}),
  });
  const syntax = checkSyntax(input.dir, changedFiles);
  if (syntax.length > 0) {
    checks.push({
      step: "syntax",
      ok: false,
      message: syntax.map((failure) => failure.message).join("; "),
      changedFiles,
    });
    return finish(false, syntax);
  }
  checks.push({ step: "syntax", ok: true, changedFiles });
  const coverageFiles = [
    ...new Set([...changedFiles, ...(input.coverageFiles ?? [])]),
  ].sort();
  const missing = missingPlanEvents(input.dir, input.events, coverageFiles);
  const wanted = [...new Set(input.events.map((event) => String(event?.name ?? "").trim()).filter(Boolean))];
  const missingSet = new Set(missing);
  const covered = wanted.filter((name) => !missingSet.has(name));
  if (missing.length > 0) {
    checks.push({
      step: "coverage",
      ok: false,
      message: `Missing tracking calls for approved events: ${missing.join(", ")}.`,
      missing,
      covered,
    });
    return finish(false, [
      {
        step: "coverage",
        message: `Missing tracking calls for approved events: ${missing.join(", ")}.`,
      },
    ]);
  }
  checks.push({ step: "coverage", ok: true, missing: [], covered });
  const configuredScripts = input.scripts ?? DEFAULT_BATCH_SCRIPTS;
  if (configuredScripts.length > 0) {
    const scriptRuns: ScriptRunRecord[] = [];
    const scripts = await runValidationScripts({
      dir: input.dir,
      env: input.env,
      spawnCommand: input.spawnCommand,
      scripts: configuredScripts,
      onRun: (run) => {
        scriptRuns.push(run);
        try {
          input.onScriptRun?.(run);
        } catch {
          // Observability callbacks must not fail validation.
        }
      },
    });
    for (const run of scriptRuns) {
      const tail = outputTail({ stdout: run.stdout, stderr: run.stderr });
      checks.push({
        step: run.skipped ? "script" : run.script,
        ok: run.ok,
        ...(run.skipped ? { message: `${run.script} script not configured` } : {}),
        ...(run.error ? { message: run.error } : {}),
        script: {
          script: run.script,
          command: run.command,
          args: run.args,
          exitCode: run.exitCode,
          durationMs: run.durationMs,
          ok: run.ok,
          ...(run.skipped ? { skipped: true } : {}),
          ...(tail !== undefined ? { outputTail: tail } : {}),
        },
      });
    }
    if (scripts.length > 0) {
      return finish(false, scripts);
    }
  }
  return finish(true, []);
}

/**
 * Final repo checks run once before declaring track complete. Build and test
 * are deliberately deferred to the final check so each batch stays fast.
 */
export async function validateFinalScripts(input: {
  dir: string;
  env: NodeJS.ProcessEnv;
  spawnCommand: SpawnCommand;
  includeBatchScripts?: boolean;
  /** Explicit script order. Overrides includeBatchScripts when present. */
  scripts?: readonly string[];
  onScriptRun?: (run: ScriptRunRecord) => void;
}): Promise<ValidationFailure[]> {
  const scripts =
    input.scripts ??
    (input.includeBatchScripts
      ? DEFAULT_FINAL_SCRIPTS
      : ["build", "test"]);
  return runValidationScripts({
    dir: input.dir,
    env: input.env,
    spawnCommand: input.spawnCommand,
    scripts,
    ...(input.onScriptRun ? { onRun: input.onScriptRun } : {}),
  });
}
