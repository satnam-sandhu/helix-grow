import fs from "node:fs";
import path from "node:path";

import { ensureHelixGitignored } from "./gitignore.js";
import { formatRepoEvidence, type RepoEvidence } from "./repo-scan.js";
import { SEMANTIC_CONCEPT_IDS, SEMANTIC_ENTITY_TYPES } from "./semantic-ontology.js";

/** Repo-relative path to the complete deterministic evidence written for a plan run. */
export const PLAN_EVIDENCE_FILE = ".helix/grow-evidence.md";

/**
 * Write the full Rhumb map, full repository scan, and complete canonical concept
 * list to a file the planning agent can read instead of re-scanning the repo.
 */
export function writePlanEvidence(
  dir: string,
  input: {
    evidence: RepoEvidence;
    journeyComplete?: string | null;
  },
): string {
  const sections = [
    "# Grow planning evidence",
    "",
    "## Rhumb journey map",
    (input.journeyComplete ?? "").trim() || "(no journey map)",
    "",
    "## Repository evidence (deterministic scan)",
    formatRepoEvidence(input.evidence, { complete: true }),
    "",
    `## Canonical semantic concept ids (${SEMANTIC_CONCEPT_IDS.length})`,
    SEMANTIC_CONCEPT_IDS.join(", "),
    "",
    `## Canonical entity types (${SEMANTIC_ENTITY_TYPES.length})`,
    SEMANTIC_ENTITY_TYPES.join(", "),
    "",
  ];
  const file = path.join(dir, PLAN_EVIDENCE_FILE);
  ensureHelixGitignored(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, sections.join("\n"));
  return PLAN_EVIDENCE_FILE;
}
