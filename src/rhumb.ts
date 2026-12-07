import { captureSpawn, type SpawnCommand } from "./init.js";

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
  let result;
  try {
    result = await run("rhumb", [input.cwd, "--journey"], {
      cwd: input.cwd,
      env: input.env,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return missed(message, "");
  }
  const stdout = result.stdout ?? "";
  if (result.code !== 0) {
    return missed(result.stderr, result.stdout);
  }
  try {
    return { document: JSON.parse(stdout), brief: summarizeJourney(stdout) };
  } catch {
    return missed(result.stderr, stdout);
  }
}

function missed(stderr: string | undefined, stdout: string | undefined): JourneyRead {
  const detail = lastLine(stderr) || lastLine(stdout);
  return {
    document: { projects: [] },
    brief: [
      "Rhumb did not return a journey map.",
      detail ? `Rhumb said: ${detail}` : "",
      "Read the source and name the user actions that reach the aha moment.",
    ]
      .filter((line) => line.length > 0)
      .join("\n"),
  };
}

function lastLine(text: string | undefined): string {
  const line = (text ?? "")
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
    .at(-1);
  if (!line) return "";
  return line.length > 240 ? `${line.slice(0, 240)}…` : line;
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
      "An empty map is not proof this app has no routes. Read the source and name the user actions that reach the aha moment.",
    ].join("\n");
  }
  const lines = [
    "Rhumb journey map. Each bullet is one end and the journeys that reach it.",
    "Use these routes. They are already known, so do not re-read those files just to rediscover the path.",
    "The map can be incomplete. Read the source for journeys it does not contain, especially the aha moment.",
    "A gap is unresolved, so do not treat it as a path. Read the file it names.",
    "The same map is the input for experiment placement later.",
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
