import { spawn } from "node:child_process";

import type { SpawnCommand, SpawnResult } from "./init.js";

const MAX_PROJECTS = 3;
const MAX_ENDS = 12;
const MAX_PATHS = 2;
const MAX_GAPS = 8;

type JourneyGap = {
  message?: string;
  source_file?: string;
  source_line?: number;
};

type JourneyProject = {
  framework?: string;
  root?: string;
  ends?: Record<string, unknown>;
  gaps?: JourneyGap[];
};

export type JourneyRead = {
  document: unknown;
  brief: string;
};

export async function readJourney(input: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  spawnCommand?: SpawnCommand;
}): Promise<JourneyRead> {
  const run = input.spawnCommand ?? captureSpawn;
  const result = await run("rhumb", [input.cwd, "--journey"], {
    cwd: input.cwd,
    env: input.env,
  });
  if (result.code !== 0) {
    throw new Error("rhumb failed before OpenCode could add the SDK.");
  }
  const stdout = result.stdout ?? "";
  const brief = summarizeJourney(stdout);
  return { document: JSON.parse(stdout), brief };
}

export function summarizeJourney(stdout: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new Error("rhumb did not return a journey map.");
  }
  const projects = projectsFrom(payload);
  if (projects.length === 0) {
    return [
      "Rhumb journey map: no extracted routes.",
      "React Router, TanStack Router, and Expo Router are the frameworks Rhumb extracts.",
      "An empty map is not proof this app has no routes. Read the source and place the one track call on a real user action.",
    ].join("\n");
  }
  const lines = [
    "Rhumb journey map. Place the one track call on a user action that reaches one of these ends.",
    "Do not invent a route that is absent from this map. A gap is unresolved, so do not treat it as a path.",
    "The same map is the input for experiment placement later. Do not add a second track call.",
  ];
  const shown = projects.slice(0, MAX_PROJECTS);
  for (const project of shown) {
    const root = project.root && project.root.length > 0 ? project.root : ".";
    const framework = project.framework && project.framework.length > 0 ? project.framework : "unknown";
    lines.push(`Project ${root} (${framework}).`);
    const ends = Object.entries(project.ends ?? {});
    for (const [end, paths] of ends.slice(0, MAX_ENDS)) {
      const rendered = pathLists(paths)
        .slice(0, MAX_PATHS)
        .map((steps) => steps.join(" -> "))
        .join(" | ");
      lines.push(`- ${end}: ${rendered.length > 0 ? rendered : "no inbound path"}`);
    }
    if (ends.length > MAX_ENDS) lines.push("Further ends were omitted.");
    const gaps = Array.isArray(project.gaps) ? project.gaps.slice(0, MAX_GAPS) : [];
    for (const gap of gaps) {
      const where =
        gap.source_file && typeof gap.source_line === "number"
          ? `${gap.source_file}:${gap.source_line} `
          : "";
      if (gap.message) lines.push(`Gap: ${where}${gap.message}`);
    }
  }
  if (projects.length > MAX_PROJECTS) lines.push("Further projects were omitted.");
  return lines.join("\n");
}

function projectsFrom(payload: unknown): JourneyProject[] {
  if (!payload || typeof payload !== "object") return [];
  const projects = (payload as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return [];
  return projects.filter((project): project is JourneyProject => !!project && typeof project === "object");
}

function pathLists(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (steps): steps is string[] => Array.isArray(steps) && steps.every((step) => typeof step === "string"),
  );
}

async function captureSpawn(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      stdout += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout }));
  });
}
