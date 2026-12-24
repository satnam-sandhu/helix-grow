export type ExperimentImplementation = {
  status: string;
  branch: string | null;
  commit: string | null;
  prUrl: string | null;
  updatedAt: string | null;
};

export type StoredExperimentPlan = {
  summary: string;
  venue: string;
  exposure: string;
  metric: string;
  change: string;
  files: string[];
};

export type ExperimentCard = {
  id: string | null;
  intId: number;
  /** The id the app puts on an exposure. The engine stores the card int as a string. */
  experimentId: string;
  code: string;
  title: string;
  status: string;
  bucket: string;
  catalogId: string | null;
  hypothesis: string;
  control: string;
  variant: string;
  metric: string;
  /** The event the engine counts a conversion on. */
  metricEvent: string;
  expect: "up" | "down" | null;
  readout: string;
  hold: string | null;
  plan: StoredExperimentPlan | null;
  implementation: ExperimentImplementation | null;
};

export function parseExperimentCard(payload: unknown): ExperimentCard {
  return parseCard(payload);
}

export function parseExperimentList(payload: unknown): ExperimentCard[] {
  if (!payload || typeof payload !== "object") {
    throw new Error("Helix returned an empty experiment list.");
  }
  const cards = (payload as { cards?: unknown }).cards;
  if (!Array.isArray(cards)) {
    throw new Error("Helix returned an empty experiment list.");
  }
  return cards.map(parseCard);
}

/**
 * A card by letter code (A1), int id (4), or stored card UUID. Code matching
 * ignores case, so ``a1`` opens ``A1``.
 */
export function findExperiment(cards: ExperimentCard[], reference: string): ExperimentCard | null {
  const wanted = reference.trim();
  if (wanted.length === 0) return null;
  const upper = wanted.toUpperCase();
  return (
    cards.find(
      (card) =>
        card.code.toUpperCase() === upper ||
        String(card.intId) === wanted ||
        (card.id !== null && card.id === wanted),
    ) ?? null
  );
}

export function formatExperimentList(cards: ExperimentCard[]): string {
  if (cards.length === 0) return "No experiments stored for this project.";
  return cards
    .map((card) => `${card.code.padEnd(4)} ${card.bucket.padEnd(14)} ${card.status.padEnd(8)} ${card.title}`)
    .join("\n");
}

export function formatExperiment(card: ExperimentCard): string {
  const lines = [
    `${card.code}  int ${card.intId}  exposure ${card.experimentId}`,
    `${card.bucket}  ${card.status}`,
    card.title,
    card.hypothesis,
    `Control  ${card.control}`,
    `Variant  ${card.variant}`,
    `Metric   ${card.metric}`,
    card.metricEvent ? `Event    ${card.metricEvent}` : null,
    `Readout  ${card.readout}`,
  ].filter((line): line is string => line !== null);
  if (card.hold) lines.push(`Hold     ${card.hold}`);
  if (card.implementation) {
    const impl = card.implementation;
    const where = [impl.branch, impl.commit ? impl.commit.slice(0, 7) : null]
      .filter((part): part is string => Boolean(part))
      .join(" @ ");
    lines.push(`Impl     ${impl.status}${where ? `  ${where}` : ""}`);
    if (impl.prUrl) lines.push(`PR       ${impl.prUrl}`);
  }
  return lines.join("\n");
}

function parseCard(value: unknown): ExperimentCard {
  if (!value || typeof value !== "object") {
    throw new Error("Helix returned an experiment card that is not an object.");
  }
  const card = value as Record<string, unknown>;
  const intId = card.int_id;
  if (typeof intId !== "number" || !Number.isInteger(intId) || intId < 1) {
    throw new Error("Helix returned an experiment card without int_id.");
  }
  const expect = text(card.expect).toLowerCase();
  return {
    id: typeof card.id === "string" && card.id.trim() ? card.id.trim() : null,
    intId,
    experimentId: experimentId(card.experiment_id, intId),
    code: required(card.code, "code"),
    title: required(card.title, "title"),
    status: required(card.status, "status"),
    bucket: required(card.bucket, "bucket"),
    catalogId: typeof card.catalog_id === "string" ? card.catalog_id : null,
    hypothesis: text(card.hypothesis),
    control: text(card.control),
    variant: text(card.variant),
    metric: text(card.metric),
    metricEvent: text(card.metric_event),
    expect: expect === "up" || expect === "down" ? expect : null,
    readout: text(card.readout),
    hold: typeof card.hold === "string" && card.hold.trim() ? card.hold.trim() : null,
    plan: parseStoredPlan(card.plan),
    implementation: parseImplementation(card.implementation),
  };
}

function parseStoredPlan(value: unknown): StoredExperimentPlan | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const summary = text(raw.summary);
  const venue = text(raw.venue);
  const exposure = text(raw.exposure);
  const metric = text(raw.metric);
  const change = text(raw.change);
  if (!summary || !venue || !exposure || !metric || !change) return null;
  const files = Array.isArray(raw.files)
    ? raw.files
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
  return { summary, venue, exposure, metric, change, files };
}

function parseImplementation(value: unknown): ExperimentImplementation | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const status = text(raw.status);
  if (!status) return null;
  return {
    status,
    branch: text(raw.branch) || null,
    commit: text(raw.commit) || null,
    prUrl: text(raw.pr_url) || null,
    updatedAt: text(raw.updated_at) || null,
  };
}

function experimentId(value: unknown, intId: number): string {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return String(intId);
}

function required(value: unknown, name: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Helix returned an experiment card without ${name}.`);
  }
  return value.trim();
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
