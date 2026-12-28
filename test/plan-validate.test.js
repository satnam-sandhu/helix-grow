import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  criticBrief,
  criticScorePlan,
  parseCriticResult,
  validatePlan,
} from "../dist/plan-validate.js";
import { isSafeEditPath } from "../dist/edit-apply.js";

function event(name, extra = {}) {
  return {
    name,
    route: "/chat",
    journey: "/ -> /chat",
    why: `The user reaches ${name} on the core journey.`,
    hints: [{ file: "src/app/chat/page.tsx", line: 10, surface: "chat" }],
    ...extra,
  };
}

function strongPlan() {
  return {
    mode: "instrument",
    summary: "Instrument the onboarding journey, upload outcomes, and the chat aha moment.",
    events: [
      event("opened_app", {
        route: "/",
        journey: "/ -> /chat",
        hints: [{ file: "src/app/page.tsx", line: 5 }],
      }),
      event("saw_answer", {
        route: "/chat",
        journey: "/ -> /chat",
        hints: [{ file: "src/app/chat/page.tsx", line: 12 }],
      }),
      event("upload_started", {
        route: "/projects/:id",
        journey: "/ -> /projects/:id",
        outcome: "attempt",
        hints: [{ file: "src/upload.ts", line: 3 }],
      }),
      event("upload_succeeded", {
        route: "/projects/:id",
        journey: "/ -> /projects/:id",
        outcome: "success",
        hints: [{ file: "src/upload.ts", line: 8 }],
      }),
      event("upload_failed", {
        route: "/projects/:id",
        journey: "/ -> /projects/:id",
        outcome: "failure",
        hints: [{ file: "src/upload.ts", line: 10 }],
      }),
    ],
    funnels: [
      {
        bucket: "activation",
        label: "Open app to first answer",
        steps: [
          { event: "opened_app", label: "Open app", role: "entry" },
          { event: "saw_answer", label: "See answer", role: "aha" },
        ],
      },
      {
        bucket: "activation",
        label: "Open app to uploaded project",
        steps: [
          { event: "opened_app", label: "Open app", role: "entry" },
          { event: "upload_succeeded", label: "Upload succeeds", role: "aha" },
        ],
      },
    ],
  };
}

test("a strong plan validates cleanly and passes the structural critic", () => {
  const plan = strongPlan();
  const validation = validatePlan(plan);
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.warnings, []);

  const critic = criticScorePlan(plan);
  assert.equal(critic.score, 10);
  assert.equal(critic.passed, true);
  assert.deepEqual(critic.findings, []);
});

test("duplicate event names and malformed names are errors", () => {
  const plan = strongPlan();
  plan.events.push(event("opened_app").valueOf());
  plan.events.push(event("Bad Name"));
  const validation = validatePlan(plan);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.some((error) => /Duplicate event name: opened_app/.test(error)));
  assert.ok(validation.errors.some((error) => /snake_case/.test(error)));
});

test("funnel validation rejects unknown refs, bad roles, wrong endpoints, duplicates, and one-step funnels", () => {
  const plan = strongPlan();
  plan.funnels = [
    {
      bucket: "activation",
      label: "Bad endpoints",
      steps: [
        { event: "opened_app", label: "Open", role: "connecting" },
        { event: "missing_event", label: "Oof", role: "connecting" },
      ],
    },
    {
      bucket: "activation",
      label: "Repeated events",
      steps: [
        { event: "opened_app", label: "Open", role: "entry" },
        { event: "opened_app", label: "Open again", role: "connecting" },
        { event: "saw_answer", label: "See", role: "finish" },
      ],
    },
    {
      bucket: "acquisition",
      label: "One step",
      steps: [{ event: "opened_app", label: "Open", role: "entry" }],
    },
    {
      bucket: "retention",
      label: "Bad bucket",
      steps: [
        { event: "opened_app", label: "Open", role: "entry" },
        { event: "saw_answer", label: "See", role: "aha" },
      ],
    },
  ];
  const validation = validatePlan(plan);
  assert.equal(validation.ok, false);
  const joined = validation.errors.join("\n");
  assert.match(joined, /"missing_event" is not in plan\.events/);
  assert.match(joined, /must start with an entry step/);
  assert.match(joined, /must end with an aha step/);
  assert.match(joined, /repeats event "opened_app"/);
  assert.match(joined, /one-step funnel/);
  assert.match(joined, /bucket must be activation/);
  assert.match(joined, /role must be entry/);
});

