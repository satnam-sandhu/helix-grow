import fs from "node:fs";
import path from "node:path";

export const PLAN_FILE = ".helix/grow-plan.json";

export type PlanEvent = {
  name: string;
  route: string;
  journey: string;
  why: string;
};

export type PlanFunnelStep = {
  event: string;
  label: string;
  role: "entry" | "connecting" | "aha";
};

export type PlanFunnel = {
  bucket: "activation" | "acquisition" | "monetization" | "retention";
  label: string;
  note?: string;
  steps: PlanFunnelStep[];
};

export type InstrumentationPlan = {
  scope: "core" | "full";
  scopeLabel: string;
  planTier: string;
  projectId: string;
  projectName: string;
  summary: string;
  answers: Record<string, string>;
  events: PlanEvent[];
  funnels: PlanFunnel[];
};

export type ModelPlan = {
  summary?: string;
  ahaEnds?: string[];
  events?: { name?: string; route?: string; why?: string }[];
  funnels?: {
    bucket?: string;
    label?: string;
    note?: string;
    steps?: { event?: string; label?: string; role?: string }[];
  }[];
};

const FUNNEL_BUCKETS = ["activation", "acquisition", "monetization", "retention"] as const;

type JourneyPath = { end: string; steps: string[] };

export function planScope(_planTier: string | undefined): "core" | "full" {
  return "full";
}

export function planBrief(input: {
  scope: "core" | "full";
  answers: Record<string, string>;
  journey: string;
  planFile: string;
}): string {
  const dna = Object.entries(input.answers)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
  const scope = [
    "Scope is full instrumentation.",
    "Decide which journey ends are the aha moment from the Product DNA. The aha moment will not match a route letter for letter.",
    "A journey is one inbound path to an end.",
    "Name every journey in the map, and every journey in the source that the map missed. Cover every step on those paths.",
    "Include journeys after the aha moment, such as monitoring and configuration.",
  ];
  return [
    "Write an instrumentation plan for this repository.",
    "Do not edit application source, package.json, lockfiles, or env files.",
    `Write only ${input.planFile}.`,
    'The file is one JSON object: {"summary":"...","ahaEnds":["/end"],"events":[{"name":"snake_name","route":"/route","why":"..."}],"funnels":[{"bucket":"activation","label":"...","steps":[{"event":"snake_name","label":"...","role":"entry"},{"event":"snake_name","label":"...","role":"connecting"},{"event":"snake_name","label":"...","role":"aha"}]}]}',
    "ahaEnds are the routes that are the aha moment. Use a map route when it is the aha moment. Otherwise use the route you found in the source.",
    "events name the track call for a route and why a user reaches it.",
    "The Rhumb map is a head start. Cover every route it lists so you do not re-read those files.",
    "Also read the source for journeys the map does not contain, including journeys after the aha moment.",
    "When the map is empty or Rhumb failed, read the source and name the real user actions.",
    ...scope,
    "Classify every journey as one funnel. The first match wins.",
    "activation: the core journey that ends at the aha moment. Example: install the SDK, connect a repo, deploy a server. Deploy is the aha. Steps on the way to that first success stay in this funnel.",
    "acquisition: how someone arrives before they are using the product (visit, invite, signup).",
    "monetization: paying (pricing, checkout, subscribe).",
    "retention: every other journey after the aha. That includes coming back to repeat the core action, and additional features that give someone a reason to return. The first deploy is activation. Checking server health or updating configuration afterward is retention. A later deploy is retention too.",
    "A bucket may be empty. Name at least one funnel.",
    "Each funnel step event is one of the event names in this plan. The first step role is entry, the last is aha, and every step between them is connecting. Use two to twelve steps.",
    "",
    "Product DNA",
    dna.length > 0 ? dna : "(no answers)",
    "",
    input.journey,
  ].join("\n");
}

export function readModelPlan(text: string): ModelPlan {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const raw = (fenced ? fenced[1] : trimmed).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("OpenCode wrote a plan that is not JSON.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("OpenCode wrote a plan that is not JSON.");
  }
  return parsed as ModelPlan;
}

