import type { SpawnCommand } from "./init.js";
import {
  findBinaryOnPath,
  openCodeMissingMessage,
  resolveOpenCode,
  type OpenCodeBinary,
} from "./opencode.js";
import {
  ensureRhumb,
  type RhumbTimeouts,
  type RhumbWarning,
} from "./rhumb.js";

export type RhumbTool = {
  command: string;
  available: boolean;
  warning?: string;
};

/** Resolve the bundled/overridden OpenCode binary and fail early if absent. */
export async function ensureOpenCodeTool(input: {
  env: NodeJS.ProcessEnv;
  lookupBin?: (name: string) => Promise<string | null>;
}): Promise<OpenCodeBinary> {
  const found = await resolveOpenCode({
    env: input.env,
    lookupBin: input.lookupBin,
  });
  if (!found) throw new Error(openCodeMissingMessage());
  return found;
}

/**
 * Ensure Rhumb is installed and current for tool-using commands.
 *
 * Local runs provision/update the managed venv under ~/.helix/rhumb (or
 * HELIX_RHUMB_VENV) through ensureRhumb, which is bounded and remembers recent
 * failures. Test seams that inject lookupBin/spawnCommand only verify presence
 * instead of touching the network.
 */
export async function ensureRhumbTool(input: {
  env: NodeJS.ProcessEnv;
  lookupBin?: (name: string) => Promise<string | null>;
  spawnCommand?: SpawnCommand;
  provision?: boolean;
  timeouts?: RhumbTimeouts;
  onWarning?: (warning: RhumbWarning) => void;
}): Promise<RhumbTool> {
  const lookup =
    input.lookupBin ?? (async (name: string) => findBinaryOnPath(name, input.env));
  let command = "";
  let warning: string | undefined;
  const warn = (message: string, rev?: string): void => {
    warning = warning && !warning.includes(message) ? `${warning} ${message}` : message;
    input.onWarning?.({ message, ...(rev ? { rev } : {}) });
  };

  if (input.provision !== false) {
    try {
      command = await ensureRhumb({
        env: input.env,
        ...(input.spawnCommand ? { run: input.spawnCommand } : {}),
        timeouts: input.timeouts,
        onWarning: (item) => warn(item.message, item.rev),
      });
    } catch (err) {
      command = "rhumb";
      warn(err instanceof Error ? err.message : String(err));
    }
  }

  if (!command) {
    command = (await lookup("rhumb")) ?? "rhumb";
  }

  if (command === "rhumb") {
    const found = await lookup("rhumb");
    if (found) {
      command = found;
    } else {
      warn(
        "Rhumb is not installed and could not be downloaded. Planning will fall back to source scanning.",
      );
      return {
        command: "rhumb",
        available: false,
        ...(warning ? { warning } : {}),
      };
    }
  }

  return {
    command,
    available: true,
    ...(warning ? { warning } : {}),
  };
}

export async function ensureTools(input: {
  env: NodeJS.ProcessEnv;
  lookupBin?: (name: string) => Promise<string | null>;
  spawnCommand?: SpawnCommand;
  provision?: boolean;
  timeouts?: RhumbTimeouts;
  onWarning?: (warning: RhumbWarning) => void;
}): Promise<{ opencode: OpenCodeBinary; rhumb: string; rhumbAvailable: boolean; warning?: string }> {
  const opencode = await ensureOpenCodeTool({
    env: input.env,
    lookupBin: input.lookupBin,
  });
  const rhumb = await ensureRhumbTool({
    env: input.env,
    lookupBin: input.lookupBin,
    spawnCommand: input.spawnCommand,
    provision: input.provision,
    timeouts: input.timeouts,
    onWarning: input.onWarning,
  });
  return {
    opencode,
    rhumb: rhumb.command,
    rhumbAvailable: rhumb.available,
    ...(rhumb.warning ? { warning: rhumb.warning } : {}),
  };
}
