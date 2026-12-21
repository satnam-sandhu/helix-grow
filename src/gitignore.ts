import fs from "node:fs";
import path from "node:path";

/** The local CLI state directory that must never be committed. */
export const HELIX_DIR = ".helix";
export const HELIX_IGNORE_ENTRY = ".helix/";

const HELIX_IGNORE_MATCHES = new Set([".helix", ".helix/", "/.helix", "/.helix/"]);

export function ensureIgnore(text: string, entry: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(entry)) return text.endsWith("\n") || text.length === 0 ? text : `${text}\n`;
  const base = text.length === 0 || text.endsWith("\n") ? text : `${text}\n`;
  return `${base}${entry}\n`;
}

export function ensureHelixIgnore(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const base = text.length === 0 || text.endsWith("\n") ? text : `${text}\n`;
  if (lines.some((line) => HELIX_IGNORE_MATCHES.has(line))) return base;
  return `${base}${HELIX_IGNORE_ENTRY}\n`;
}

/**
 * Deterministically add `.helix/` to `<dir>/.gitignore`, creating the file when
 * missing. Existing equivalent entries (`.helix`, `.helix/`, `/.helix`) count
 * as already ignored. Never throws: ignore-file failures must not break a run.
 */
export function ensureHelixGitignored(dir: string): boolean {
  const file = path.join(path.resolve(dir), ".gitignore");
  let current = "";
  let exists = false;
  try {
    exists = fs.existsSync(file);
    current = exists ? fs.readFileSync(file, "utf8") : "";
  } catch {
    return false;
  }
  const next = ensureHelixIgnore(current);
  if (exists && next === current) return false;
  try {
    fs.writeFileSync(file, next);
    return true;
  } catch {
    return false;
  }
}
