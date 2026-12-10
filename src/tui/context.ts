import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { configPath, readConfig, type GrowConfig } from "../config.js";
import { runCommand } from "./command.js";

const execFileAsync = promisify(execFile);

export type TuiUser = {
  id?: string;
  email: string;
  displayName?: string | null;
};

export type Project = {
  id: string;
  name: string;
  status?: string;
  productDnaComplete?: boolean;
};

export type Organization = {
  id: string;
  name: string;
  planTier?: string;
  projects: Project[];
};

export type ExperimentImplementation = {
  status: string;
  branch: string | null;
  commit: string | null;
  prUrl: string | null;
  updatedAt: string | null;
};

export type Experiment = {
  id: string | null;
  intId: number;
  experimentId: string;
  code: string;
  title: string;
  status: string;
  bucket: string;
  hypothesis: string;
  control: string;
  variant: string;
  metric: string;
  metricEvent: string;
  expect: string | null;
  readout: string;
  hold: string | null;
  implementation: ExperimentImplementation | null;
};

export type TuiContext = {
  user: TuiUser | null;
  orgs: Organization[];
  project: Project | null;
  config: GrowConfig;
  repo: string;
  branch: string | null;
  experiments: Experiment[];
  error?: string;
};

export async function loadContext(): Promise<TuiContext> {
  const config = readConfig(configPath());
  const repo = (await gitRoot(process.cwd())) ?? process.cwd();
  const branch = await gitBranch(repo);
  const who = await runCommand(["whoami"]);
  const user = asUser(who.data?.user);
  if (who.code !== 0 || !user) {
    return {
      user: null,
      orgs: [],
      project: null,
      config,
      repo,
      branch,
      experiments: [],
      error:
        stringValue(who.data?.error) ||
        who.stderr.trim() ||
        "Helix did not return a session.",
    };
  }

  const listed = await runCommand(["project", "list"]);
  const orgs = asOrganizations(listed.data?.organizations);
  const project = findProject(orgs, config.projectId);
  let experiments: Experiment[] = [];
  if (project) {
    const cards = await runCommand(["exp", "list"]);
    if (cards.code === 0) {
      experiments = asExperiments(cards.data?.cards);
    }
  }
  return { user, orgs, project, config, repo, branch, experiments };
}

export function findProject(
  orgs: Organization[],
  projectId: string | undefined,
): Project | null {
  if (!projectId) return null;
  for (const org of orgs) {
    const found = org.projects.find((project) => project.id === projectId);
    if (found) return found;
  }
  return null;
}

export function flattenProjects(orgs: Organization[]): {
  org: Organization;
  project: Project;
}[] {
  return orgs.flatMap((org) => org.projects.map((project) => ({ org, project })));
}

export function experimentByCode(
  experiments: Experiment[],
  code: string,
): Experiment | null {
  const wanted = code.trim().toUpperCase();
  return experiments.find((card) => card.code.toUpperCase() === wanted) ?? null;
}

async function gitBranch(repo: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repo,
    });
    const branch = stdout.trim();
    return branch.length > 0 ? branch : null;
  } catch {
    return null;
  }
}

async function gitRoot(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
    });
    const root = stdout.trim();
    return root.length > 0 ? root : null;
  } catch {
    return null;
  }
}

function asUser(value: unknown): TuiUser | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const email = stringValue(raw.email);
  if (!email) return null;
  return {
    id: stringValue(raw.id),
    email,
    displayName: stringValue(raw.displayName) || stringValue(raw.display_name) || null,
  };
}

function asOrganizations(value: unknown): Organization[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item): Organization | null => {
      if (!item || typeof item !== "object") return null;
      const raw = item as Record<string, unknown>;
      const id = stringValue(raw.id);
      const name = stringValue(raw.name);
      if (!id || !name) return null;
      const projects = Array.isArray(raw.projects)
        ? raw.projects
            .map((project): Project | null => {
              if (!project || typeof project !== "object") return null;
              const row = project as Record<string, unknown>;
              const projectId = stringValue(row.id);
              const projectName = stringValue(row.name);
              if (!projectId || !projectName) return null;
              return {
                id: projectId,
                name: projectName,
                status: stringValue(row.status),
                productDnaComplete:
                  row.product_dna_complete === true || row.productDnaComplete === true,
              };
            })
            .filter((project): project is Project => project !== null)
        : [];
      return {
        id,
        name,
        planTier: stringValue(raw.plan_tier) || stringValue(raw.planTier),
        projects,
      };
    })
    .filter((org): org is Organization => org !== null);
}

function asExperiments(value: unknown): Experiment[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item): Experiment | null => {
      if (!item || typeof item !== "object") return null;
      const raw = item as Record<string, unknown>;
      const intId = numberValue(raw.int_id ?? raw.intId);
      const code = stringValue(raw.code);
      const title = stringValue(raw.title);
      if (intId === null || !code || !title) return null;
      return {
        id: stringValue(raw.id) || null,
        intId,
        experimentId: stringValue(raw.experiment_id ?? raw.experimentId) || String(intId),
        code,
        title,
        status: stringValue(raw.status) || "unknown",
        bucket: stringValue(raw.bucket) || "—",
        hypothesis: stringValue(raw.hypothesis),
        control: stringValue(raw.control),
        variant: stringValue(raw.variant),
        metric: stringValue(raw.metric),
        metricEvent: stringValue(raw.metric_event ?? raw.metricEvent),
        expect: stringValue(raw.expect) || null,
        readout: stringValue(raw.readout),
        hold: stringValue(raw.hold) || null,
        implementation: asImplementation(raw.implementation),
      };
    })
    .filter((card): card is Experiment => card !== null);
}

function asImplementation(value: unknown): ExperimentImplementation | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const status = stringValue(raw.status);
  if (!status) return null;
  return {
    status,
    branch: stringValue(raw.branch) || null,
    commit: stringValue(raw.commit ?? raw.commit_sha) || null,
    prUrl: stringValue(raw.pr_url ?? raw.prUrl) || null,
    updatedAt: stringValue(raw.updated_at ?? raw.updatedAt) || null,
  };
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}
