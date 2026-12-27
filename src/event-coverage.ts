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
const BASE_CALLEES = ["trackEvent", "track", "capture"] as const;

function callPattern(callees: readonly string[]): RegExp {
  const names = callees.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(
    `(?:\\b(?:${names.join("|")}))\\s*\\(\\s*(?:(["'\`])([^"'\`\\r\\n]+)\\1|([A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*)*))`,
    "g",
  );
}

/** Return approved event names that have no real tracking call in source. */
export function missingPlanEvents(
  dir: string,
  events: readonly CoverageEvent[],
  extraFiles: readonly string[] = [],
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
  const seenFiles = new Set<string>();
  // Always inspect the files just edited first: a huge monorepo can hit the
  // walk cap before it ever reaches the package that was instrumented.
  for (const rel of extraFiles) {
    const full = path.isAbsolute(rel) ? rel : path.resolve(dir, rel);
    if (seenFiles.has(full)) continue;
    if (!SCAN_EXTENSIONS.has(path.extname(full).toLowerCase())) continue;
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > MAX_BYTES) continue;
    } catch {
      continue; // removed file
    }
    seenFiles.add(full);
    files.push(full);
  }
  walk(dir, files, seenFiles);
  const texts: string[] = [];
  for (const file of files) {
    const text = readText(file);
    if (text) texts.push(stripComments(text));
  }
  const constants = collectConstants(texts, wantedSet);
  const wrappers = collectWrapperNames(texts);
  const callRe = callPattern([...BASE_CALLEES, ...wrappers]);
  const found = new Set<string>();
  for (const text of texts) {
    // The trackPageView helper emits the canonical `$pageview` event, not a
    // literal string at the call site. Some apps have their own pageview
    // wrapper (for example `eventTracker(AnalyticsType['PAGEVIEW'], …)`).
    if (
      wantedSet.has("$pageview") &&
      (/\btrackPageView\s*\(/.test(text) ||
        /\bPAGEVIEW\b/.test(text) ||
        /['"]PAGEVIEW['"]/.test(text))
    ) {
      found.add("$pageview");
    }
    callRe.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = callRe.exec(text)) !== null) {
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

/**
 * Functions that forward their first parameter into a tracking call:
 *   function trackOnboardingEvent(event, properties) { trackEvent(event, properties); }
 * Calls to that wrapper with a literal or resolved constant count as real
 * tracking calls too. Resolve wrapper-to-wrapper delegation to a fixed point.
 */
function collectWrapperNames(texts: readonly string[]): Set<string> {
  const definitions: { name: string; params: string[]; body: string }[] = [];
  for (const text of texts) {
    for (const def of functionDefinitions(text)) definitions.push(def);
  }
  const wrappers = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    const callees = [...BASE_CALLEES, ...wrappers];
    const calleeRe = new RegExp(
      `(?:\\b(?:${callees.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}))\\s*\\(\\s*([A-Za-z_$][\\w$]*)`,
    );
    for (const def of definitions) {
      if (wrappers.has(def.name)) continue;
      const match = calleeRe.exec(def.body);
      if (match && def.params.includes(match[1])) {
        wrappers.add(def.name);
        changed = true;
      }
    }
  }
  return wrappers;
}

function functionDefinitions(
  text: string,
): { name: string; params: string[]; body: string }[] {
  const out: { name: string; params: string[]; body: string }[] = [];
  const declRe = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(text)) !== null) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = matchingDelimiter(text, openParen, "(", ")");
    if (closeParen === null) continue;
    const openBrace = nextNonSpaceChar(text, closeParen + 1, "{");
    if (openBrace === null) continue;
    const closeBrace = matchingDelimiter(text, openBrace, "{", "}");
    if (closeBrace === null) continue;
    out.push({
      name: match[1],
      params: parseParams(text.slice(openParen + 1, closeParen)),
      body: text.slice(openBrace, closeBrace + 1),
    });
  }
  const arrowRe =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g;
  while ((match = arrowRe.exec(text)) !== null) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = matchingDelimiter(text, openParen, "(", ")");
    if (closeParen === null) continue;
    const rest = text.slice(closeParen + 1);
    const arrow = /^\s*(?::[^=]+)?=>\s*/.exec(rest);
    if (!arrow) continue;
    const openBrace = nextNonSpaceChar(text, closeParen + 1 + arrow[0].length, "{");
    if (openBrace === null) continue;
    const closeBrace = matchingDelimiter(text, openBrace, "{", "}");
    if (closeBrace === null) continue;
    out.push({
      name: match[1],
      params: parseParams(text.slice(openParen + 1, closeParen)),
      body: text.slice(openBrace, closeBrace + 1),
    });
  }
  return out;
}

function nextNonSpaceChar(text: string, start: number, wanted: string): number | null {
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    if (ch === wanted) return i;
    if (ch === ";" || ch === "=") return null;
  }
  return null;
}

function parseParams(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === "\\") {
        if (i + 1 < text.length) current += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "<" || ch === "[" || ch === "{") depth += 1;
    else if (ch === ")" || ch === ">" || ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts
    .map((part) => part.trim().replace(/^\.\.\./, "").split(/[:=?]/)[0]?.trim() ?? "")
    .filter((part) => /^[A-Za-z_$][\w$]*$/.test(part));
}

function matchingDelimiter(
  text: string,
  open: number,
  openChar: string,
  closeChar: string,
): number | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return null;
}

function matchingBrace(text: string, open: number): number | null {
  return matchingDelimiter(text, open, "{", "}");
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

function walk(dir: string, files: string[], seenFiles: Set<string> = new Set()): void {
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
      walk(full, files, seenFiles);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SCAN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    if (entry.name.endsWith(".d.ts")) continue;
    if (/\.(?:test|spec)\.[^.]+$/i.test(entry.name)) continue;
    if (seenFiles.has(full)) continue;
    seenFiles.add(full);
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
