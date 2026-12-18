import { ApiError, type HelixClient } from "./client.js";
import type { PlanRequirement } from "./plan.js";

export type PlanRequirementsPayload = {
  schema_version?: number;
  project_id: string;
  catalog_id: string | null;
  requirements: PlanRequirement[];
  unresolved_kpis: Array<{ kpi_id?: string; reason?: string }>;
  requirements_hash: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export function parsePlanRequirements(value: unknown): PlanRequirementsPayload {
  const body = asRecord(value);
  const hash =
    typeof body.requirements_hash === "string" ? body.requirements_hash.trim() : "";
  if (!hash) {
    throw new Error("KPI requirements response is missing requirements_hash.");
  }
  const requirements = Array.isArray(body.requirements)
    ? body.requirements
        .map((raw) => {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
          const row = raw as Record<string, unknown>;
          const concept = typeof row.concept === "string" ? row.concept.trim() : "";
          if (!concept) return null;
          const synonyms = Array.isArray(row.synonyms)
            ? row.synonyms.filter((item): item is string => typeof item === "string")
            : [];
          const neededBy = Array.isArray(row.needed_by)
            ? row.needed_by.filter((item): item is string => typeof item === "string")
            : [];
          return {
            concept,
            ...(typeof row.name === "string" ? { name: row.name } : {}),
            ...(typeof row.description === "string"
              ? { description: row.description }
              : {}),
            ...(synonyms.length > 0 ? { synonyms } : {}),
            ...(typeof row.kind === "string" ? { kind: row.kind } : {}),
            ...(typeof row.source === "string" || row.source === null
              ? { source: row.source as string | null }
              : {}),
            ...(typeof row.entity_type === "string" || row.entity_type === null
              ? { entity_type: row.entity_type as string | null }
              : {}),
            ...(neededBy.length > 0 ? { needed_by: neededBy } : {}),
            ...(typeof row.mapping_kind === "string"
              ? { mapping_kind: row.mapping_kind }
              : {}),
          } satisfies PlanRequirement;
        })
        .filter((row): row is PlanRequirement => row !== null)
    : [];
  return {
    schema_version:
      typeof body.schema_version === "number" ? body.schema_version : undefined,
    project_id: typeof body.project_id === "string" ? body.project_id : "",
    catalog_id: typeof body.catalog_id === "string" ? body.catalog_id : null,
    requirements,
    unresolved_kpis: Array.isArray(body.unresolved_kpis)
      ? (body.unresolved_kpis as Array<{ kpi_id?: string; reason?: string }>)
      : [],
    requirements_hash: hash,
  };
}

export async function fetchPlanRequirements(
  client: HelixClient,
  projectId: string,
): Promise<PlanRequirementsPayload> {
  const body = await client.get(
    `/projects/${projectId}/grow/plan-requirements`,
  );
  return parsePlanRequirements(body);
}

export async function fetchPlanRequirementsOptional(
  client: HelixClient,
  projectId: string,
): Promise<PlanRequirementsPayload | null> {
  try {
    return await fetchPlanRequirements(client, projectId);
  } catch (err) {
    // Older engines do not expose the requirements endpoint; keep legacy
    // planning without a requirements gate. Real endpoint failures still fail.
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

export function eventMappableRequirements(
  payload: PlanRequirementsPayload,
): PlanRequirement[] {
  return payload.requirements.filter(
    (row) => !row.mapping_kind || row.mapping_kind === "event",
  );
}

export function requiredEventConcepts(payload: PlanRequirementsPayload): string[] {
  return [
    ...new Set(
      eventMappableRequirements(payload)
        .map((row) => row.concept.trim())
        .filter(Boolean),
    ),
  ];
}

export function readEnvPlanRequirements(
  env: NodeJS.ProcessEnv,
): PlanRequirementsPayload | null {
  const raw = env.HELIX_PLAN_REQUIREMENTS?.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("HELIX_PLAN_REQUIREMENTS is not valid JSON.");
  }
  return parsePlanRequirements(parsed);
}
