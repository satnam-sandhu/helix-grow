import assert from "node:assert/strict";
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
  assert.equal(isSemanticConcept("not_a_concept"), false);
  assert.equal(isSemanticEntityType("user"), true);
  assert.equal(isSemanticEntityType("alien"), false);
});

test("generated semantic ontology stays in sync with the engine seed when present", () => {
  const seed = path.resolve(
    import.meta.dirname,
    "../../../engine/app/services/semantic/seed/concept_ontology.v1.yaml",
  );
  if (!fs.existsSync(seed)) return;
  const lines = fs.readFileSync(seed, "utf8").split(/\r?\n/);
  const concepts = [];
  const entities = [];
  let section = "";
  for (const line of lines) {
    if (line === "entity_types:") section = "entity_types";
    else if (line === "concepts:") section = "concepts";
    else if (line === "token_index:") section = "token_index";
    else if (section === "entity_types") {
      const match = /^  ([a-z][a-z0-9_]*):/.exec(line);
      if (match) entities.push(match[1]);
    } else if (section === "concepts") {
      const match = /^- id: (.+)$/.exec(line);
      if (match) concepts.push(match[1].trim());
    }
  }
  assert.deepEqual([...SEMANTIC_CONCEPT_IDS], concepts);
  assert.deepEqual([...SEMANTIC_ENTITY_TYPES], entities);
});
