export type HelixProject = {
  id: string;
  name: string;
  status?: string;
  productDnaComplete: boolean;
};

export type HelixOrg = {
  id: string;
  name: string;
  planTier?: string;
  projects: HelixProject[];
};

export type HelixUser = {
  id: string;
  email: string;
  displayName: string | null;
};

export type WhoAmI = {
  user: HelixUser;
  organizations: HelixOrg[];
};

export type ProjectMatch = {
  org: HelixOrg;
  project: HelixProject;
};

export function parseWhoAmI(payload: unknown): WhoAmI {
  if (!payload || typeof payload !== "object") {
    throw new Error("Helix /auth/me returned an unexpected body");
  }
  const body = payload as Record<string, unknown>;
  const userRaw = body.user;
  if (!userRaw || typeof userRaw !== "object") {
    throw new Error("Helix /auth/me did not include a user");
  }
  const user = userRaw as Record<string, unknown>;
  const id = requiredString(user.id, "user.id");
  const email = requiredString(user.email, "user.email");
  const displayName = typeof user.display_name === "string" ? user.display_name : null;
  const organizations = Array.isArray(body.organizations)
    ? body.organizations.map(parseOrg)
    : [];
  return { user: { id, email, displayName }, organizations };
}

export function findProject(me: WhoAmI, projectId: string): ProjectMatch | null {
  for (const org of me.organizations) {
    const project = org.projects.find((item) => item.id === projectId);
    if (project) return { org, project };
  }
  return null;
}

function parseOrg(value: unknown): HelixOrg {
  if (!value || typeof value !== "object") {
    throw new Error("Helix /auth/me included a malformed organization");
  }
  const org = value as Record<string, unknown>;
  const projects = Array.isArray(org.projects) ? org.projects.map(parseProject) : [];
  return {
    id: requiredString(org.id, "organization.id"),
    name: requiredString(org.name, "organization.name"),
    planTier: typeof org.plan_tier === "string" ? org.plan_tier : undefined,
    projects,
  };
}

function parseProject(value: unknown): HelixProject {
  if (!value || typeof value !== "object") {
    throw new Error("Helix /auth/me included a malformed project");
  }
  const project = value as Record<string, unknown>;
  return {
    id: requiredString(project.id, "project.id"),
    name: requiredString(project.name, "project.name"),
    status: typeof project.status === "string" ? project.status : undefined,
    productDnaComplete: project.product_dna_complete === true,
  };
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Helix /auth/me is missing ${label}`);
  }
  return value;
}
