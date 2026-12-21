import fs from "node:fs";
import path from "node:path";

import { CLOUD_INGEST_URL } from "./config.js";
import { detectFramework, envNames } from "./init.js";
import type {
  FallbackTask,
  ImplementationPlan,
  InstrumentationPlan,
  PlanEdit,
} from "./plan.js";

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
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".vercel",
  "coverage",
  ".helix",
  "vendor",
  "docs",
  "doc",
  "scripts",
]);

const TEST_DIRS = new Set(["test", "tests", "__tests__", "e2e", "cypress", "playwright"]);

const POSTHOG_PACKAGES = [
  "posthog-js",
  "posthog-node",
  "posthog-react-native",
  "posthog",
];

const POSTHOG_IMPORT_RE =
  /(?:from\s+|require\s*\(\s*)['"](?:posthog-js|posthog-node|posthog-react-native|posthog)['"]/;
const POSTHOG_CALL_RE =
  /\bposthog\s*\.\s*(init|capture|identify|group|reset|register|alias|get_distinct_id)\s*\(/;
const POSTHOG_ENV_RE = /(?:NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_)?POSTHOG_(KEY|HOST)\b/g;
const POSTHOG_HOST_URL_RE =
  /https?:\/\/(?:us\.i\.posthog\.com|eu\.i\.posthog\.com|app\.posthog\.com|us\.posthog\.com|eu\.posthog\.com)(?::\d+)?(?:\/[^\s'"`)]*)?/gi;

function matchInComment(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  const lineEndRaw = text.indexOf("\n", index);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const before = text.slice(lineStart, index);
  const trimmed = before.trimStart();
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
    return true;
  }
  return before.includes("//") || before.includes("/*");
}

function isTestFile(rel: string): boolean {
  const normalized = rel.replace(/\\/g, "/");
  if (/\.(?:test|spec)\.[^./]+$/i.test(normalized)) return true;
  return normalized.split("/").some((part) => TEST_DIRS.has(part));
}

function sourceFiles(dir: string, includeTests: boolean): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    if (out.length >= 3000) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (!includeTests && TEST_DIRS.has(entry.name)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      if (entry.name.endsWith(".d.ts")) continue;
      const rel = path.relative(dir, full).split(path.sep).join("/");
      if (!includeTests && isTestFile(rel)) continue;
      out.push(rel);
    }
  };
  walk(dir);
  return out.sort();
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function stripCommentsForCheck(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\n)\s*\/\/[^\n]*/g, "$1");
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function envTargets(env: { key: string; host: string }): Record<"KEY" | "HOST", string> {
  return {
    KEY: env.key,
    HOST: env.host,
  };
}

/**
 * Deterministic PostHog -> Cauldron migration recipe. The planner owns the
 * measurement plan and funnel/event mapping; this function owns the mechanical
 * SDK wiring the model should not have to guess: env var names, old-host URL,
 * dependency removal, and test/old-provider cleanup tasks.
 */
export function applyMigrationRecipe(
  plan: InstrumentationPlan,
  dir: string,
): void {
  if (plan.mode !== "migrate") return;
  const providers = (plan.migration?.providers ?? []).map((item) => String(item).toLowerCase());
  if (!providers.includes("posthog")) return;

  let pkg: Record<string, unknown> | null = null;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    pkg = null;
  }
  const framework = detectFramework(pkg);
  const env = envNames(framework);
  const targets = envTargets(env);
  const current: ImplementationPlan = plan.implementation ?? {
    strategy: plan.events.some((event) => event.origin === "new")
      ? "migrate_and_insert"
      : "migrate_only",
    edits: [],
  };
  const edits: PlanEdit[] = [...(current.edits ?? [])];
  const fallbackTasks: FallbackTask[] = [...(current.fallbackTasks ?? [])];
  const editIds = new Set(edits.map((edit) => edit.id));
  const fallbackIds = new Set(fallbackTasks.map((task) => task.id));
  const addEdit = (edit: PlanEdit): void => {
    let id = edit.id;
    let count = 2;
    while (editIds.has(id)) {
      id = `${edit.id}-${count}`;
      count += 1;
    }
    editIds.add(id);
    edits.push({ ...edit, id });
  };
  const existingEditsForFile = (file: string): PlanEdit[] =>
    edits.filter((edit) => edit.file === file);
  const coveredFiles = new Set<string>([
    ...edits.map((edit) => edit.file),
    ...fallbackTasks.flatMap((task) => task.files ?? []),
  ]);

  const appFiles = sourceFiles(dir, false);
  for (const rel of appFiles) {
    const full = path.join(dir, rel);
    const text = readText(full);
    if (!text) continue;
    const fileEdits = existingEditsForFile(rel);

    // Migrate old provider env variable names to the exact Cauldron env names
    // written by the CLI for this framework.
    const tokens = new Map<
      string,
      { suffix: "KEY" | "HOST"; matches: Array<{ line: number; occurrence: number }> }
    >();
    const seenTokenCounts = new Map<string, number>();
    for (const match of text.matchAll(POSTHOG_ENV_RE)) {
      const index = match.index ?? 0;
      const token = match[0];
      const occurrence = (seenTokenCounts.get(token) ?? 0) + 1;
      seenTokenCounts.set(token, occurrence);
      if (matchInComment(text, index)) continue;
      const suffix = (match[1] as "KEY" | "HOST") ?? "KEY";
      const entry = tokens.get(token) ?? { suffix, matches: [] };
      entry.matches.push({ line: lineNumberAt(text, index), occurrence });
      tokens.set(token, entry);
    }
    for (const [token, info] of tokens) {
      info.matches.forEach((match) => {
        const coveredByPlanner = fileEdits.some(
          (edit) =>
            edit.anchor.includes(token) &&
            Math.abs((edit.lineHint ?? 0) - match.line) <= 3,
        );
        if (coveredByPlanner) return;
        addEdit({
          id: `migrate-env-${slug(rel)}-${slug(token)}-${match.occurrence}`,
          file: rel,
          lineHint: match.line,
          anchor: token,
          occurrence: match.occurrence,
          op: "replace",
          text: targets[info.suffix],
          kind: "config",
        });
      });
    }

    const urlMatches = [...text.matchAll(POSTHOG_HOST_URL_RE)].filter(
      (match) => !matchInComment(text, match.index ?? 0),
    );
    urlMatches.forEach((match, index) => {
      const token = match[0];
      const lineHint = lineNumberAt(text, match.index ?? 0);
      const coveredByPlanner = fileEdits.some(
        (edit) =>
          edit.anchor.includes(token) &&
          Math.abs((edit.lineHint ?? 0) - lineHint) <= 3,
      );
      if (coveredByPlanner) return;
      addEdit({
        id: `migrate-env-url-${slug(rel)}-${index + 1}`,
        file: rel,
        lineHint,
        anchor: token,
        occurrence: index + 1,
        op: "replace",
        text: CLOUD_INGEST_URL,
        kind: "config",
      });
    });
  }

  // Any old-provider app source file not covered by deterministic edits or an
  // existing fallback task gets one bounded fallback task.
  for (const rel of appFiles) {
    if (coveredFiles.has(rel)) continue;
    const text = stripCommentsForCheck(readText(path.join(dir, rel)));
    if (!POSTHOG_IMPORT_RE.test(text) && !POSTHOG_CALL_RE.test(text)) continue;
    const id = `migrate-old-provider-${slug(rel)}`;
    if (!fallbackIds.has(id)) {
      fallbackIds.add(id);
      fallbackTasks.push({
        id,
        files: [rel],
        prompt:
          "Replace the remaining posthog-js/PostHog usage in this file with helix-cauldron using createClient/track/identify, remove old SDK imports/calls, and preserve the existing event names and behavior.",
        maxAttempts: 2,
      });
    }
    coveredFiles.add(rel);
  }

  // Tests and mocks still bound to the old provider need a bounded update task.
  const oldProviderTests = sourceFiles(dir, true).filter((rel) => {
    if (!isTestFile(rel)) return false;
    if (coveredFiles.has(rel)) return false;
    const text = readText(path.join(dir, rel));
    return (
      POSTHOG_IMPORT_RE.test(text) ||
      POSTHOG_CALL_RE.test(text) ||
      /vi\.mock\(\s*['"]posthog-js['"]/.test(text) ||
      /NEXT_PUBLIC_POSTHOG_|VITE_POSTHOG_|POSTHOG_KEY/.test(text)
    );
  });
  if (oldProviderTests.length > 0) {
    const id = "migrate-old-provider-tests";
    if (!fallbackIds.has(id)) {
      fallbackIds.add(id);
      fallbackTasks.push({
        id,
        files: oldProviderTests,
        prompt:
          "Update these test files/mocks that still reference posthog-js/PostHog so they exercise helix-cauldron via createClient/track/identify and the new Cauldron env names. Preserve the intent of each test, remove posthog-js mocks/imports, and keep tests passing.",
        maxAttempts: 2,
      });
    }
  }

  if (plan.implementation || edits.length > 0 || fallbackTasks.length > 0) {
    plan.implementation = {
      strategy:
        plan.mode === "migrate"
          ? plan.events.some((event) => event.origin === "new")
            ? "migrate_and_insert"
            : "migrate_only"
          : current.strategy,
      edits,
      ...(fallbackTasks.length > 0 ? { fallbackTasks } : {}),
    };
  }
}

/** Remove old-provider dependencies from package.json (deterministic apply). */
const NEXT_CONFIG_FILES = [
  "next.config.js",
  "next.config.mjs",
  "next.config.cjs",
  "next.config.ts",
];

/**
 * Next.js Turbopack cannot compile helix-cauldron's TypeScript entry unless it
 * is listed in transpilePackages (the pre-v3 OpenCode install brief added this
 * manually). Keep the deterministic v3 apply path equivalent.
 */
export function ensureNextTranspilePackage(
  dir: string,
  packageName: string = "helix-cauldron",
): { changed: boolean; file?: string } {
  for (const name of NEXT_CONFIG_FILES) {
    const full = path.join(dir, name);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, "utf8");
    const match = /(transpilePackages\s*:\s*\[)([^\]]*)(\])/.exec(text);
    if (!match) continue;
    const content = match[2];
    if (new RegExp(`['"]${packageName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['"]`).test(content)) {
      return { changed: false, file: name };
    }
    const quote = content.includes('"') && !content.includes("'") ? '"' : "'";
    const trimmed = content.trim();
    const nextList =
      trimmed.length === 0
        ? `${quote}${packageName}${quote}`
        : `${content.trimEnd()}, ${quote}${packageName}${quote}`;
    const next = text.replace(match[0], `${match[1]}${nextList}${match[3]}`);
    fs.writeFileSync(full, next, "utf8");
    return { changed: true, file: name };
  }
  return { changed: false };
}

export function removeOldProviderDependencies(
  dir: string,
  providers: readonly string[],
): string[] {
  const normalized = providers.map((item) => String(item).toLowerCase());
  if (!normalized.includes("posthog")) return [];
  const packageFile = path.join(dir, "package.json");
  if (!fs.existsSync(packageFile)) return [];
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(fs.readFileSync(packageFile, "utf8")) as Record<string, unknown>;
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const raw = pkg[section];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const deps = { ...(raw as Record<string, unknown>) };
    for (const dep of POSTHOG_PACKAGES) {
      if (dep in deps) {
        delete deps[dep];
        removed.push(dep);
      }
    }
    pkg[section] = deps;
  }
  if (removed.length > 0) {
    fs.writeFileSync(packageFile, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }
  return removed;
}

export function verifyProviderMigrationClean(
  dir: string,
  providers: readonly string[],
): { ok: boolean; issues: Array<{ file: string; message: string }> } {
  const normalized = providers.map((item) => String(item).toLowerCase());
  if (!normalized.includes("posthog")) return { ok: true, issues: [] };
  const issues: Array<{ file: string; message: string }> = [];
  const files = sourceFiles(dir, true);
  for (const rel of files) {
    const text = stripCommentsForCheck(readText(path.join(dir, rel)));
    if (!text) continue;
    if (POSTHOG_IMPORT_RE.test(text)) {
      issues.push({ file: rel, message: "still imports or requires a posthog package" });
      continue;
    }
    if (POSTHOG_CALL_RE.test(text)) {
      issues.push({ file: rel, message: "still calls a posthog SDK method" });
      continue;
    }
    if (!isTestFile(rel) && /(?:NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_)?POSTHOG_(?:KEY|HOST)\b/.test(text)) {
      issues.push({ file: rel, message: "still reads an old PostHog env variable" });
    }
  }
  return { ok: issues.length === 0, issues };
}