test("migrate plans require providers and array-shaped gaps/eventMap", () => {
  const plan = { ...strongPlan(), mode: "migrate" };
  const missing = validatePlan(plan);
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((error) => /requires a migration block/.test(error)));

  plan.migration = { providers: [], gaps: [], eventMap: [] };
  const noProviders = validatePlan(plan);
  assert.equal(noProviders.ok, false);
  assert.ok(noProviders.errors.some((error) => /providers must be a non-empty array/.test(error)));

  plan.migration = {
    providers: ["posthog"],
    gaps: [],
    eventMap: [],
  };
  const valid = validatePlan(plan);
  assert.equal(valid.ok, true, valid.errors.join("\n"));

  plan.migration = {
    providers: ["posthog"],
    gaps: "not an array",
    eventMap: [{ from: "old", to: "" }],
  };
  const bad = validatePlan(plan);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((error) => /gaps must be an array/.test(error)));
  assert.ok(bad.errors.some((error) => /eventMap\[0\]\.to/.test(error)));
});

test("funnels-only plans cannot invent events outside existingEventNames", () => {
  const plan = {
    mode: "funnels-only",
    summary: "Use the existing PostHog events for onboarding funnels.",
    events: [
      event("opened_app"),
      event("saw_answer"),
    ],
    funnels: [
      {
        bucket: "activation",
        label: "Open to answer",
        steps: [
          { event: "opened_app", label: "Open", role: "entry" },
          { event: "saw_answer", label: "Answer", role: "aha" },
        ],
      },
    ],
  };
  const rejected = validatePlan(plan, { existingEventNames: ["opened_app"] });
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.errors.some(
      (error) => /invented event "saw_answer".*existingEventNames/.test(error),
    ),
  );

  const accepted = validatePlan(plan, {
    existingEventNames: ["opened_app", "saw_answer"],
  });
  assert.equal(accepted.ok, true, accepted.errors.join("\n"));
});

test("outcome and hint shapes are validated", () => {
  const plan = strongPlan();
  plan.events[0].outcome = "maybe";
  plan.events[1].hints = [{ file: "", line: 0, surface: "" }];
  plan.events[2].hints = "not an array";
  plan.events[3].evidence = 42;
  const validation = validatePlan(plan);
  assert.equal(validation.ok, false);
  const joined = validation.errors.join("\n");
  assert.match(joined, /outcome must be one of attempt, success, failure, neutral/);
  assert.match(joined, /hints\[0\]\.file must be a non-empty string/);
  assert.match(joined, /hints\[0\]\.line must be a positive integer/);
  assert.match(joined, /hints\[0\]\.surface must be a non-empty string/);
  assert.match(joined, /hints must be an array/);
  assert.match(joined, /evidence must be a string/);
});

