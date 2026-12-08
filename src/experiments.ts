export type ExperimentCard = {
  intId: number;
  code: string;
  title: string;
  status: string;
  bucket: string;
  catalogId: string | null;
  hypothesis: string;
  control: string;
  variant: string;
  metric: string;
  readout: string;
  hold: string | null;
};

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

export function findExperiment(cards: ExperimentCard[], code: string): ExperimentCard | null {
  const wanted = code.trim().toUpperCase();
  return cards.find((card) => card.code.toUpperCase() === wanted) ?? null;
}

export function formatExperimentList(cards: ExperimentCard[]): string {
  if (cards.length === 0) return "No experiments stored for this project.";
  return cards
    .map((card) => `${card.code.padEnd(4)} ${card.bucket.padEnd(14)} ${card.status.padEnd(8)} ${card.title}`)
    .join("\n");
}

export function formatExperiment(card: ExperimentCard): string {
  const lines = [
    `${card.code}  int ${card.intId}`,
    `${card.bucket}  ${card.status}`,
    card.title,
    card.hypothesis,
    `Control  ${card.control}`,
    `Variant  ${card.variant}`,
    `Metric   ${card.metric}`,
    `Readout  ${card.readout}`,
  ];
  if (card.hold) lines.push(`Hold     ${card.hold}`);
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
  return {
    intId,
    code: required(card.code, "code"),
    title: required(card.title, "title"),
    status: required(card.status, "status"),
    bucket: required(card.bucket, "bucket"),
    catalogId: typeof card.catalog_id === "string" ? card.catalog_id : null,
    hypothesis: text(card.hypothesis),
    control: text(card.control),
    variant: text(card.variant),
    metric: text(card.metric),
    readout: text(card.readout),
    hold: typeof card.hold === "string" && card.hold.trim() ? card.hold.trim() : null,
  };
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
