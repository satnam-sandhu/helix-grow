import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const OPENCODE_CLI_PACKAGE = "@opencode/cli";
export const OPENCODE_BIN_ENV = "HELIX_OPENCODE_BIN";

export type OpenCodeBinary = {
  command: string;
  source: "bundled" | "env" | "path";
  version: string;
};

const require = createRequire(import.meta.url);
const STUB_MARKER = "postinstall script was not run";
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function ownPackageFile(): string {
  return fileURLToPath(new URL("../package.json", import.meta.url));
}

/**
 * The pinned @opencode/cli version from helix-grow's own package.json.
 * Refuse ranges: OpenCode 2.x flags and config drift between releases, and a
 * range silently resolves to whatever npm published last.
 */
export function configuredOpenCodeCliVersion(): string {
  const file = ownPackageFile();
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
    dependencies?: Record<string, unknown>;
  };
  const spec = parsed.dependencies?.[OPENCODE_CLI_PACKAGE];
  if (typeof spec !== "string" || !EXACT_VERSION.test(spec.trim())) {
    throw new Error(
      `${OPENCODE_CLI_PACKAGE} must be pinned to an exact version in helix-grow package.json (found ${JSON.stringify(spec ?? null)}).`,
    );
  }
  return spec.trim();
}

function isPostinstallStub(file: string): boolean {
  try {
    const stat = fs.statSync(file);
    if (stat.size > 1024 * 1024) return false;
    return fs.readFileSync(file, "utf8").includes(STUB_MARKER);
  } catch {
    return false;
  }
}

/** Validate an installed @opencode/cli package directory against the pin. */
export function inspectOpenCodePackage(packageDir: string, expected: string): OpenCodeBinary {
  const manifestPath = path.join(packageDir, "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { version?: unknown };
  const actual = typeof manifest.version === "string" ? manifest.version.trim() : "unknown";
  if (actual !== expected) {
    throw new Error(
      `Bundled ${OPENCODE_CLI_PACKAGE}@${actual} does not match helix-grow's pinned ${OPENCODE_CLI_PACKAGE}@${expected}. Reinstall helix-grow so its bundled OpenCode matches.`,
    );
  }
  const command = path.join(packageDir, "bin", "opencode.exe");
  if (!fs.existsSync(command)) {
    throw new Error(
      `Bundled ${OPENCODE_CLI_PACKAGE}@${expected} is missing its OpenCode binary at ${command}. Reinstall helix-grow so @opencode/cli's postinstall runs.`,
    );
  }
  if (isPostinstallStub(command)) {
    throw new Error(
      `Bundled ${OPENCODE_CLI_PACKAGE}@${expected} did not install its OpenCode binary because @opencode/cli's postinstall script did not run. Reinstall helix-grow with install scripts enabled, or run: npm rebuild ${OPENCODE_CLI_PACKAGE}`,
    );
  }
  return { command, source: "bundled", version: expected };
}

/** The bundled @opencode/cli binary, or null when the dependency is absent. */
export function bundledOpenCode(): OpenCodeBinary | null {
  const expected = configuredOpenCodeCliVersion();
  let manifestPath: string;
  try {
    manifestPath = require.resolve(`${OPENCODE_CLI_PACKAGE}/package.json`);
  } catch {
    return null;
  }
  return inspectOpenCodePackage(path.dirname(manifestPath), expected);
}

export function openCodeMissingMessage(): string {
  const expected = configuredOpenCodeCliVersion();
  return `Bundled OpenCode (${OPENCODE_CLI_PACKAGE}@${expected}) is not installed. Reinstall helix-grow so its dependencies are present, or set ${OPENCODE_BIN_ENV}.`;
}

/**
 * Resolve the OpenCode executable. The bundled dependency is authoritative so
 * every machine runs the exact version helix-grow was tested with.
 */
export async function resolveOpenCode(input: {
  env?: NodeJS.ProcessEnv;
  /** Test seam: legacy PATH-style lookup override. */
  lookupBin?: (name: string) => Promise<string | null>;
} = {}): Promise<OpenCodeBinary | null> {
  const env = input.env ?? process.env;
  const override = env[OPENCODE_BIN_ENV]?.trim();
  if (override) {
    return { command: override, source: "env", version: "override" };
  }
  if (input.lookupBin) {
    const found = await input.lookupBin("opencode");
    return found ? { command: found, source: "path", version: "unknown" } : null;
  }
  return bundledOpenCode();
}

/** The command launchOpenCode should spawn. */
export function launchOpenCodeCommand(input: {
  env: NodeJS.ProcessEnv;
  /** Custom spawners in tests keep the logical "opencode" command name. */
  injectedSpawn?: boolean;
  explicit?: string;
}): string {
  if (input.explicit?.trim()) return input.explicit.trim();
  const override = input.env[OPENCODE_BIN_ENV]?.trim();
  if (override) return override;
  if (input.injectedSpawn) return "opencode";
  const bundled = bundledOpenCode();
  if (!bundled) throw new Error(openCodeMissingMessage());
  return bundled.command;
}

function isExecutable(file: string, platform: NodeJS.Platform): boolean {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return false;
    if (platform === "win32") return true;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Cross-platform PATH lookup. Windows has no `which`; resolve PATH + PATHEXT
 * directly so npm/pnpm/rhumb checks work on native Windows too.
 */
export function findBinaryOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pathValue = env.PATH ?? env.Path ?? env.path ?? "";
  if (!pathValue) return null;
  const delimiter = platform === "win32" ? ";" : ":";
  const dirs = pathValue
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => entry.length > 0);
  const extensions =
    platform === "win32"
      ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .map((ext) => ext.trim())
          .filter((ext) => ext.length > 0)
      : [""];
  const names =
    platform === "win32"
      ? [
          ...extensions.map((ext) =>
            name.toLowerCase().endsWith(ext.toLowerCase()) ? name : `${name}${ext}`,
          ),
          name,
        ]
      : [name];
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = path.join(dir, candidate);
      if (isExecutable(full, platform)) return full;
    }
  }
  return null;
}