export function completePlan(input: {
  planTier: string | undefined;
  projectId: string;
  projectName: string;
  answers: Record<string, string>;
  journey: unknown;
  model: ModelPlan;
}): InstrumentationPlan {
  const scope = planScope(input.planTier);
  const paths = journeyPaths(input.journey);
  const summary = typeof input.model.summary === "string" ? input.model.summary.trim() : "";
  const events = mergeEvents(scope, paths, input.model);
  if (events.length === 0) {
    throw new Error("OpenCode did not name any events.");
  }
  const funnels = funnelsFromModel(input.model, new Set(events.map((event) => event.name)));
  return {
    scope,
    scopeLabel: scope === "core" ? "Core instrumentation" : "Full instrumentation",
    planTier: input.planTier && input.planTier.length > 0 ? input.planTier : "free",
    projectId: input.projectId,
    projectName: input.projectName,
    summary,
    answers: input.answers,
    events,
    funnels,
  };
}

export function renderPlan(plan: InstrumentationPlan): string {
  const lines = [
    "Instrumentation plan",
    `Scope    ${plan.scopeLabel}`,
    `Plan     ${plan.planTier}`,
    `Project  ${plan.projectName}`,
    `Summary  ${plan.summary.length > 0 ? plan.summary : "OpenCode did not summarize the plan."}`,
    "",
    "Product DNA",
  ];
  const answers = Object.entries(plan.answers).slice(0, 8);
  if (answers.length === 0) lines.push("  No answers were returned.");
  for (const [key, value] of answers) lines.push(`  ${key}  ${value}`);
  lines.push("", "Events");
  plan.events.forEach((event, index) => {
    lines.push(`  ${index + 1}  ${event.name}  ${event.route}`);
    lines.push(`     ${event.journey}`);
    lines.push(`     ${event.why}`);
  });
  lines.push("", "Funnels");
  for (const bucket of FUNNEL_BUCKETS) {
    const group = plan.funnels.filter((funnel) => funnel.bucket === bucket);
    lines.push(`  ${bucket}  ${group.length === 1 ? "1 funnel" : `${group.length} funnels`}`);
    for (const funnel of group) {
      const steps = funnel.steps.map((step) => step.event).join(" -> ");
      lines.push(`    ${funnel.label}`);
      lines.push(`      ${steps}`);
    }
  }
  return lines.join("\n");
}

