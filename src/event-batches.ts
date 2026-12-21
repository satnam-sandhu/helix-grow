import type { PlanEvent } from "./plan.js";

export type PlanEventBatch = {
  label: string;
  events: PlanEvent[];
};

/** Default events per OpenCode implementation batch. */
export const DEFAULT_TRACK_BATCH_SIZE = 25;

const OUTCOME_SUFFIX =
  /_(started|attempted|attempt|failed|failure|succeeded|success|completed|complete|finished|abandoned|cancelled|canceled|exceeded|timeout|errored|error|rejected|denied|stopped)$/i;

/** Event action base: strips a terminal outcome suffix so triplets stay together. */
export function eventActionBase(name: string): string {
  let text = String(name || "").trim().toLowerCase();
  let previous = "";
  while (text !== previous) {
    previous = text;
    text = text.replace(OUTCOME_SUFFIX, "");
  }
  return text || String(name || "").trim().toLowerCase();
}

function familyOf(base: string): string {
  const first = base.split("_").filter(Boolean)[0];
  return first || base || "events";
}

/**
 * Partition approved plan events by surface/action family into batches.
 * - Events sharing an action base (attempt/success/failure triplets) are one
 *   indivisible unit.
 * - Units keep their family together and are greedily packed up to
 *   `maxBatchSize`, without splitting a unit (even when a unit itself is bigger).
 * - Input order is preserved within each family; families keep first-appearance order.
 */
export function partitionPlanEvents(
  events: readonly PlanEvent[],
  options: { maxBatchSize?: number } = {},
): PlanEventBatch[] {
  const max = Math.max(1, Math.floor(options.maxBatchSize ?? DEFAULT_TRACK_BATCH_SIZE));
  const units: { base: string; family: string; order: number; events: PlanEvent[] }[] = [];
  const byBase = new Map<string, (typeof units)[number]>();
  events.forEach((event, index) => {
    const base = eventActionBase(event.name);
    let unit = byBase.get(base);
    if (!unit) {
      const family = familyOf(base);
      unit = { base, family, order: index, events: [] };
      byBase.set(base, unit);
      units.push(unit);
    }
    unit.events.push(event);
  });
  if (units.length === 0) return [];

  const familyOrder: string[] = [];
  const byFamily = new Map<string, typeof units>();
  for (const unit of units) {
    let list = byFamily.get(unit.family);
    if (!list) {
      list = [];
      byFamily.set(unit.family, list);
      familyOrder.push(unit.family);
    }
    list.push(unit);
  }
  const orderedUnits = familyOrder.flatMap((family) => byFamily.get(family) ?? []);

  const batches: PlanEventBatch[] = [];
  let current: PlanEvent[] = [];
  let labels = new Set<string>();
  const flush = () => {
    if (current.length === 0) return;
    batches.push({ label: [...labels].join(","), events: current });
    current = [];
    labels = new Set<string>();
  };
  for (const unit of orderedUnits) {
    const size = unit.events.length;
    if (size > max) {
      flush();
      batches.push({ label: unit.family, events: [...unit.events] });
      continue;
    }
    if (current.length > 0 && current.length + size > max) flush();
    current.push(...unit.events);
    labels.add(unit.family);
  }
  flush();
  return batches;
}
