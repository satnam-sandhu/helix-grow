import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { defaultPolicy, resolvePolicy, routePolicy } from "../dist/policy.js";

function temp(prefix = "grow-policy-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("default policy carries the planning v2 gates and playbooks", () => {
  const policy = defaultPolicy();
  assert.equal(policy.version, 1);
  assert.deepEqual(Object.keys(policy.playbooks).sort(), [
    "discovery",
    "funnels-only",
    "instrumentation",
    "migration",
  ]);
  assert.equal(policy.gates.critic.enabled, true);
  assert.equal(policy.gates.critic.minScore, 8);
  assert.equal(policy.gates.critic.maxRevisions, 1);
  assert.equal(policy.gates.planMode.enabled, true);
  assert.equal(policy.gates.planMode.requireApproval, true);
  assert.equal(policy.gates.askOnlyBlockingQuestions, true);
  assert.equal(policy.gates.doNotInventRequirements, true);
  assert.equal(policy.gates.requireOutcomeTracking, true);
  assert.deepEqual(policy.gates.track, {
    batchSize: 25,
    maxRounds: 3,
    maxStalledRounds: 2,
    maxEventAttempts: 3,
    maxOpenCodeFailures: 2,
    maxDurationMs: 2700000,
    batchValidationScripts: [],
    finalValidationScripts: ["typecheck", "lint", "build", "test"],
  });
  assert.ok(policy.routing.rules.length >= 5);
});

test("routes discovery when requirements would be invented or source is unreadable", () => {
  const policy = defaultPolicy();
  const invented = routePolicy(
    { wouldInventRequirements: true, sourceReadable: true },
    policy,
  );
  assert.equal(invented.playbook, "discovery");
  assert.equal(invented.ruleId, "discovery-invented-requirements");
  assert.equal(invented.vagueness, "high");

  const unreadable = routePolicy(
    { wouldInventRequirements: false, sourceReadable: false },
    policy,
  );
  assert.equal(unreadable.playbook, "discovery");
  assert.equal(unreadable.ruleId, "discovery-unreadable-source");
});

test("routes existing instrumentation to funnels-only, migration, or fallback", () => {
  const policy = defaultPolicy();
  const keep = routePolicy(
    {
      sourceReadable: true,
      hasExistingInstrumentation: true,
      userKeepsExistingInstrumentation: true,
    },
    policy,
  );
  assert.equal(keep.playbook, "funnels-only");
  assert.equal(keep.ruleId, "keep-existing-funnels");

  const migrate = routePolicy(
    {
      sourceReadable: true,
      hasExistingInstrumentation: true,
      userMigratesExisting: true,
    },
    policy,
  );
  assert.equal(migrate.playbook, "migration");
  assert.equal(migrate.ruleId, "migrate-existing");

  const fallback = routePolicy(
    { sourceReadable: true, hasExistingInstrumentation: true },
    policy,
  );
  assert.equal(fallback.playbook, "discovery");
  assert.equal(fallback.ruleId, "fallback");
});

test("routes a clean repository with no existing instrumentation to instrumentation", () => {
  const policy = defaultPolicy();
  const route = routePolicy(
    {
      sourceReadable: true,
      wouldInventRequirements: false,
      hasExistingInstrumentation: false,
    },
    policy,
  );
  assert.equal(route.playbook, "instrumentation");
  assert.equal(route.ruleId, "instrument-new");
  assert.equal(route.why.length > 0, true);
});

test("missing signals evaluate as false in routing rules", () => {
  const policy = defaultPolicy();
  const route = routePolicy({ sourceReadable: true }, policy);
  assert.equal(route.playbook, "instrumentation");
});

