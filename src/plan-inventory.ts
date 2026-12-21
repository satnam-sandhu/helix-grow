import type { RepoEvidence } from "./repo-scan.js";

export type ExistingInventoryCall = {
  file: string;
  line: number;
  kind: string;
};

export type ExistingInventoryEvent = {
  name: string;
  callSites: ExistingInventoryCall[];
};

export type ExistingInventory = {
  events: ExistingInventoryEvent[];
  eventNames: string[];
  /** Raw scan names that were rejected as dynamic/template/non-event artifacts. */
  excluded: string[];
};

const EVENT_NAME = /^\$?[a-z][a-z0-9_]*$/;

/**
 * Build the complete deterministic inventory of existing analytics events from
 * the repo scan. Preserves every valid event name and all of its call sites.
 */
export function buildExistingInventory(evidence: RepoEvidence): ExistingInventory {
  const byName = new Map<string, ExistingInventoryCall[]>();
  const excluded = new Set<string>();
  for (const call of evidence.existingCalls) {
    const name = String(call.name ?? "").trim();
    if (!name) continue;
    if (!EVENT_NAME.test(name)) {
      excluded.add(name);
      continue;
    }
    const sites = byName.get(name) ?? [];
    const key = `${call.file}:${call.line}:${call.kind}`;
    if (!sites.some((site) => `${site.file}:${site.line}:${site.kind}` === key)) {
      sites.push({ file: call.file, line: call.line, kind: call.kind });
    }
    byName.set(name, sites);
  }
  const events: ExistingInventoryEvent[] = [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, callSites]) => ({
      name,
      callSites: [...callSites].sort(
        (a, b) =>
          (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
          a.line - b.line ||
          (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
      ),
    }));
  return {
    events,
    eventNames: events.map((event) => event.name),
    excluded: [...excluded].sort(),
  };
}

/** Existing event names extracted directly from a scan, validated and deduped. */
export function existingEventNamesFromEvidence(evidence: RepoEvidence): string[] {
  return buildExistingInventory(evidence).eventNames;
}