test("missing hinted files are warnings only when dir is provided", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-validate-"));
  fs.mkdirSync(path.join(root, "src/app/chat"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/app/chat/page.tsx"), "export default function Page() {}\n");
  const plan = strongPlan();
  const withDir = validatePlan(plan, { dir: root });
  assert.equal(withDir.ok, true);
  assert.ok(withDir.warnings.length >= 1);
  assert.ok(withDir.warnings.some((warning) => /hint file not found: src\/upload\.ts/.test(warning)));
});

test("the structural critic rejects weak plans with concrete findings", () => {
  const weak = {
    mode: "instrument",
    summary: "Short.",
    events: [
      event("opened_app", { hints: [] }),
      event("upload_failed", { hints: [], route: "/upload", journey: "/ -> /upload" }),
    ],
    funnels: [
      {
        bucket: "acquisition",
        label: "Open to fail",
        steps: [
          { event: "opened_app", label: "Open", role: "entry" },
          { event: "upload_failed", label: "Fail", role: "aha" },
        ],
      },
    ],
  };
  const critic = criticScorePlan(weak);
  assert.equal(critic.passed, false);
  assert.ok(critic.score < 8);
  const findings = critic.findings.join("\n");
  assert.match(findings, /No events include source evidence hints/);
  assert.match(findings, /fewer than two funnels/);
  assert.match(findings, /no activation funnel/);
  assert.match(findings, /Failure events for "upload" are missing paired/);
  assert.match(findings, /fewer than three events/);
  assert.match(findings, /summary is too short/);
});

test("critic pairs outcome events by explicit action key and common success verbs", () => {
  const plan = {
    mode: "instrument",
    summary: "Instrument two funnels with complete attempt, success and failure coverage.",
    events: [
      event("landing_viewed"),
      event("workspace_created"),
      event("oauth_start_attempted", { outcome: "attempt", action: "oauth_start", route: "/auth" }),
      event("oauth_configured", { outcome: "success", action: "oauth_start", route: "/auth" }),
      event("oauth_start_failed", { outcome: "failure", action: "oauth_start", route: "/auth" }),
      event("oauth_registered", { outcome: "success", action: "oauth_register", route: "/auth" }),
      event("oauth_registration_failed", { outcome: "failure", action: "oauth_register", route: "/auth" }),
      event("oauth_registration_attempted", { outcome: "attempt", action: "oauth_register", route: "/auth" }),
    ],
    funnels: [
      {
        bucket: "acquisition",
        label: "Landing to workspace",
        steps: [
          { event: "landing_viewed", label: "Landing", role: "entry" },
          { event: "workspace_created", label: "Workspace", role: "aha" },
        ],
      },
      {
        bucket: "activation",
        label: "Workspace to oauth",
        steps: [
          { event: "workspace_created", label: "Workspace", role: "entry" },
          { event: "oauth_configured", label: "Configured", role: "aha" },
        ],
      },
    ],
  };
  const validation = validatePlan(plan);
  assert.equal(validation.ok, true, validation.errors.join("\n"));
  const critic = criticScorePlan(plan);
  assert.equal(critic.findings.some((f) => /oauth/.test(f)), false);
  assert.equal(critic.passed, true);
});


test("semantic fields validate against the ontology and stay optional", () => {
  const plan = strongPlan();
  plan.events[0].concept = "visit";
  plan.events[0].entityType = "visitor";
  plan.events[1].concept = "activation";
  plan.events[1].entityType = "user";
  plan.events[2].concept = "activation";
  plan.events[2].entityType = "user";
  plan.funnels[0].steps[0].concept = "visit";
  plan.funnels[0].steps[1].concept = "activation";
  plan.propertyConcepts = [
    { event: "saw_answer", property: "model", concept: "activation", unit: "model" },
  ];
  plan.identityMap = [
    { entityType: "user", sourceField: "person_id", targetField: "entity_id", notes: "canonical" },
  ];
  const validation = validatePlan(plan);
  assert.equal(validation.ok, true, validation.errors.join("\n"));
});

test("unknown concepts, entity types, and conflicting step concepts are rejected", () => {
  const unknownConcept = strongPlan();
  unknownConcept.events[0].concept = "not_a_concept";
  const badConcept = validatePlan(unknownConcept);
  assert.equal(badConcept.ok, false);
  assert.ok(badConcept.errors.some((error) => /not a canonical concept id/.test(error)));

  const unknownEntity = strongPlan();
  unknownEntity.events[0].concept = "visit";
  unknownEntity.events[0].entityType = "alien";
  const badEntity = validatePlan(unknownEntity);
  assert.equal(badEntity.ok, false);
  assert.ok(badEntity.errors.some((error) => /not a canonical entity type/.test(error)));

  const conflict = strongPlan();
  conflict.events[0].concept = "visit";
  conflict.funnels[0].steps[0].concept = "signup";
  const badConflict = validatePlan(conflict);
  assert.equal(badConflict.ok, false);
  assert.ok(badConflict.errors.some((error) => /conflicts with event "opened_app"/.test(error)));

  const entityWithoutConcept = strongPlan();
  entityWithoutConcept.events[0].entityType = "visitor";
  const validEntityOnly = validatePlan(entityWithoutConcept);
  assert.equal(validEntityOnly.ok, true);
  assert.deepEqual(validEntityOnly.errors, []);

  const synonym = strongPlan();
  synonym.events[0].concept = "session_start";
  const rejectedSynonym = validatePlan(synonym);
  assert.equal(rejectedSynonym.ok, false);
  assert.ok(
    rejectedSynonym.errors.some((error) =>
      /session_start.*synonym.*canonical concept "session".*use "session"/.test(error),
    ),
  );

  const canonicalSession = strongPlan();
  canonicalSession.events[0].concept = "session";
  const acceptedCanonical = validatePlan(canonicalSession);
  assert.equal(acceptedCanonical.ok, true, acceptedCanonical.errors.join("\n"));
});

test("semantic property concepts and identity maps reject unknown values and duplicates", () => {
  const plan = strongPlan();
  plan.propertyConcepts = [
    { event: "saw_answer", property: "amount", concept: "not_a_concept" },
    { property: "", concept: "revenue" },
    { property: "amount", concept: "revenue" },
    { property: "amount", concept: "revenue" },
  ];
  plan.identityMap = [
    { entityType: "alien", sourceField: "person_id" },
    { entityType: "user", sourceField: "" },
    { entityType: "user", sourceField: "person_id" },
    { entityType: "user", sourceField: "person_id" },
  ];
  const validation = validatePlan(plan);
  assert.equal(validation.ok, false);
  const joined = validation.errors.join("\n");
  assert.match(joined, /propertyConcepts\[0\]\.concept/);
  assert.match(joined, /propertyConcepts\[1\]\.property/);
  assert.match(joined, /Duplicate property concept/);
  assert.match(joined, /identityMap\[0\]\.entityType/);
  assert.match(joined, /identityMap\[1\]\.sourceField/);
  assert.match(joined, /Duplicate identity link/);
});

test("legacy plans without semantic fields validate without semantic warnings", () => {
  const validation = validatePlan(strongPlan());
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.warnings, []);
});