test("resolvePolicy supports track validation script overlays", () => {
  const home = temp();
  const project = temp();
  fs.mkdirSync(path.join(project, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(project, ".helix/grow-policy.json"),
    JSON.stringify({
      gates: {
        track: {
          batchSize: 30,
          batchValidationScripts: ["lint"],
          finalValidationScripts: ["typecheck", "build"],
        },
      },
    }),
  );
  const resolved = resolvePolicy(project, { homeDir: home });
  assert.equal(resolved.gates.track.batchSize, 30);
  assert.deepEqual(resolved.gates.track.batchValidationScripts, ["lint"]);
  assert.deepEqual(resolved.gates.track.finalValidationScripts, ["typecheck", "build"]);

  fs.writeFileSync(
    path.join(project, ".helix/grow-policy.json"),
    JSON.stringify({ gates: { track: { batchValidationScripts: "lint" } } }),
  );
  assert.throws(
    () => resolvePolicy(project, { homeDir: home }),
    /batchValidationScripts must be an array/,
  );
});

test("resolvePolicy layers packaged, user, and project overlays with deep merge", () => {
  const home = temp("grow-policy-home-");
  const project = temp("grow-policy-project-");
  fs.mkdirSync(path.join(home, ".helix"), { recursive: true });
  fs.mkdirSync(path.join(project, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".helix/grow-policy.json"),
    JSON.stringify({
      gates: { critic: { minScore: 7 } },
      playbooks: { instrumentation: { label: "Custom instrumentation" } },
    }),
  );
  fs.writeFileSync(
    path.join(project, ".helix/grow-policy.json"),
    JSON.stringify({
      gates: { critic: { maxRevisions: 2 } },
      routing: {
        rules: [{ id: "project-only", playbook: "migration", any: ["force"] }],
      },
    }),
  );

  const resolved = resolvePolicy(project, { homeDir: home });
  assert.equal(resolved.gates.critic.minScore, 7);
  assert.equal(resolved.gates.critic.maxRevisions, 2);
  assert.equal(resolved.gates.critic.enabled, true);
  assert.equal(resolved.playbooks.instrumentation.label, "Custom instrumentation");
  assert.equal(resolved.playbooks.instrumentation.prompt.length > 0, true);
  assert.equal(resolved.routing.rules.length, 1);
  assert.equal(resolved.routing.rules[0].id, "project-only");
  assert.equal(resolved.routing.fallback, "discovery");
  assert.deepEqual(
    resolved.metadata.layers.map((layer) => layer.source),
    ["packaged", "user", "project"],
  );
  assert.equal(resolved.metadata.files.length, 2);
  assert.equal(resolved.metadata.files[0], path.join(home, ".helix/grow-policy.json"));
  assert.equal(resolved.metadata.files[1], path.join(project, ".helix/grow-policy.json"));
  assert.equal(routePolicy({ force: true }, resolved).playbook, "migration");

  // Resolving an overlay must not mutate the packaged default.
  assert.equal(defaultPolicy().gates.critic.minScore, 8);
  assert.equal(defaultPolicy().playbooks.instrumentation.label, "Instrumentation");
});

test("resolvePolicy reports missing overlays as just the packaged layer", () => {
  const home = temp();
  const project = temp();
  const resolved = resolvePolicy(project, { homeDir: home });
  assert.deepEqual(
    resolved.metadata.layers.map((layer) => layer.source),
    ["packaged"],
  );
  assert.deepEqual(resolved.metadata.files, []);
});

test("resolvePolicy throws a clear error naming a malformed overlay", () => {
  const home = temp();
  const project = temp();
  fs.mkdirSync(path.join(project, ".helix"), { recursive: true });
  const file = path.join(project, ".helix/grow-policy.json");
  fs.writeFileSync(file, "{ not json");
  assert.throws(
    () => resolvePolicy(project, { homeDir: home }),
    new RegExp(`Malformed policy overlay .*grow-policy\\.json.*invalid JSON`),
  );

  fs.writeFileSync(file, JSON.stringify({ routing: { rules: "nope" } }));
  assert.throws(
    () => resolvePolicy(project, { homeDir: home }),
    new RegExp(`Malformed policy overlay .*grow-policy\\.json.*routing\\.rules`),
  );

  fs.writeFileSync(file, JSON.stringify(["not", "an", "object"]));
  assert.throws(
    () => resolvePolicy(project, { homeDir: home }),
    new RegExp(`Malformed policy overlay .*grow-policy\\.json.*JSON object`),
  );
});