export function writePlan(dir: string, plan: InstrumentationPlan): string {
  const file = path.join(dir, PLAN_FILE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = {
    approved: true,
    scope: plan.scope,
    planTier: plan.planTier,
    projectId: plan.projectId,
    projectName: plan.projectName,
    summary: plan.summary,
    events: plan.events,
    funnels: plan.funnels,
  };
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  return file;
}

export function readApprovedPlan(dir: string): InstrumentationPlan | null {
  const file = path.join(dir, PLAN_FILE);
  if (!fs.existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const body = parsed as Record<string, unknown>;
  if (body.approved !== true) return null;
  if (body.scope !== "core" && body.scope !== "full") return null;
  if (typeof body.projectId !== "string" || body.projectId.length === 0) return null;
  if (typeof body.projectName !== "string" || body.projectName.length === 0) return null;
  const events = approvedEvents(body.events);
  if (events.length === 0) return null;
  const funnels = approvedFunnels(body.funnels, new Set(events.map((event) => event.name)));
  if (funnels.length === 0) return null;
  const planTier = typeof body.planTier === "string" && body.planTier.length > 0 ? body.planTier : "free";
  const summary = typeof body.summary === "string" ? body.summary : "";
  return {
    scope: body.scope,
    scopeLabel: body.scope === "core" ? "Core instrumentation" : "Full instrumentation",
    planTier,
    projectId: body.projectId,
    projectName: body.projectName,
    summary,
    answers: {},
    events,
    funnels,
  };
}

function funnelsFromModel(model: ModelPlan, eventNames: Set<string>): PlanFunnel[] {
  const raw = Array.isArray(model.funnels) ? model.funnels : [];
  if (raw.length === 0) {
    throw new Error("OpenCode did not name any funnels.");
  }
  return raw.map((funnel) => parseFunnel(funnel, eventNames));
}

function approvedFunnels(value: unknown, eventNames: Set<string>): PlanFunnel[] {
  if (!Array.isArray(value) || value.length === 0) return [];
  const funnels: PlanFunnel[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return [];
    try {
      funnels.push(parseFunnel(item as NonNullable<ModelPlan["funnels"]>[number], eventNames));
    } catch {
      return [];
    }
  }
  return funnels;
}

function parseFunnel(
  funnel: NonNullable<ModelPlan["funnels"]>[number],
  eventNames: Set<string>,
): PlanFunnel {
  const bucket = typeof funnel.bucket === "string" ? funnel.bucket.trim() : "";
  if (!FUNNEL_BUCKETS.includes(bucket as PlanFunnel["bucket"])) {
    throw new Error(`OpenCode used an unknown funnel bucket${bucket ? `: ${bucket}` : ""}.`);
  }
  const label = typeof funnel.label === "string" ? funnel.label.trim() : "";
  if (!label) throw new Error("OpenCode named a funnel without a label.");
  const steps = Array.isArray(funnel.steps) ? funnel.steps : [];
  if (steps.length < 2 || steps.length > 12) {
    throw new Error(`OpenCode named a funnel with ${steps.length} steps.`);
  }
  const seen = new Set<string>();
  const parsed: PlanFunnelStep[] = steps.map((step) => {
    const event = typeof step.event === "string" ? step.event.trim() : "";
    if (!event || !eventNames.has(event)) {
      throw new Error("OpenCode named a funnel event that is not in the plan.");
    }
    if (seen.has(event)) throw new Error(`OpenCode repeated ${event} in one funnel.`);
    seen.add(event);
    let role: PlanFunnelStep["role"];
    if (step.role === "entry" || step.role === "connecting" || step.role === "aha") role = step.role;
    else if (step.role === undefined || step.role === "") role = "connecting";
    else throw new Error(`OpenCode used an unknown step role: ${step.role}.`);
    const stepLabel = typeof step.label === "string" && step.label.trim().length > 0 ? step.label.trim() : event;
    return { event, label: stepLabel, role };
  });
  if (parsed[0].role !== "entry") throw new Error("OpenCode did not start a funnel with an entry step.");
  if (parsed[parsed.length - 1].role !== "aha") throw new Error("OpenCode did not end a funnel with an aha step.");
  if (parsed.filter((step) => step.role === "entry").length !== 1) {
    throw new Error("OpenCode named more than one entry step.");
  }
  if (parsed.filter((step) => step.role === "aha").length !== 1) {
    throw new Error("OpenCode named more than one aha step.");
  }
  const note = typeof funnel.note === "string" && funnel.note.trim().length > 0 ? funnel.note.trim() : undefined;
  return { bucket: bucket as PlanFunnel["bucket"], label, note, steps: parsed };
}

function approvedEvents(value: unknown): PlanEvent[] {
  if (!Array.isArray(value)) return [];
  const events: PlanEvent[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const event = item as Record<string, unknown>;
    if (typeof event.name !== "string" || event.name.length === 0) continue;
    if (typeof event.route !== "string" || event.route.length === 0) continue;
    if (typeof event.journey !== "string" || event.journey.length === 0) continue;
    if (typeof event.why !== "string" || event.why.length === 0) continue;
    events.push({ name: event.name, route: event.route, journey: event.journey, why: event.why });
  }
  return events;
}

function mergeEvents(scope: "core" | "full", paths: JourneyPath[], model: ModelPlan): PlanEvent[] {
  const fromModel = eventsFromModel(model);
  const inScope = inScopePaths(scope, paths, model.ahaEnds ?? []);
  const onMap = new Set(paths.flatMap((item) => item.steps));
  const onScope = new Set(inScope.flatMap((item) => item.steps));
  const fromMap = inScope.length === 0 ? [] : eventsForPaths(inScope, model, scope);
  const journeyByRoute = new Map(fromMap.map((event) => [event.route, event.journey]));
  const used = new Set<string>();
  const covered = new Set<string>();
  const out: PlanEvent[] = [];
  for (const event of fromModel) {
    if (!keepModelEvent(scope, event.route, onMap, onScope, inScope.length > 0)) continue;
    covered.add(event.route);
    out.push({
      ...event,
      name: uniqueName(event.name, used),
      journey: journeyByRoute.get(event.route) ?? event.journey,
    });
  }
  for (const event of fromMap) {
    if (covered.has(event.route)) continue;
    covered.add(event.route);
    out.push({ ...event, name: uniqueName(event.name, used) });
  }
  return out;
}

function keepModelEvent(
  scope: "core" | "full",
  route: string,
  onMap: Set<string>,
  onScope: Set<string>,
  scopeKnown: boolean,
): boolean {
  if (scope === "full" || !scopeKnown || !onMap.has(route)) return true;
  return onScope.has(route);
}

function inScopePaths(scope: "core" | "full", paths: JourneyPath[], declared: string[]): JourneyPath[] {
  if (scope === "full") return paths;
  return pathsToAha(paths, declared);
}

function pathsToAha(paths: JourneyPath[], declared: string[]): JourneyPath[] {
  const ends = new Set(paths.map((item) => item.end));
  const matched = declared.map((end) => end.trim()).filter((end) => ends.has(end));
  if (matched.length === 0) return [];
  const wanted = new Set(matched);
  return paths.filter((item) => wanted.has(item.end));
}

function eventsForPaths(paths: JourneyPath[], model: ModelPlan, scope: "core" | "full"): PlanEvent[] {
  const rows: { route: string; journeys: string[] }[] = [];
  for (const item of paths) {
    const label = item.steps.join(" -> ");
    for (const route of item.steps) {
      let row = rows.find((candidate) => candidate.route === route);
      if (!row) {
        row = { route, journeys: [] };
        rows.push(row);
      }
      if (!row.journeys.includes(label)) row.journeys.push(label);
    }
  }
  const used = new Set<string>();
  return rows.map((row) => {
    const fromModel = modelEvent(model, row.route);
    const journey = row.journeys.join("; ");
    const base = cleanName(fromModel?.name) || eventName(row.route);
    const name = uniqueName(base, used);
    const why =
      fromModel?.why && fromModel.why.trim().length > 0
        ? fromModel.why.trim()
        : scope === "core"
          ? `A step on a journey to the aha moment (${journey}).`
          : `A step on a journey in this repo (${journey}).`;
    return { name, route: row.route, journey, why };
  });
}

function eventsFromModel(model: ModelPlan): PlanEvent[] {
  const events = Array.isArray(model.events) ? model.events : [];
  const used = new Set<string>();
  const out: PlanEvent[] = [];
  for (const event of events) {
    const route = typeof event.route === "string" ? event.route.trim() : "";
    const why = typeof event.why === "string" ? event.why.trim() : "";
    const name = uniqueName(cleanName(event.name) || eventName(route), used);
    if (!route || !why || !name) continue;
    out.push({ name, route, journey: route, why });
  }
  return out;
}

function modelEvent(model: ModelPlan, route: string): { name?: string; why?: string } | undefined {
  const events = Array.isArray(model.events) ? model.events : [];
  return events.find((event) => typeof event.route === "string" && event.route.trim() === route);
}

function journeyPaths(document: unknown): JourneyPath[] {
  if (!document || typeof document !== "object") return [];
  const projects = (document as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return [];
  const paths: JourneyPath[] = [];
  for (const project of projects) {
    if (!project || typeof project !== "object") continue;
    const ends = (project as { ends?: unknown }).ends;
    if (!ends || typeof ends !== "object") continue;
    for (const [end, raw] of Object.entries(ends as Record<string, unknown>)) {
      if (end.trim().length === 0) continue;
      const listed = pathLists(raw);
      const usable = listed.length > 0 ? listed : [[end]];
      for (const steps of usable) {
        const cleaned = steps.map((step) => step.trim()).filter((step) => step.length > 0);
        paths.push({ end, steps: cleaned.length > 0 ? cleaned : [end] });
      }
    }
  }
  return paths;
}

function pathLists(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (steps): steps is string[] => Array.isArray(steps) && steps.every((step) => typeof step === "string"),
  );
}

function uniqueName(name: string, used: Set<string>): string {
  const base = name.length > 0 ? name : "event";
  let next = base;
  let count = 2;
  while (used.has(next)) {
    next = `${base}_${count}`;
    count += 1;
  }
  used.add(next);
  return next;
}

function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function eventName(route: string): string {
  const parts = route.split("/").filter((part) => part.length > 0);
  const token = (parts[parts.length - 1] ?? "home").toLowerCase();
  const cleaned = token.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : "home";
}
