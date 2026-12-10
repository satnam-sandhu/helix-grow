import { run } from "../cli.js";
import type { IO } from "../output.js";
import type { RunReporter } from "../tui.js";

export type CommandResult = {
  code: number;
  data: Record<string, unknown> | null;
  stdout: string;
  stderr: string;
};

/**
 * Run one CLI command with JSON output and no checklist. The TUI renders the
 * reporter events; the captured JSON is the command result.
 */
export async function runCommand(
  args: string[],
  reporter?: RunReporter,
): Promise<CommandResult> {
  let stdout = "";
  let stderr = "";
  const io: IO = {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    tty: false,
  };
  const argv = args.includes("--json") ? args : [...args, "--json"];
  const code = await run(argv, { io, reporter, env: process.env });
  return { code, data: parseJson(stdout), stdout, stderr };
}

export function parseJson(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    // A command may print a line before its JSON. Take the last object.
  }
  const start = trimmed.lastIndexOf("\n{");
  if (start >= 0) {
    try {
      const parsed: unknown = JSON.parse(trimmed.slice(start + 1));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  return null;
}
