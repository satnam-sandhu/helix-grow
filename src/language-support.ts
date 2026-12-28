import fs from "node:fs";
import path from "node:path";

export const UNSUPPORTED_LANGUAGE_CODE = "unsupported_language";

/** Source extensions the Grow instrumentation pipeline can edit safely today. */
const SUPPORTED_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".vue",
  ".svelte",
]);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ".kt": "Kotlin",
  ".kts": "Kotlin",
  ".java": "Java",
  ".swift": "Swift",
  ".m": "Objective-C",
  ".mm": "Objective-C",
  ".dart": "Dart",
  ".py": "Python",
  ".go": "Go",
  ".rb": "Ruby",
  ".php": "PHP",
  ".cs": "C#",
  ".rs": "Rust",
  ".scala": "Scala",
  ".c": "C",
  ".cc": "C++",
  ".cpp": "C++",
  ".cxx": "C++",
  ".h": "C",
  ".hpp": "C++",
  ".lua": "Lua",
  ".ex": "Elixir",
  ".exs": "Elixir",
  ".fs": "F#",
  ".clj": "Clojure",
};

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
  ".gradle",
  ".idea",
]);

const MAX_FILES = 5000;

export function unsupportedLanguageMessage(language: string): string {
  return `${language} is currently not supported. Support coming soon.`;
}

export class UnsupportedLanguageError extends Error {
  readonly code = UNSUPPORTED_LANGUAGE_CODE;
  readonly language: string;

  constructor(language: string) {
    super(unsupportedLanguageMessage(language));
    this.name = "UnsupportedLanguageError";
    this.language = language;
  }
}

/**
 * Return the dominant source language when the repository is not a
 * JavaScript/TypeScript web app, or null when instrumentation can proceed.
 */
export function detectUnsupportedLanguage(dir: string): string | null {
  const counts = new Map<string, number>();
  let supported = 0;
  let scanned = 0;
  const walk = (current: string): void => {
    if (scanned >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scanned >= MAX_FILES) return;
      if (entry.name.startsWith(".")) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (SUPPORTED_EXTENSIONS.has(ext)) {
        supported += 1;
        scanned += 1;
        continue;
      }
      const language = LANGUAGE_BY_EXTENSION[ext];
      if (!language) continue;
      counts.set(language, (counts.get(language) ?? 0) + 1);
      scanned += 1;
    }
  };
  walk(path.resolve(dir));
  if (counts.size === 0) return null;
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [language, count] = ranked[0];
  // Allow mixed monorepos with a substantial TS/JS web app (e.g. a Helix-style
  // dashboard plus a Python engine). Purely unsupported repos, or ones where
  // the unsupported language is overwhelmingly dominant, still stop here.
  if (supported > 0 && supported >= count * 0.5) return null;
  return language;
}

export function assertSupportedLanguage(dir: string): void {
  const language = detectUnsupportedLanguage(dir);
  if (language) throw new UnsupportedLanguageError(language);
}
