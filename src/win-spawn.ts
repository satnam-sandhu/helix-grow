import path from "node:path";

import { findBinaryOnPath } from "./opencode.js";

/** Windows batch shims cannot be spawned directly by CreateProcess. */
const BATCH_EXT = /\.(?:cmd|bat)$/i;
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
const SAFE_CMD_ARG = /^[A-Za-z0-9_./:@=+-]+$/;
const CMD_SHIM = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i;

export type SpawnInvocation = {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
};

function isExplicitPath(command: string): boolean {
  return path.isAbsolute(command) || /[\\/]/.test(command);
}

/**
 * Resolve a Windows command name to its real executable. Bare names go through
 * PATH + PATHEXT (so `npm` becomes `...\npm.cmd`); explicit paths are kept.
 */
export function resolveWindowsCommand(command: string, env: NodeJS.ProcessEnv): string {
  if (!command.trim()) return command;
  if (isExplicitPath(command)) return command;
  return findBinaryOnPath(command, env, "win32") ?? command;
}

function escapeArgument(arg: string, doubleEscape: boolean): string {
  if (arg.length > 0 && SAFE_CMD_ARG.test(arg)) return arg;
  let value = arg;
  // Backslashes before a quote must be doubled; the quote itself is escaped.
  value = value.replace(/(\\*)"/g, (_match, slashes: string) => `${slashes}${slashes}\\"`);
  // Trailing backslashes must be doubled so they do not escape the closing quote.
  value = value.replace(/(\\*)$/, (_match, slashes: string) => `${slashes}${slashes}`);
  value = `"${value}"`;
  value = value.replace(CMD_META, "^$1");
  if (doubleEscape) value = value.replace(CMD_META, "^$1");
  return value;
}

/**
 * Build the actual spawn call for a platform.
 *
 * On Windows, Node 22+ rejects spawning `.cmd`/`.bat` shims directly (and
 * `spawn("npm")` does not consult PATHEXT), which surfaces as `spawn npm
 * ENOENT`. Resolve the command and run batch shims through cmd.exe.
 */
export function windowsSpawnInvocation(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): SpawnInvocation {
  if (platform !== "win32") return { command, args };
  const resolved = resolveWindowsCommand(command, env);
  if (!BATCH_EXT.test(resolved)) return { command: resolved, args };
  const comspec = env.ComSpec?.trim() || env.COMSPEC?.trim() || "cmd.exe";
  // A node_modules/.bin cmd-shim reparses %*, so its args need a second escape.
  const doubleEscape = CMD_SHIM.test(resolved);
  const line = [
    resolved.replace(CMD_META, "^$1"),
    ...args.map((arg) => escapeArgument(arg, doubleEscape)),
  ].join(" ");
  return {
    command: comspec,
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}
