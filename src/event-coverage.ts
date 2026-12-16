import fs from "node:fs";
import path from "node:path";

export type CoverageEvent = { name: string };

const SCAN_EXTENSIONS = new Set([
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
  "test",
  "tests",
  "__tests__",
  "e2e",
  "cypress",
  "playwright",
  "docs",
  "doc",
]);

const MAX_FILES = 3000;
const MAX_BYTES = 400_000;

// First argument of a tracking call: a literal string, or an identifier chain
// that is resolved through a constant/object property elsewhere in source.
const CALL_RE =
  /(?:\btrackEvent|\btrack|\bcapture)\s*\(\s*(?:(["'`])([^"'`\r\n]+)\1|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*))/g;

/** Return approved event names that have no real tracking call in source. */
export function missingPlanEvents(
  dir: string,
  events: readonly CoverageEvent[],
): string[] {
  const wanted: string[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    const name = String(event?.name ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    wanted.push(name);
  }
  if (wanted.length === 0) return [];
  const wantedSet = new Set(wanted);
  const files: string[] = [];
  walk(dir, files);
  const texts: string[] = [];
  for (const file of files) {
    const text = readText(file);
    if (text) texts.push(stripComments(text));
  }
  const constants = collectConstants(texts, wantedSet);
  const found = new Set<string>();
  for (const text of texts) {
    CALL_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CALL_RE.exec(text)) !== null) {
      const literal = match[2];
      if (literal) {
        if (wantedSet.has(literal)) found.add(literal);
        continue;
      }
      const arg = match[3];
      if (!arg) continue;
      const resolved = resolveIdentifier(arg, constants, wantedSet);
      if (resolved) found.add(resolved);
    }
  }
  return wanted.filter((name) => !found.has(name));
}

function resolveIdentifier(
  arg: string,
  constants: Map<string, string>,
  wantedSet: Set<string>,
): string | undefined {
  const full = constants.get(arg);
  if (full && wantedSet.has(full)) return full;
  const last = arg.split(".").at(-1) ?? arg;
  const byLast = constants.get(last);
  if (byLast && wantedSet.has(byLast)) return byLast;
  if (wantedSet.has(last)) return last;
  return undefined;
}

function collectConstants(
  texts: readonly string[],
  wantedSet: Set<string>,
): Map<string, string> {
  const out = new Map<string, string>();
  const add = (key: string, value: string) => {
    if (!key || !wantedSet.has(value)) return;
    if (!out.has(key)) out.set(key, value);
  };
  for (const text of texts) {
    for (const match of text.matchAll(
      /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n;]+)?=\s*(["'`])([^"'`\r\n]+)\2/g,
    )) {
      add(match[1], match[3]);
    }
    for (const match of text.matchAll(
      /\b([A-Za-z_$][\w$]*)\s*=\s*(["'`])([^"'`\r\n]+)\2/g,
    )) {
      add(match[1], match[3]);
    }
    for (const match of text.matchAll(
      /\b([A-Za-z_$][\w$]*)\s*:\s*(["'`])([^"'`\r\n]+)\2/g,
    )) {
      add(match[1], match[3]);
    }
  }
  return out;
}

/** Remove JS comments without touching string or template literal contents. */
function stripComments(text: string): string {
  let out = "";
  let i = 0;
  const length = text.length;
  while (i < length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < length) {
        const current = text[i];
        out += current;
        if (current === "\\") {
          if (i + 1 < length) out += text[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (current === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function walk(dir: string, files: string[]): void {
  if (files.length >= MAX_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (files.length >= MAX_FILES) return;
    if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SCAN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    if (entry.name.endsWith(".d.ts")) continue;
    if (/\.(?:test|spec)\.[^.]+$/i.test(entry.name)) continue;
    files.push(full);
  }
}

function readText(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    if (stat.size > MAX_BYTES) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
