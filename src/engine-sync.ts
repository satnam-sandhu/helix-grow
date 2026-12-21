import type { HelixClient } from "./client.js";
import type { InstrumentationPlan } from "./plan.js";
import { funnelUpload } from "./plan.js";
import type { JourneyRead } from "./rhumb.js";

/** Deterministic engine-sync helpers shared by init and sync commands. */
export async function uploadJourney(
  client: Pick<HelixClient, "post">,
  projectId: string,
  journey: Pick<JourneyRead, "document">,
): Promise<void> {
  await client.post(`/projects/${projectId}/journeys`, {
    source: "init",
    document: journey.document,
  });
}

export async function uploadFunnelsPlan(
  client: Pick<HelixClient, "post">,
  projectId: string,
  plan: InstrumentationPlan,
): Promise<void> {
  await client.post(`/projects/${projectId}/grow/funnels`, funnelUpload(plan));
}

export async function provisionCauldron(
  client: Pick<HelixClient, "post">,
  projectId: string,
): Promise<{ secret: string; ingestUrl: string }> {
  await client.post(`/projects/${projectId}/cauldron/stream`, {});
  const key = await client.post(`/projects/${projectId}/cauldron/keys`, {});
  const record =
    key && typeof key === "object" && !Array.isArray(key)
      ? (key as Record<string, unknown>)
      : {};
  const secret = typeof record.secret === "string" ? record.secret.trim() : "";
  const ingestUrl = typeof record.ingest_url === "string" ? record.ingest_url.trim() : "";
  if (!secret) throw new Error("Helix response is missing secret.");
  if (!ingestUrl) throw new Error("Helix response is missing ingest_url.");
  return { secret, ingestUrl };
}