test("the structural critic fails hard validation errors immediately", () => {
  const critic = criticScorePlan({ mode: "instrument", events: [], funnels: [] });
  assert.equal(critic.passed, false);
  assert.ok(critic.score <= 2);
  assert.ok(critic.findings.some((finding) => finding.startsWith("Validation error:")));
});

test("criticBrief asks for strict JSON and honors the policy gate", () => {
  const plan = strongPlan();
  const prompt = criticBrief(plan, {
    gates: { critic: { minScore: 9, maxRevisions: 2 } },
  });
  assert.match(prompt, /fresh critic/);
  assert.match(prompt, /at least 9/);
  assert.match(prompt, /clarity, executability, journey\/event coverage, outcome tracking/);
  assert.match(prompt, /architecture risk/);
  assert.match(prompt, /compress.*multi-stage onboarding or activation journey/i);
  assert.match(prompt, /completion\/success\/opened events placed before the state actually becomes true/i);
  assert.match(prompt, /STRICT JSON only/);
  assert.match(prompt, /"revision_instructions"/);
  assert.match(prompt, /Maximum revision passes: 2/);
  assert.match(prompt, /upload_started/);
});

test("parseCriticResult handles fenced JSON and normalizes findings", () => {
  const fenced = parseCriticResult(
    'Here is my review:\n```json\n{"score":9,"passed":true,"findings":["Good coverage"],"revision_instructions":[]}\n```',
  );
  assert.deepEqual(fenced, {
    score: 9,
    passed: true,
    findings: ["Good coverage"],
  });

  const embedded = parseCriticResult(
    'Result: {"score":"6","findings":[{"message":"Missing failures"},"Thin summary"]}',
  );
  assert.equal(embedded.score, 6);
  assert.equal(embedded.passed, false);
  assert.deepEqual(embedded.findings, ["Missing failures", "Thin summary"]);

  assert.throws(() => parseCriticResult("not json"), /valid JSON/);
  assert.throws(() => parseCriticResult('{"findings":[]}'), /numeric score/);
});

test("required KPI concepts must be mapped or explicitly unmapped", () => {
  const plan = strongPlan();
  plan.events[0].concept = "signup";
  plan.unmappedConcepts = [{ concept: "purchase", reason: "no_supporting_event" }];
  plan.requirementsHash = "hash-1";
  const options = {
    requiredConcepts: ["signup", "purchase"],
    requirementsHash: "hash-1",
  };
  assert.equal(validatePlan(plan, options).ok, true);

  const missing = strongPlan();
  missing.events[0].concept = "signup";
  missing.requirementsHash = "hash-1";
  const missingResult = validatePlan(missing, options);
  assert.equal(missingResult.ok, false);
  assert.ok(
    missingResult.errors.some((error) => /purchase.*neither mapped/.test(error)),
  );

  const conflict = strongPlan();
  conflict.events[0].concept = "signup";
  conflict.unmappedConcepts = [{ concept: "signup", reason: "no_supporting_event" }];
  conflict.requirementsHash = "hash-1";
  assert.equal(validatePlan(conflict, options).ok, false);

  const stale = strongPlan();
  stale.events[0].concept = "signup";
  stale.unmappedConcepts = [{ concept: "purchase", reason: "no_supporting_event" }];
  stale.requirementsHash = "old-hash";
  const staleResult = validatePlan(stale, options);
  assert.equal(staleResult.ok, false);
  assert.ok(staleResult.errors.some((error) => /requirements changed/.test(error)));

  const extraUnmapped = strongPlan();
  extraUnmapped.events[0].concept = "signup";
  extraUnmapped.unmappedConcepts = [
    { concept: "purchase", reason: "no_supporting_event" },
    { concept: "activation", reason: "no_supporting_event" },
  ];
  extraUnmapped.requirementsHash = "hash-1";
  const extraResult = validatePlan(extraUnmapped, options);
  assert.equal(extraResult.ok, false);
  assert.ok(extraResult.errors.some((error) => /activation.*not an event-mappable/.test(error)));
});


test("safe edit paths allow Next catch-all route directories but reject traversal", () => {
  assert.equal(
    isSafeEditPath(
      "apps/web/modules/getting-started/[[...step]]/onboarding-view.tsx",
    ),
    true,
  );
  assert.equal(isSafeEditPath("src/[[...slug]]/page.tsx"), true);
  assert.equal(isSafeEditPath("src/foo..bar.ts"), true);
  assert.equal(isSafeEditPath("../secret.ts"), false);
  assert.equal(isSafeEditPath("src/../secret.ts"), false);
  assert.equal(isSafeEditPath("src/.."), false);
  assert.equal(isSafeEditPath(".env.local"), false);
  assert.equal(isSafeEditPath("package-lock.json"), false);
});
