import fs from "node:fs";
import path from "node:path";

export type RepoCall = {
  name: string;
  file: string;
  line: number;
  kind: string;
};

export type RepoSurface = {
  kind: string;
  file: string;
  line: number;
  hint: string;
  route?: string;
};

export type RepoEvidence = {
  filesScanned: number;
  existingCalls: RepoCall[];
  routes: string[];
  surfaces: RepoSurface[];
};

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
const MAX_CALLS = 2000;
const MAX_ROUTES = 500;
const MAX_SURFACES = 5000;
const MAX_SURFACE_CANDIDATES = 10000;
const MAX_HINT_CHARS = 200;
const MAX_FORMAT_CHARS = 20000;

const CALL_RE =
  /(?<![A-Za-z0-9_$])((?:[A-Za-z_$][\w$]*\.)*(trackEvent|trackOnboardingEvent|trackPageView|track|capture))\s*\(\s*(?:(["'`])([^"'`\r\n]+)\3|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*))/g;

const SURFACE_PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: "try", re: /\btry\s*\{/ },
  { kind: "catch", re: /(?<!\.)\bcatch\s*(?:\(|\{)/ },
  { kind: "promise-catch", re: /\.catch\s*\(/ },
  { kind: "throw", re: /\bthrow\s+new\s+(?:[A-Za-z_$][\w$]*)?Error\b/ },
  { kind: "fetch", re: /\bfetch\s*\(/ },
  { kind: "form", re: /<form\b/i },
  {
    kind: "keyword",
    re: /\b(?:upload|deploy|save|delete|connect|login|sign\s+in|checkout|payment|submit)\b/i,
  },
];

const ROUTE_LITERAL_PATTERNS: RegExp[] = [
  /\bpath\s*:\s*(["'`])(\/[^"'`\r\n]*)\1/g,
  /\b(?:router|app)\.(?:get|post|put|patch|delete|all|use)\s*\(\s*(["'`])(\/[^"'`\r\n]*)\1/g,
];

type SourceFile = { full: string; rel: string; text: string };

/** Deterministic, no-LLM repository scan used as planning evidence. */
export function scanRepoEvidence(dir: string): RepoEvidence {
  const root = path.resolve(dir);
  const files = sourceFiles(root);
  const sources: SourceFile[] = [];
  for (const full of files) {
    const text = readText(full);
    if (text === null) continue;
    const rel = path.relative(root, full).split(path.sep).join("/");
    sources.push({ full, rel, text });
  }

  const stripped = sources.map((source) => ({
    rel: source.rel,
    text: stripCommentsKeepLines(source.text),
  }));
  const textsByFile = new Map(stripped.map((item) => [item.rel, item.text]));
  const allTexts = stripped.map((item) => item.text);
  const constants = collectStringConstants(allTexts);
  const templateValues = collectAllStringValues(allTexts);

  const routes = new Set<string>();
  const routeByFile = new Map<string, string>();
  const calls: RepoCall[] = [];
  const callSeen = new Set<string>();
  const surfaces: RepoSurface[] = [];
  const surfaceSeen = new Set<string>();

  for (const source of stripped) {
    const { rel, text } = source;
    const fileRoutes = routesFromPath(rel);
    for (const route of fileRoutes) {
      routes.add(route);
      if (!routeByFile.has(rel)) routeByFile.set(rel, route);
    }
    const lineStarts = lineStartOffsets(text);

    for (const pattern of ROUTE_LITERAL_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(text)) !== null) {
        const route = normalizeRouteLiteral(match[2] ?? "");
        if (route) routes.add(route);
      }
    }

    CALL_RE.lastIndex = 0;
    let callMatch: RegExpExecArray | null;
    while ((callMatch = CALL_RE.exec(text)) !== null) {
      if (insideStringLiteralOnLine(text, callMatch.index)) continue;
      const base = callMatch[2];
      const literal = callMatch[4];
      const identifier = callMatch[5];
      const names: string[] = [];
      if (literal) {
        const raw = literal.trim();
        if (raw.includes("${")) {
          names.push(...expandTemplateEventNames(raw, templateValues));
        } else if (raw) {
          names.push(raw);
        }
      } else if (identifier) {
        // Only resolve module/object constants. Passing local parameters such as
        // `capture(name, props)` must not turn a common variable name into a
        // false event match.
        if (identifier.includes(".") || /^[A-Z_$]/.test(identifier)) {
          const resolved = resolveConstant(identifier, constants) ?? "";
          if (resolved.includes("${")) {
            names.push(...expandTemplateEventNames(resolved, templateValues));
          } else if (resolved) {
            names.push(resolved);
          }
        }
      }
      if (base === "trackPageView") {
        names.length = 0;
        names.push("$pageview");
      }
      if (names.length === 0) continue;
      const line = lineNumberAt(lineStarts, callMatch.index);
      const kind =
        base === "trackEvent" || base === "trackOnboardingEvent" || base === "trackPageView"
          ? base
          : base === "track"
            ? "track"
            : "capture";
      for (const name of names) {
        const key = `${rel}:${line}:${kind}:${name}`;
        if (callSeen.has(key)) continue;
        if (calls.length >= MAX_CALLS) continue;
        callSeen.add(key);
        calls.push({ name, file: rel, line, kind });
      }
    }

    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (surfaces.length >= MAX_SURFACE_CANDIDATES) break;
      const rawLine = lines[index];
      if (rawLine.trim().length === 0) continue;
      for (const pattern of SURFACE_PATTERNS) {
        if (!pattern.re.test(rawLine)) continue;
        const line = index + 1;
        const key = `${rel}:${line}:${pattern.kind}`;
        if (surfaceSeen.has(key)) continue;
        surfaceSeen.add(key);
        const surface: RepoSurface = {
          kind: pattern.kind,
          file: rel,
          line,
          hint: compactHint(rawLine),
          ...(routeByFile.has(rel) ? { route: routeByFile.get(rel) } : {}),
        };
        surfaces.push(surface);
      }
    }
  }

  calls.sort(compareByFileLineNameKind);
  surfaces.sort(compareSurfaces);

  const routeList = [...routes].sort();

  return {
    filesScanned: sources.length,
    existingCalls: calls,
    routes: routeList.slice(0, MAX_ROUTES),
    surfaces: surfaces.slice(0, MAX_SURFACES),
  };
}

export type RepoEvidenceFormatOptions = {
  /** Include every route, existing call, and candidate surface (no truncation). */
  complete?: boolean;
  /** Compact counts only, for the prompt when full evidence lives in a file. */
  summary?: boolean;
};

export function formatRepoEvidence(
  evidence: RepoEvidence,
  options: RepoEvidenceFormatOptions = {},
): string {
  const complete = options.complete === true;
  const uniqueCalls: RepoCall[] = [];
  const seenCalls = new Set<string>();
  for (const call of evidence.existingCalls) {
    if (seenCalls.has(call.name)) continue;
    seenCalls.add(call.name);
    uniqueCalls.push(call);
  }
  if (options.summary === true) {
    return [
      `Files scanned: ${evidence.filesScanned}`,
      `Routes: ${evidence.routes.length}`,
      `Existing tracking calls: ${evidence.existingCalls.length} (${uniqueCalls.length} unique event names)`,
      `Candidate surfaces: ${evidence.surfaces.length}`,
    ].join("\n");
  }
  const lines: string[] = [`Files scanned: ${evidence.filesScanned}`];
  if (evidence.routes.length > 0) {
    if (complete) {
      lines.push(`Routes (${evidence.routes.length}): ${evidence.routes.join(", ")}`);
    } else {
      lines.push(`Routes: ${evidence.routes.slice(0, 60).join(", ")}`);
      if (evidence.routes.length > 60) {
        lines.push(`Routes truncated: ${evidence.routes.length - 60} more`);
      }
    }
  }
  if (evidence.existingCalls.length > 0) {
    lines.push(
      complete
        ? `Existing tracking calls (${uniqueCalls.length} unique event names):`
        : "Existing tracking calls:",
    );
    const shownCalls = complete ? uniqueCalls : uniqueCalls.slice(0, 260);
    for (const call of shownCalls) {
      lines.push(`- ${call.file}:${call.line} ${call.kind} ${call.name}`);
    }
    if (!complete && uniqueCalls.length > 260) {
      lines.push(`- ... ${uniqueCalls.length - 260} more events`);
    }
  } else {
    lines.push("Existing tracking calls: none found");
  }
  if (evidence.surfaces.length > 0) {
    lines.push(
      complete ? `Candidate surfaces (${evidence.surfaces.length}):` : "Candidate surfaces:",
    );
    const shownSurfaces = complete ? evidence.surfaces : evidence.surfaces.slice(0, 60);
    for (const surface of shownSurfaces) {
      const route = surface.route ? ` [${surface.route}]` : "";
      lines.push(`- ${surface.file}:${surface.line} ${surface.kind}${route}: ${surface.hint}`);
    }
    if (!complete && evidence.surfaces.length > 60) {
      lines.push(`- ... ${evidence.surfaces.length - 60} more surfaces`);
    }
  }
  let text = lines.join("\n");
  if (!complete && text.length > MAX_FORMAT_CHARS) {
    text = `${text.slice(0, MAX_FORMAT_CHARS - 1).trimEnd()}…`;
  }
  return text;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  walk(dir, files);
  return files;
}

function walk(dir: string, files: string[]): void {
  if (files.length >= MAX_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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
    if (/^(?:fixtures?|mocks?|stories)\.(?:[cm]?[jt]sx?|vue|svelte)$/i.test(entry.name)) continue;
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

/** Remove JS comments while keeping newlines so line numbers stay stable. */
function stripCommentsKeepLines(text: string): string {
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
      while (i < length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * True when the position sits inside a quoted string on its line. Real calls
 * like trackEvent('name') match at the callee before the quote; sample code
 * embedded in fixture/text strings matches inside the outer quote.
 */
function insideStringLiteralOnLine(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf("\n", Math.max(0, index - 1)) + 1;
  let quote: string | null = null;
  for (let i = lineStart; i < index; i += 1) {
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
    }
  }
  return quote !== null;
}

function lineStartOffsets(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineNumberAt(starts: number[], index: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (starts[mid] <= index) low = mid + 1;
    else high = mid - 1;
  }
  return Math.max(1, high + 1);
}

function collectStringConstants(texts: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const add = (key: string, value: string) => {
    if (!key || !value) return;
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

function collectAllStringValues(texts: readonly string[]): Map<string, string[]> {
  const out = new Map<string, Set<string>>();
  const add = (key: string, value: string) => {
    if (!key || !value) return;
    const set = out.get(key) ?? new Set<string>();
    if (set.size < 20) set.add(value);
    out.set(key, set);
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
  return new Map([...out.entries()].map(([key, values]) => [key, [...values]]));
}

function resolveConstant(identifier: string, constants: Map<string, string>): string | undefined {
  const full = constants.get(identifier);
  if (full) return full;
  const last = identifier.split(".").at(-1) ?? identifier;
  return constants.get(last);
}

function templateConstantValues(
  identifier: string,
  values: Map<string, string[]>,
): string[] {
  const full = values.get(identifier);
  if (full && full.length > 0) return full;
  const last = identifier.split(".").at(-1) ?? identifier;
  return values.get(last) ?? [];
}

/**
 * Expand simple static template event names such as
 * `${analyticsEventPrefix}_shared` across every observed string value of the
 * variable in the repository. Unresolved templates are skipped instead of being
 * reported as literal event names.
 */
function expandTemplateEventNames(
  raw: string,
  values: Map<string, string[]>,
): string[] {
  const parts: string[] = [];
  let cursor = 0;
  let combinations: string[] = [""];
  const pattern = /\$\{([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw)) !== null) {
    const literal = raw.slice(cursor, match.index);
    const choices = templateConstantValues(match[1], values);
    if (choices.length === 0) return [];
    combinations = combinations
      .flatMap((prefix) => choices.map((choice) => `${prefix}${literal}${choice}`))
      .slice(0, 20);
    cursor = match.index + match[0].length;
  }
  const tail = raw.slice(cursor);
  const expanded = combinations
    .map((prefix) => `${prefix}${tail}`.trim())
    .filter((name) => name.length > 0 && !name.includes("${"));
  return [...new Set(expanded)];
}

function routesFromPath(rel: string): string[] {
  const parts = rel.split("/");
  const ext = path.posix.extname(rel).toLowerCase();
  if (!SCAN_EXTENSIONS.has(ext)) return [];
  const base = path.posix.basename(rel, ext);
  const routes: string[] = [];

  const appIndex = parts.indexOf("app");
  if (appIndex >= 0 && base === "page") {
    routes.push(routeFromSegments(parts.slice(appIndex + 1, -1)));
  }

  const pagesIndex = parts.indexOf("pages");
  if (pagesIndex >= 0) {
    if (!base.startsWith("_") && !["404", "500"].includes(base)) {
      const segments = parts.slice(pagesIndex + 1, -1);
      if (base !== "index") segments.push(base);
      routes.push(routeFromSegments(segments));
    }
  }

  const routesIndex = parts.indexOf("routes");
  if (routesIndex >= 0 && base === "+page") {
    routes.push(routeFromSegments(parts.slice(routesIndex + 1, -1)));
  }

  return routes;
}

function routeFromSegments(segments: string[]): string {
  const out = segments
    .filter((segment) => segment.length > 0 && !/^\(.+\)$/.test(segment))
    .map((segment) => {
      const catchAll = /^\[\[?\.\.\.([^\]]+)\]\]?$/.exec(segment);
      if (catchAll) return `:${catchAll[1]}`;
      const optional = /^\[\[([^\]]+)\]\]$/.exec(segment);
      if (optional) return `:${optional[1].replace(/^\.\.\./, "")}`;
      const dynamic = /^\[([^\]]+)\]$/.exec(segment);
      if (dynamic) return `:${dynamic[1].replace(/^\.\.\./, "")}`;
      return segment;
    });
  return out.length > 0 ? `/${out.join("/")}` : "/";
}

function normalizeRouteLiteral(raw: string): string {
  let route = raw.trim();
  if (!route.startsWith("/")) return "";
  if (route.includes("${") || /\s/.test(route)) return "";
  route = route.split(/[?#]/)[0] ?? route;
  if (route.length > 120) return "";
  if (route.length > 1 && route.endsWith("/")) route = route.replace(/\/+$/, "");
  return route || "/";
}

function compactHint(line: string): string {
  const compact = line.replace(/\s+/g, " ").trim();
  if (compact.length <= MAX_HINT_CHARS) return compact;
  return `${compact.slice(0, MAX_HINT_CHARS - 1)}…`;
}

function compareByFileLineNameKind(a: RepoCall, b: RepoCall): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}

function compareSurfaces(a: RepoSurface, b: RepoSurface): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}
