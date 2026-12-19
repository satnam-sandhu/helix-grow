import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  SEMANTIC_CONCEPT_IDS,
  SEMANTIC_ENTITY_TYPES,
  isSemanticConcept,
  isSemanticEntityType,
} from "../dist/semantic-ontology.js";

test("generated semantic ontology exposes canonical concept ids and entity types", () => {
  assert.ok(SEMANTIC_CONCEPT_IDS.length >= 200);
  assert.ok(SEMANTIC_ENTITY_TYPES.length >= 20);
  assert.equal(isSemanticConcept("signup"), true);
  assert.equal(isSemanticConcept("activation"), true);
  assert.equal(isSemanticConcept("revenue"), true);
  assert.equal(isSemanticConcept("visit"), true);
  assert.equal(isSemanticConcept("unique_visitors"), false);
  assert.equal(isSemanticConcept("not_a_concept"), false);
  assert.equal(isSemanticEntityType("user"), true);
  assert.equal(isSemanticEntityType("alien"), false);
});

test("generated semantic ontology stays in sync with the engine execution ontology when present", () => {
  const engineRoot = path.resolve(import.meta.dirname, "../../../engine");
  if (!fs.existsSync(engineRoot)) return;
  const pythonScript = [
    "import json",
    "from app.services.semantic.authored import execution_ontology",
    "o = execution_ontology()",
    "print(json.dumps({'version': o.version, 'concepts': sorted(c.id for c in o.concepts), 'entity_types': sorted(o.entity_types)}))",
  ].join("\n");
  const candidates = [
    process.env.HELIX_ENGINE_PYTHON,
    path.join(engineRoot, ".venv", "bin", "python"),
    "python3",
  ].filter(Boolean);
  let data = null;
  for (const python of candidates) {
    try {
      const stdout = execFileSync(python, ["-c", pythonScript], {
        cwd: engineRoot,
        encoding: "utf8",
        env: { ...process.env, PYTHONPATH: engineRoot },
      });
      data = JSON.parse(stdout.trim().split(/\r?\n/).at(-1) ?? "");
      break;
    } catch {
      // Try the next interpreter.
    }
  }
  if (!data) return;
  assert.deepEqual([...SEMANTIC_CONCEPT_IDS], data.concepts);
  assert.deepEqual([...SEMANTIC_ENTITY_TYPES], data.entity_types);
});
