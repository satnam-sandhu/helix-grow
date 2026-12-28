import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  completePlan,
  funnelUpload,
  readApprovedPlan,
  writePlan,
} from "../dist/plan.js";
import { buildExistingInventory } from "../dist/plan-inventory.js";
import { validatePlan } from "../dist/plan-validate.js";
import {
  applyPlanEdits,
  validateEditAgainstDir,
  verifyMigrationInventory,
} from "../dist/edit-apply.js";
import { scanRepoEvidence } from "../dist/repo-scan.js";
import { uploadFunnelsPlan, uploadJourney, provisionCauldron } from "../dist/engine-sync.js";
import { opencodePermissions } from "../dist/init.js";
import { planBrief } from "../dist/plan.js";
import { startLocalCaptureServer } from "../dist/local-capture.js";
import {
  applyMigrationRecipe,
  ensureNextTranspilePackage,
  removeOldProviderDependencies,
  verifyProviderMigrationClean,
} from "../dist/migration-recipe.js";
import { run } from "../dist/cli.js";

function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function event(name, route, why, extra = {}) {
  return {
    name,
    route,
    journey: `/ -> ${route}`,
    why,
    ...extra,
  };
}

function funnel(bucket, entry, aha, label = "Core journey") {
  return {
    bucket,
    label,
    steps: [
      { event: entry, label: "Entry", role: "entry" },
      { event: aha, label: "Aha", role: "aha" },
    ],
  };
}

test("inventory ignores code samples embedded in fixture files and text strings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-inventory-fixtures-"));
  write(
    root,
    "src/fixtures.ts",
    "export const sample = \"posthog.capture('fixture_only')\";\n",
  );
  write(
    root,
    "src/Preview.tsx",
    [
      "export const Preview = () => {",
      "  const text = \"Code check: posthog.capture('sample_only') was removed.\"",
      "  return <p>{text}</p>",
      "}",
    ].join("\n"),
  );
  write(root, "src/real.ts", "trackEvent('real_event');\n");
  const evidence = scanRepoEvidence(root);
  assert.deepEqual(buildExistingInventory(evidence).eventNames, ["real_event"]);
});

test("inventory preserves every existing event and ignores local-variable capture noise", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-inventory-"));
  write(
    root,
    "src/analytics.ts",
    [
      "trackEvent('old_event');",
      'posthog.capture("old_aha");',
      "trackOnboardingEvent(ONBOARDING_EVENTS.FLOW_COMPLETED);",
      "function capture(name, props) { return posthog.capture(name, props); }",
      "const ONBOARDING_EVENTS = { FLOW_COMPLETED: 'activation_flow_completed' };",
    ].join("\n"),
  );
  const evidence = scanRepoEvidence(root);
  const inventory = buildExistingInventory(evidence);
  assert.deepEqual(inventory.eventNames, [
    "activation_flow_completed",
    "old_aha",
    "old_event",
  ]);
  assert.equal(inventory.events.find((item) => item.name === "old_event").callSites.length, 1);
  assert.ok(inventory.events.every((item) => item.callSites.every((site) => site.line >= 1)));
});

test("v3 plan uses existing names first, auto-completes migration inventory, and keeps configure-v2 upload shape", () => {
  const inventory = buildExistingInventory({
    filesScanned: 2,
    routes: ["/", "/auth", "/chat"],
    surfaces: [],
    existingCalls: [
      { name: "page_viewed", file: "src/a.ts", line: 1, kind: "trackEvent" },
      { name: "signup_completed", file: "src/b.ts", line: 2, kind: "trackEvent" },
      { name: "value_seen", file: "src/c.ts", line: 3, kind: "trackEvent" },
    ],
  });
  const plan = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/chat": [["/", "/chat"]] } }] },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
    existingInventory: inventory,
    existingEventNames: inventory.eventNames,
    planVersion: 3,
    model: {
      summary: "Migrate PostHog and keep the existing acquisition/activation events.",
      ahaEnds: ["/chat"],
      events: [
        event("page_viewed", "/", "Existing visit event.", { origin: "existing" }),
        event("signup_completed", "/auth", "Existing signup event.", { origin: "existing" }),
        event("value_seen", "/chat", "Existing value event.", { origin: "existing" }),
      ],
      funnels: [
        funnel("acquisition", "page_viewed", "signup_completed", "Visit to signup"),
        funnel("activation", "signup_completed", "value_seen", "Signup to value"),
      ],
      funnelGaps: [
        { bucket: "monetization", reason: "No in-app revenue event exists in the repository." },
      ],
    },
  });

  assert.equal(plan.planVersion, 3);
  assert.deepEqual(plan.events.map((item) => item.origin), ["existing", "existing", "existing"]);
  assert.equal(plan.migration.inventory.length, 3);
  assert.equal(plan.migration.coverage.existingEvents, 3);
  assert.deepEqual(plan.migration.coverage.missing, []);
  assert.deepEqual(
    plan.migration.eventMap.map((item) => `${item.from}->${item.to}`),
    ["page_viewed->page_viewed", "signup_completed->signup_completed", "value_seen->value_seen"],
  );
  const validation = validatePlan(plan, { existingEventNames: inventory.eventNames });
  assert.equal(validation.ok, true, validation.errors.join("\n"));

  const upload = funnelUpload(plan);
  assert.deepEqual(Object.keys(upload).sort(), [
    "events",
    "funnels",
    "recommended_ahas",
    "source",
  ].sort());
  assert.equal("implementation" in upload, false);
  assert.equal("funnelGaps" in upload, false);
});

test("v3 migrate implementation may reference migration.eventMap events outside plan.events", () => {
  const inventory = buildExistingInventory({
    filesScanned: 2,
    routes: ["/", "/auth"],
    surfaces: [],
    existingCalls: [
      { name: "page_viewed", file: "src/a.ts", line: 1, kind: "trackEvent" },
      { name: "signup_completed", file: "src/b.ts", line: 2, kind: "trackEvent" },
      { name: "legacy_click", file: "src/c.ts", line: 3, kind: "trackEvent" },
    ],
  });
  const plan = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/auth": [["/", "/auth"]] } }] },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
    existingInventory: inventory,
    existingEventNames: inventory.eventNames,
    planVersion: 3,
    model: {
      summary: "Migrate PostHog and preserve extra existing events through migration.eventMap.",
      ahaEnds: ["/auth"],
      events: [
        event("page_viewed", "/", "Existing visit event.", { origin: "existing" }),
        event("signup_completed", "/auth", "Existing signup event.", { origin: "existing" }),
      ],
      funnels: [funnel("acquisition", "page_viewed", "signup_completed")],
      funnelGaps: [
        { bucket: "activation", reason: "No separate activation funnel." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "migrate_only",
        edits: [
          {
            id: "legacy-click",
            event: "legacy_click",
            file: "src/c.ts",
            lineHint: 3,
            anchor: "trackEvent('legacy_click')",
            op: "remove",
            kind: "migration",
          },
        ],
      },
    },
  });
  const validation = validatePlan(plan, { existingEventNames: inventory.eventNames });
  assert.equal(validation.ok, true, validation.errors.join("\n"));
});

test("completePlan drops unsafe fallback task paths instead of failing validation", () => {
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Studio",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/chat": [["/", "/chat"]] } }] },
    planVersion: 3,
    model: {
      summary: "Instrument the core journey with a bounded fallback task.",
      ahaEnds: ["/chat"],
      events: [
        event("opened_app", "/", "Open app.", { origin: "new" }),
        event("saw_answer", "/chat", "See answer.", { origin: "new" }),
      ],
      funnels: [funnel("activation", "opened_app", "saw_answer")],
      funnelGaps: [
        { bucket: "acquisition", reason: "No separate entry event." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "insert_only",
        edits: [],
        fallbackTasks: [
          {
            id: "app-fallback",
            prompt: "Wire the chat answer event in src/App.tsx.",
            event: "opened_app",
            files: [
              "src/App.tsx",
              ".env.local",
              "package-lock.json",
              "bun.lock",
              "src/App.tsx",
            ],
          },
          {
            id: "answer-fallback",
            prompt: "Wire the answer event in src/Chat.tsx.",
            event: "saw_answer",
            files: ["src/Chat.tsx"],
          },
          {
            id: "banned-only",
            prompt: "Update only env and lock files.",
            files: [".env.production", "pnpm-lock.yaml"],
          },
        ],
      },
    },
  });
  assert.deepEqual(
    plan.implementation.fallbackTasks.map((task) => task.id),
    ["app-fallback", "answer-fallback"],
  );
  assert.deepEqual(plan.implementation.fallbackTasks[0].files, ["src/App.tsx"]);
  const validation = validatePlan(plan);
  assert.equal(validation.ok, true, validation.errors.join("\n"));
});

test("completePlan normalizes event aliases and object hints from model drift", () => {
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Studio",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/chat": [["/", "/chat"]] } }] },
    planVersion: 3,
    model: {
      summary: "Instrument the core journey.",
      ahaEnds: ["/chat"],
      events: [
        {
          event: "opened_app",
          origin: "new",
          hints: { file: "src/App.tsx", line: 10, surface: "home" },
        },
        {
          event: "saw_answer",
          origin: "new",
          hints: [{ file: "src/Chat.tsx", line: 20, surface: "chat" }],
        },
      ],
      funnels: [
        {
          bucket: "activation",
          name: "open_to_answer",
          steps: [
            { event: "opened_app", role: "entry" },
            { event: "saw_answer", role: "aha" },
          ],
        },
      ],
      funnelGaps: [
        { bucket: "acquisition", reason: "No separate entry event." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "insert_only",
        edits: [],
        fallbackTasks: [
          { id: "app-fallback", prompt: "Track opened_app.", event: "opened_app", files: ["src/App.tsx"] },
          { id: "chat-fallback", prompt: "Track saw_answer.", event: "saw_answer", files: ["src/Chat.tsx"] },
        ],
      },
    },
  });
  assert.deepEqual(plan.events.map((item) => item.name), ["opened_app", "saw_answer"]);
  assert.deepEqual(plan.events[0].hints, [{ file: "src/App.tsx", line: 10, surface: "home" }]);
  assert.equal(plan.events[0].route, "src/App.tsx");
  assert.equal(plan.events[0].why, "Tracks opened_app.");
  assert.equal(plan.funnels[0].label, "open_to_answer");
  const validation = validatePlan(plan);
  assert.equal(validation.ok, true, validation.errors.join("\n"));
});

test("v3 validation rejects >1 funnel per bucket, route placeholders, missing gaps, and missing migration coverage", () => {
  const inventory = buildExistingInventory({
    filesScanned: 1,
    routes: ["/chat"],
    surfaces: [],
    existingCalls: [
      { name: "landing_seen", file: "src/a.ts", line: 1, kind: "trackEvent" },
      { name: "value_seen", file: "src/b.ts", line: 1, kind: "trackEvent" },
    ],
  });
  const base = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [] },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
    existingInventory: inventory,
    existingEventNames: inventory.eventNames,
    planVersion: 3,
    model: {
      summary: "Plan.",
      events: [
        event("landing_seen", "/", "Landing.", { origin: "existing" }),
        event("value_seen", "/chat", "Value.", { origin: "existing" }),
      ],
      funnels: [funnel("activation", "landing_seen", "value_seen")],
    },
  });
  const routeSlug = structuredClone(base);
  routeSlug.events.push(event("chat", "/chat", "A step on a journey in this repo", { origin: "new" }));
  const slugResult = validatePlan(routeSlug, { existingEventNames: inventory.eventNames });
  assert.equal(slugResult.ok, false);
  assert.ok(slugResult.errors.some((error) => /route placeholder/.test(error)));
  assert.ok(slugResult.errors.some((error) => /placeholder journey wording/.test(error)));

  const missingGap = structuredClone(base);
  missingGap.funnelGaps = [{ bucket: "acquisition", reason: "none" }];
  delete missingGap.funnelGaps.find((gap) => gap.bucket === "monetization");
  // acquisition is still missing while monetization is absent from gaps as well.
  const gapResult = validatePlan(missingGap, { existingEventNames: inventory.eventNames });
  assert.equal(gapResult.ok, false);
  assert.ok(gapResult.errors.some((error) => /funnelGaps/.test(error)));

  const duplicate = structuredClone(base);
  duplicate.funnels.push(funnel("activation", "landing_seen", "value_seen", "Second"));
  const dupResult = validatePlan(duplicate, { existingEventNames: inventory.eventNames });
  assert.equal(dupResult.ok, false);
  assert.ok(dupResult.errors.some((error) => /at most one activation funnel/.test(error)));

  const missingMigration = structuredClone(base);
  missingMigration.migration.eventMap = [];
  missingMigration.migration.coverage.missing = ["value_seen"];
  const migResult = validatePlan(missingMigration, { existingEventNames: inventory.eventNames });
  assert.equal(migResult.ok, false);
  assert.ok(migResult.errors.some((error) => /no migration\.eventMap mapping/.test(error)));
  assert.ok(migResult.errors.some((error) => /missing existing event "value_seen"/.test(error)));
});

test("inventory expands simple template event names from repository constants", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-template-inventory-"));
  write(
    root,
    "src/panel.ts",
    [
      "export function Share({ analyticsEventPrefix = 'creator_link' }) {",
      "  trackEvent(`${analyticsEventPrefix}_shared`, {});",
      "  trackEvent(`${analyticsEventPrefix}_copied`, {});",
      "}",
    ].join("\n"),
  );
  const inventory = buildExistingInventory(scanRepoEvidence(root));
  assert.deepEqual(inventory.eventNames, ["creator_link_copied", "creator_link_shared"]);
  assert.equal(inventory.excluded.some((name) => name.includes("${")), false);
});

test("v3 validation rejects createClient imported from the wrong package", () => {
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [{ framework: "vite", ends: { "/a": [["/", "/a"]] } }] },
    planVersion: 3,
    model: {
      summary: "Instrument one journey with a misplaced SDK import.",
      events: [
        event("opened_app", "/", "Open.", { origin: "new" }),
        event("saw_answer", "/a", "Answer.", { origin: "new" }),
      ],
      funnels: [funnel("activation", "opened_app", "saw_answer")],
      funnelGaps: [
        { bucket: "acquisition", reason: "No entry event." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "insert_only",
        edits: [],
        fallbackTasks: [
          { id: "opened", prompt: "Wire opened_app.", event: "opened_app", files: ["src/App.tsx"] },
          { id: "answer", prompt: "Wire saw_answer.", event: "saw_answer", files: ["src/Chat.tsx"] },
        ],
      },
    },
  });
  plan.implementation.edits = [
    {
      id: "bad-client-import",
      event: "opened_app",
      file: "src/client.ts",
      anchor: "export const app = 1;",
      op: "insert_after",
      text: '\nimport { createClient } from "@helix/cauldron";\n',
      kind: "sdk_wire",
    },
  ];
  const validation = validatePlan(plan);
  assert.equal(validation.ok, false);
  assert.ok(
    validation.errors.some((error) =>
      /createClient must be imported from "helix-cauldron", not "@helix\/cauldron"/.test(error),
    ),
    validation.errors.join("\n"),
  );
});

test("v3 validation rejects posthog-shaped helix-cauldron edits", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-sdk-validate-"));
  write(
    dir,
    "src/analytics.ts",
    "import posthog from 'posthog-js';\nposthog.capture('old');\ntrackEvent('old2', {});\n",
  );
  const plan = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [] },
    existingInventory: buildExistingInventory({
      filesScanned: 1,
      routes: [],
      surfaces: [],
      existingCalls: [
        { name: "old", file: "src/analytics.ts", line: 2, kind: "capture" },
        { name: "old2", file: "src/analytics.ts", line: 3, kind: "trackEvent" },
      ],
    }),
    existingEventNames: ["old", "old2"],
    planVersion: 3,
    model: {
      summary: "Migrate.",
      events: [
        event("old", "/", "Existing event.", { origin: "existing" }),
        event("old2", "/next", "Existing event two.", { origin: "existing" }),
      ],
      funnels: [funnel("activation", "old", "old2")],
      funnelGaps: [
        { bucket: "acquisition", reason: "none" },
        { bucket: "monetization", reason: "none" },
      ],
      migration: {
        providers: ["posthog"],
        notes: [],
        gaps: [],
        eventMap: [
          { from: "old", to: "old" },
          { from: "old2", to: "old2" },
        ],
      },
      implementation: {
        strategy: "migrate_only",
        edits: [
          {
            id: "bad-import",
            file: "src/analytics.ts",
            lineHint: 1,
            anchor: "import posthog from 'posthog-js';",
            op: "replace",
            text: "import cauldron from 'helix-cauldron';",
            kind: "sdk_wire",
          },
          {
            id: "bad-capture",
            file: "src/analytics.ts",
            lineHint: 2,
            anchor: "posthog.capture('old');",
            op: "replace",
            text: "cauldron.capture('old');",
            kind: "migration",
          },
        ],
      },
    },
  });
  // completePlan itself allows the event/funnel shape; validator must reject the
  // fake SDK surface before an apply run can reach typecheck.
  const patched = structuredClone(plan);
  patched.events.push(...[]);
  const validation = validatePlan(
    { ...patched, events: patched.events },
    { dir, existingEventNames: ["old"] },
  );
  assert.equal(validation.ok, false);
  assert.ok(
    validation.errors.some((error) => /no default export/.test(error)),
    validation.errors.join("\n"),
  );
  assert.ok(
    validation.errors.some((error) => /unsupported helix-cauldron API "\.capture/.test(error)),
    validation.errors.join("\n"),
  );
});

test("PostHog migration recipe adds Cauldron env edits, dependency cleanup, and test fallback", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-recipe-"));
  write(
    dir,
    "package.json",
    JSON.stringify(
      { name: "app", dependencies: { next: "16.0.0", "posthog-js": "^1.335.2" } },
      null,
      2,
    ) + "\n",
  );
  write(
    dir,
    "lib/analytics.ts",
    [
      "import posthog from 'posthog-js';",
      "const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;",
      "const posthogHost = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com';",
      "posthog.capture('opened_app');",
      "posthog.capture('saw_answer');",
      "if (!process.env.NEXT_PUBLIC_POSTHOG_KEY) return;",
    ].join("\n"),
  );
  write(
    dir,
    "lib/analytics.test.ts",
    "vi.mock('posthog-js', () => ({ default: { capture: vi.fn() } }));\n",
  );
  const inventory = buildExistingInventory({
    filesScanned: 1,
    routes: [],
    surfaces: [],
    existingCalls: [
      { name: "opened_app", file: "lib/analytics.ts", line: 4, kind: "capture" },
      { name: "saw_answer", file: "lib/analytics.ts", line: 5, kind: "capture" },
    ],
  });
  const plan = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [] },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
    existingInventory: inventory,
    existingEventNames: inventory.eventNames,
    planVersion: 3,
    model: {
      summary: "Migrate.",
      events: [
        event("opened_app", "/", "Open.", { origin: "existing" }),
        event("saw_answer", "/chat", "Value.", { origin: "existing" }),
      ],
      funnels: [funnel("activation", "opened_app", "saw_answer")],
      funnelGaps: [
        { bucket: "acquisition", reason: "none" },
        { bucket: "monetization", reason: "none" },
      ],
      migration: {
        providers: ["posthog"],
        notes: [],
        gaps: [],
        eventMap: [
          { from: "opened_app", to: "opened_app" },
          { from: "saw_answer", to: "saw_answer" },
        ],
      },
      implementation: { strategy: "migrate_only", edits: [] },
    },
  });
  applyMigrationRecipe(plan, dir);
  const edits = plan.implementation.edits;
  assert.ok(
    edits.some(
      (edit) =>
        edit.file === "lib/analytics.ts" &&
        edit.anchor === "NEXT_PUBLIC_POSTHOG_KEY" &&
        edit.text === "NEXT_PUBLIC_CAULDRON_KEY",
    ),
  );
  assert.ok(
    edits.some(
      (edit) =>
        edit.file === "lib/analytics.ts" &&
        edit.anchor === "NEXT_PUBLIC_POSTHOG_HOST" &&
        edit.text === "NEXT_PUBLIC_CAULDRON_HOST",
    ),
  );
  assert.ok(
    edits.some(
      (edit) =>
        edit.file === "lib/analytics.ts" &&
        edit.text === "https://helix-cauldron-ingest.wekan.company",
    ),
  );
  assert.equal(
    plan.implementation.fallbackTasks.some((task) =>
      (task.files ?? []).includes("lib/analytics.test.ts"),
    ),
    true,
  );
  const validation = validatePlan(plan, { dir, existingEventNames: inventory.eventNames });
  assert.equal(validation.ok, true, validation.errors.join("\n"));

  const applied = applyPlanEdits({ dir, implementation: plan.implementation });
  assert.equal(applied.ok, true, applied.errors.join("\n"));
  const removed = removeOldProviderDependencies(dir, ["posthog"]);
  assert.deepEqual(removed, ["posthog-js"]);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  assert.equal("posthog-js" in pkg.dependencies, false);
  assert.match(
    fs.readFileSync(path.join(dir, "lib/analytics.ts"), "utf8"),
    /process\.env\.NEXT_PUBLIC_CAULDRON_KEY/,
  );
  const clean = verifyProviderMigrationClean(dir, ["posthog"]);
  assert.equal(clean.ok, false);
  assert.ok(clean.issues.some((issue) => issue.file === "lib/analytics.ts"));
});

test("Next transpilePackages adds helix-cauldron once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-next-config-"));
  write(
    dir,
    "next.config.js",
    "module.exports = { transpilePackages: ['nitrostack', 'yaml'] };\n",
  );
  const first = ensureNextTranspilePackage(dir, "helix-cauldron");
  assert.deepEqual(first, { changed: true, file: "next.config.js" });
  assert.match(
    fs.readFileSync(path.join(dir, "next.config.js"), "utf8"),
    /transpilePackages: \['nitrostack', 'yaml', 'helix-cauldron'\]/,
  );
  const second = ensureNextTranspilePackage(dir, "helix-cauldron");
  assert.deepEqual(second, { changed: false, file: "next.config.js" });
});

test("v3 plan hash roundtrips implementation and funnel gaps", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-v3-hash-"));
  write(dir, "src/auth.ts", "export function login() {\n  resetAuthRace();\n}\n");
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [] },
    existingInventory: { events: [], eventNames: [], excluded: [] },
    planVersion: 3,
    model: {
      summary: "Instrument login attempt.",
      events: [
        event("auth_login_started", "/auth", "Login starts.", { origin: "new" }),
        event("auth_login_completed", "/auth", "Login completes.", { origin: "new" }),
      ],
      funnels: [funnel("activation", "auth_login_started", "auth_login_completed")],
      funnelGaps: [
        { bucket: "acquisition", reason: "No entry event." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "insert_only",
        edits: [
          {
            id: "auth-started",
            event: "auth_login_started",
            file: "src/auth.ts",
            lineHint: 2,
            anchor: "resetAuthRace();",
            op: "insert_after",
            text: "trackEvent('auth_login_started', { surface: 'auth' });",
            kind: "new_event",
          },
        ],
      },
    },
  });
  const file = writePlan(dir, plan);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(raw.planHash, /^[0-9a-f]{64}$/);
  const approved = readApprovedPlan(dir);
  assert.ok(approved);
  assert.equal(approved.planVersion, 3);
  assert.equal(approved.implementation.edits[0].anchor, "resetAuthRace();");
  assert.equal(approved.funnelGaps.length, 2);
  assert.equal(approved.planHash, raw.planHash);
});

test("edit applier resolves exact anchors, applies multiple edits, skips idempotently, and rolls back failures", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-edit-apply-"));
  const file = write(dir, "src/a.ts", "first();\nsecond();\n");
  const edit = (id, overrides = {}) => ({
    id,
    file: "src/a.ts",
    lineHint: 1,
    anchor: "first();",
    op: "insert_after",
    text: "inserted();",
    kind: "new_event",
    ...overrides,
  });

  const first = applyPlanEdits({
    dir,
    implementation: {
      strategy: "insert_only",
      edits: [edit("e1")],
    },
  });
  assert.equal(first.ok, true);
  assert.deepEqual(first.applied, ["e1"]);
  assert.match(fs.readFileSync(file, "utf8"), /first\(\);\ninserted\(\);\nsecond\(\);/);

  const second = applyPlanEdits({
    dir,
    implementation: {
      strategy: "insert_only",
      edits: [edit("e1")],
    },
    appliedEditIds: ["e1"],
  });
  assert.equal(second.ok, true);
  assert.deepEqual(second.skipped, ["e1"]);
  assert.equal(fs.readFileSync(file, "utf8").split("inserted();").length - 1, 1);

  const failed = applyPlanEdits({
    dir,
    implementation: {
      strategy: "insert_only",
      edits: [
        edit("missing", { anchor: "doesNotExist();" }),
        { ...edit("replace", { anchor: "second();", op: "replace", text: "replaced();" }) },
      ],
    },
  });
  assert.equal(failed.ok, false);
  assert.ok(failed.errors.some((error) => /anchor not found/.test(error)));
  assert.match(fs.readFileSync(file, "utf8"), /first\(\);\ninserted\(\);\nsecond\(\);/);

  assert.match(
    validateEditAgainstDir(dir, edit("ambiguous", { anchor: ";" })) ?? "",
    /ambiguous/,
  );
  assert.equal(
    validateEditAgainstDir(dir, edit("unique", { anchor: "second();", occurrence: 1 })),
    null,
  );
});

test("validatePlan skips anchor checks for edits the checkpoint already applied", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-applied-anchor-"));
  // The plan's edit removed the PostHog call, so its anchor no longer exists.
  write(dir, "src/c.ts", "const kept = true;\n");
  const inventory = buildExistingInventory({
    filesScanned: 3,
    routes: ["/", "/auth"],
    surfaces: [],
    existingCalls: [
      { name: "page_viewed", file: "src/a.ts", line: 1, kind: "trackEvent" },
      { name: "signup_completed", file: "src/b.ts", line: 2, kind: "trackEvent" },
      { name: "legacy_click", file: "src/c.ts", line: 1, kind: "trackEvent" },
    ],
  });
  const plan = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/auth": [["/", "/auth"]] } }] },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
    existingInventory: inventory,
    existingEventNames: inventory.eventNames,
    planVersion: 3,
    model: {
      summary: "Migrate PostHog and remove legacy capture.",
      ahaEnds: ["/auth"],
      events: [
        event("page_viewed", "/", "Existing visit event.", { origin: "existing" }),
        event("signup_completed", "/auth", "Existing signup event.", { origin: "existing" }),
      ],
      funnels: [funnel("acquisition", "page_viewed", "signup_completed")],
      funnelGaps: [
        { bucket: "activation", reason: "No separate activation funnel." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "migrate_only",
        edits: [
          {
            id: "legacy-click",
            event: "legacy_click",
            file: "src/c.ts",
            lineHint: 1,
            anchor: "trackEvent('legacy_click')",
            op: "remove",
            kind: "migration",
          },
        ],
      },
    },
  });

  const before = validatePlan(plan, { dir, existingEventNames: inventory.eventNames });
  assert.equal(before.ok, false);
  assert.ok(before.errors.some((error) => /anchor not found/.test(error)));

  const after = validatePlan(plan, {
    dir,
    existingEventNames: inventory.eventNames,
    appliedEditIds: ["legacy-click"],
  });
  assert.equal(after.ok, true, after.errors.join("\n"));
});

test("migration parity detects an existing event with no remaining emission path", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-parity-"));
  write(dir, "src/a.ts", "cauldron.track('kept', {});\n");
  const ok = verifyMigrationInventory(dir, [{ name: "kept" }, { name: "kept" }]);
  assert.equal(ok.ok, true);
  const bad = verifyMigrationInventory(dir, [{ name: "kept" }, { name: "lost" }]);
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.missing, ["lost"]);
});

test("engine sync helpers preserve the configure-v2 funnel payload", async () => {
  const calls = [];
  const client = {
    async post(endpoint, body) {
      calls.push({ endpoint, body });
      if (endpoint.endsWith("/cauldron/keys")) {
        return { secret: "hx_test_secret", ingest_url: "http://ingest.test" };
      }
      return { ok: true };
    },
  };
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [] },
    planVersion: 3,
    model: {
      summary: "Core plan.",
      events: [
        event("opened_app", "/", "Open.", { origin: "new" }),
        event("saw_answer", "/chat", "Value.", { origin: "new" }),
      ],
      funnels: [funnel("activation", "opened_app", "saw_answer")],
    },
  });
  await uploadJourney(client, "proj_1", { document: { projects: [] } });
  await uploadFunnelsPlan(client, "proj_1", plan);
  const cauldron = await provisionCauldron(client, "proj_1");
  assert.equal(calls[0].endpoint, "/projects/proj_1/journeys");
  assert.equal(calls[1].endpoint, "/projects/proj_1/grow/funnels");
  assert.deepEqual(calls[1].body, funnelUpload(plan));
  assert.deepEqual(calls.slice(2).map((call) => call.endpoint), [
    "/projects/proj_1/cauldron/stream",
    "/projects/proj_1/cauldron/keys",
  ]);
  assert.deepEqual(cauldron, { secret: "hx_test_secret", ingestUrl: "http://ingest.test" });
});

test("v3 prompt asks for one funnel per bucket and existing-first edits; track permissions hide .helix", () => {
  const prompt = planBrief({
    mode: "migrate",
    scope: "full",
    answers: {},
    journey: "Map.",
    planFile: ".helix/grow-plan.json",
    planVersion: 3,
    existingInventory: {
      events: [],
      eventNames: ["home_viewed", "aha_seen"],
      excluded: [],
    },
  });
  assert.match(prompt, /at most one core funnel per bucket/);
  assert.match(prompt, /Map the primary journey through its real sequential milestones/);
  assert.match(prompt, /Do not collapse a multi-stage flow into a 2-3 event summary/);
  assert.match(prompt, /terminal aha event must be the actual end state/);
  assert.match(prompt, /Place each event where its state actually becomes true/);
  assert.match(prompt, /non-empty hints array with at least one real source location/);
  assert.match(prompt, /never import from @helix\/cauldron/);
  assert.match(prompt, /unresolved dynamic navigation\/redirect gaps/);
  assert.match(prompt, /a generated report is report_ready, not onboarding_completed/);
  assert.match(prompt, /Existing event names in the repository evidence.*home_viewed, aha_seen/);
  assert.match(prompt, /Add a new event only when a funnel step or required KPI concept has no existing event/);
  assert.match(prompt, /Never name an event after a route slug/);
  assert.match(prompt, /implementation\.edits/);
  assert.match(prompt, /import \{ createClient \} from "helix-cauldron"/);
  assert.match(prompt, /NO default export and NO init, capture, group, register, alias, or get_distinct_id/);
  assert.match(prompt, /Existing event inventory has exactly 2 valid event name/);

  const trackRules = opencodePermissions({
    stage: "track",
    planFile: ".helix/grow-plan.json",
    dir: "/repo",
  });
  assert.ok(
    trackRules.some(
      (rule) =>
        rule.action === "read" &&
        rule.resource === "**/.helix/**" &&
        rule.effect === "deny",
    ),
  );
  const planRules = opencodePermissions({
    stage: "plan",
    planFile: ".helix/grow-plan.json",
    dir: "/repo",
  });
  assert.equal(
    planRules.some(
      (rule) =>
        rule.action === "read" &&
        rule.resource === "**/.helix/grow-evidence.md" &&
        rule.effect === "deny",
    ),
    false,
  );
});

test("local capture server accepts Cauldron collect batches and waits for expected events", async () => {
  const server = await startLocalCaptureServer();
  try {
    const response = await fetch(`${server.url}/v1/collect`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test" },
      body: JSON.stringify({
        sent_at: new Date().toISOString(),
        batch: [
          {
            event_id: "e1",
            type: "track",
            event: "opened_app",
            timestamp: new Date().toISOString(),
            anonymous_id: "anon_1",
            properties: { surface: "web" },
          },
          {
            event_id: "e2",
            type: "track",
            event: "saw_answer",
            timestamp: new Date().toISOString(),
            anonymous_id: "anon_1",
          },
        ],
      }),
    });
    assert.equal(response.status, 202);
    const waited = await server.waitForEvents(["opened_app", "saw_answer"], 500);
    assert.equal(waited.ok, true);
    assert.deepEqual(server.eventNames().sort(), ["opened_app", "saw_answer"]);
    const missing = await server.waitForEvents(["opened_app", "never_sent"], 10);
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.missing, ["never_sent"]);
  } finally {
    await server.close();
  }
});

test("verify-events --local-capture reports runtime verified, partial, and unverified statuses", async () => {
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const planFixture = () => ({
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Runtime verification plan.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/", why: "Open." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Value." },
    ],
    funnels: [funnel("activation", "opened_app", "saw_answer")],
  });
  const runCase = async (postEvents) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-v3-runtime-"));
    write(
      root,
      "package.json",
      JSON.stringify({ name: "app", scripts: { test: "node --test" } }),
    );
    writePlan(root, planFixture());
    write(root, "src/grow-analytics.ts", "trackEvent('opened_app', {});\ntrackEvent('saw_answer', {});\n");
    const configFile = path.join(root, "grow.json");
    fs.writeFileSync(configFile, JSON.stringify({ apiUrl: "http://engine.test" }));
    const io = { out: [], err: [], stdout(t) { this.out.push(t); }, stderr(t) { this.err.push(t); } };
    const code = await run(
      ["verify-events", "--install-dir", root, "--json", "--local-capture"],
      {
        io,
        configFile,
        env: {},
        spawnCommand: async (command, args, options) => {
          if (args.includes("test") && options.env.GROW_LOCAL_CAPTURE_URL) {
            await fetch(`${options.env.GROW_LOCAL_CAPTURE_URL}/v1/collect`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                sent_at: new Date().toISOString(),
                batch: postEvents.map((name, index) => ({
                  event_id: `e${index}`,
                  type: "track",
                  event: name,
                  timestamp: new Date().toISOString(),
                  anonymous_id: "a1",
                })),
              }),
            });
          }
          return { code: 0 };
        },
      },
    );
    return { code, body: JSON.parse(io.out.join("")) };
  };

  const verified = await runCase(["opened_app", "saw_answer"]);
  assert.equal(verified.code, 0);
  assert.equal(verified.body.runtime.status, "verified");
  assert.deepEqual(verified.body.runtime.capturedEvents.sort(), ["opened_app", "saw_answer"]);
  assert.match(verified.body.runtime.listenerUrl, /^http:\/\/127\.0\.0\.1:\d+$/);

  const partial = await runCase(["opened_app"]);
  assert.equal(partial.code, 0);
  assert.equal(partial.body.runtime.status, "partial");
  assert.deepEqual(partial.body.runtime.missing, ["saw_answer"]);

  const unverified = await runCase([]);
  assert.equal(unverified.code, 0);
  assert.equal(unverified.body.runtime.status, "unverified");
  assert.match(unverified.body.runtime.reason, /No runtime event was captured/);
});

test("init --apply runs an explicit bounded fallback task when deterministic edits cannot express it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-v3-fallback-"));
  const configFile = path.join(root, "grow.json");
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  write(root, "package.json", JSON.stringify({ name: "app" }));
  write(
    root,
    "src/auth.ts",
    [
      "export function login() {",
      "  resetAuthRace();",
      "  trackEvent('auth_login_completed', { surface: 'auth' });",
      "}",
      "",
    ].join("\n"),
  );
  const inventory = buildExistingInventory({
    filesScanned: 1,
    routes: ["/auth"],
    surfaces: [],
    existingCalls: [
      { name: "auth_login_completed", file: "src/auth.ts", line: 3, kind: "trackEvent" },
    ],
  });
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/chat": [["/", "/chat"]] } }] },
    existingInventory: inventory,
    existingEventNames: inventory.eventNames,
    planVersion: 3,
    critic: { score: 9, passed: true, findings: [] },
    model: {
      summary: "Add a login start event via a bounded fallback task.",
      events: [
        event("auth_login_started", "/auth", "Login starts.", { origin: "new" }),
        event("auth_login_completed", "/auth", "Login completes.", { origin: "existing" }),
      ],
      funnels: [funnel("activation", "auth_login_started", "auth_login_completed")],
      funnelGaps: [
        { bucket: "acquisition", reason: "No separate entry event." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "insert_only",
        edits: [],
        fallbackTasks: [
          {
            id: "auth-start-fallback",
            prompt:
              "Add trackEvent('auth_login_started', { surface: 'auth' }) after resetAuthRace() in src/auth.ts.",
            files: ["src/auth.ts"],
            event: "auth_login_started",
            maxAttempts: 2,
          },
        ],
      },
    },
  });
  writePlan(root, plan);
  write(
    root,
    ".helix/grow-checkpoint.json",
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan"],
          journeyDocument: { projects: [{ framework: "next", ends: {} }] },
          journeyBrief: "Saved journey map",
        },
      ],
    }),
  );
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const gateway = {
    run_id: "run_fallback",
    token: "hx_run_fallback",
    base_url: "http://localhost:8000/grow/proxy/v1",
    model: "anthropic/claude-sonnet-4-6",
    api_key_env: "ANTHROPIC_API_KEY",
    clear_env: [],
    opencode: {
      anthropic: {
        settings: {
          baseURL: "http://localhost:8000/grow/proxy/v1",
          apiKey: "{env:ANTHROPIC_API_KEY}",
        },
      },
    },
  };
  const calls = [];
  const opencodePrompts = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith("/auth/me")) {
      return json({
        user: { id: "u1", email: "a@b.c" },
        organizations: [
          {
            id: "o1",
            name: "Nitro",
            plan_tier: "free",
            projects: [
              { id: "proj_1", name: "Nitro Stack", status: "active", product_dna_complete: true },
            ],
          },
        ],
      });
    }
    if (href.endsWith("/journeys")) return json({ id: "j1" }, 201);
    if (href.endsWith("/grow/funnels")) return json({ saved: [] }, 201);
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "s1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token")) return json(gateway);
    if (href.endsWith("/grow/gateway-token/run_fallback/expire")) return json({ run_id: "run_fallback" });
    return new Response("not found", { status: 404 });
  };
  let opencodeAttempts = 0;
  const io = { out: [], err: [], stdout(t) { this.out.push(t); }, stderr(t) { this.err.push(t); } };
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--apply"], {
    io,
    configFile,
    env: { PATH: "/usr/bin" },
    fetchImpl,
    lookupBin: async (name) =>
      ["opencode", "npm"].includes(name) ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "npm") return { code: 0 };
      if (command === "opencode") {
        opencodeAttempts += 1;
        opencodePrompts.push(String(args.at(-1)));
        if (opencodeAttempts === 1) return { code: 1, stderr: "transient failure" };
        const file = path.join(options.cwd, "src/auth.ts");
        const source = fs.readFileSync(file, "utf8");
        fs.writeFileSync(
          file,
          source.replace(
            "  resetAuthRace();",
            "  resetAuthRace();\n  trackEvent('auth_login_started', { surface: 'auth' });",
          ),
        );
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: async () => "yes",
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(opencodeAttempts, 2);
  assert.equal(opencodePrompts.some((prompt) => /Only edit these files: src\/auth\.ts/.test(prompt)), true);
  assert.equal(opencodePrompts.some((prompt) => /auth_login_started/.test(prompt)), true);
  assert.ok(calls.some((href) => href.endsWith("/grow/gateway-token")));
  assert.ok(calls.some((href) => href.endsWith("/expire")));
  assert.match(fs.readFileSync(path.join(root, "src/auth.ts"), "utf8"), /auth_login_started/);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  const runRecord = checkpoint.runs.find((item) => item.projectId === "proj_1");
  assert.deepEqual(runRecord.appliedFallbacks, ["auth-start-fallback"]);
  assert.equal(runRecord.completed.includes("track"), true);
});

test("init --apply runs deterministic edits and engine sync without an OpenCode track run", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-v3-apply-"));
  const configFile = path.join(root, "grow.json");
  fs.writeFileSync(
    configFile,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  write(
    root,
    "package.json",
    JSON.stringify({
      name: "app",
      dependencies: { "posthog-js": "^1.335.2" },
    }),
  );
  write(
    root,
    "src/analytics.ts",
    "import posthog from 'posthog-js';\nexport function trackOld() {\n  posthog.capture('old_event');\n}\n",
  );
  write(
    root,
    "src/auth.ts",
    [
      "export function login() {",
      "  resetAuthRace();",
      "  trackEvent('auth_login_completed', { surface: 'auth' });",
      "}",
      "",
    ].join("\n"),
  );
  const plan = completePlan({
    mode: "migrate",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [{ framework: "next", ends: { "/chat": [["/", "/chat"]] } }] },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
    existingInventory: buildExistingInventory({
      filesScanned: 2,
      routes: ["/", "/chat"],
      surfaces: [],
      existingCalls: [
        { name: "old_event", file: "src/analytics.ts", line: 3, kind: "capture" },
        { name: "auth_login_completed", file: "src/auth.ts", line: 3, kind: "trackEvent" },
      ],
    }),
    existingEventNames: ["old_event", "auth_login_completed"],
    planVersion: 3,
    critic: { score: 9, passed: true, findings: [] },
    model: {
      summary: "Migrate PostHog and add the missing login start event.",
      events: [
        event("auth_login_started", "/auth", "Login starts.", { origin: "new" }),
        event("auth_login_completed", "/auth", "Login completes.", { origin: "existing" }),
      ],
      funnels: [funnel("activation", "auth_login_started", "auth_login_completed")],
      funnelGaps: [
        { bucket: "acquisition", reason: "The acquisition funnel has no separate entry event." },
        { bucket: "monetization", reason: "No revenue event exists in the repository." },
      ],
      migration: {
        providers: ["posthog"],
        notes: ["Replace posthog.capture with cauldron.track."],
        gaps: [],
        eventMap: [
          { from: "old_event", to: "old_event" },
          { from: "auth_login_completed", to: "auth_login_completed" },
        ],
      },
      implementation: {
        strategy: "migrate_and_insert",
        edits: [
          {
            id: "sdk-import",
            file: "src/analytics.ts",
            lineHint: 1,
            anchor: "import posthog from 'posthog-js';",
            op: "replace",
            text: "import { createClient } from 'helix-cauldron';",
            kind: "sdk_wire",
          },
          {
            id: "migrate-old-event",
            file: "src/analytics.ts",
            lineHint: 3,
            anchor: "posthog.capture('old_event')",
            op: "replace",
            text: "cauldron.track('old_event')",
            kind: "migration",
          },
          {
            id: "auth-login-started",
            event: "auth_login_started",
            file: "src/auth.ts",
            lineHint: 2,
            anchor: "resetAuthRace();",
            op: "insert_after",
            text: "trackEvent('auth_login_started', { surface: 'auth' });",
            kind: "new_event",
          },
          {
            id: "package-remove-posthog",
            file: "package.json",
            lineHint: 4,
            anchor: '    "posthog-js": "^1.335.2",',
            op: "remove",
            text: "",
            kind: "config",
          },
        ],
      },
    },
  });
  assert.equal(
    plan.implementation.edits.some((edit) => edit.file === "package.json"),
    false,
  );
  // Simulate a previously uploaded plan that still carries a package.json edit.
  plan.implementation.edits.push({
    id: "package-remove-posthog",
    file: "package.json",
    lineHint: 4,
    anchor: '    "posthog-js": "^1.335.2",',
    op: "remove",
    text: "",
    kind: "config",
  });
  writePlan(root, plan);
  write(
    root,
    ".helix/grow-checkpoint.json",
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan"],
          journeyDocument: { projects: [{ framework: "next", ends: {} }] },
          journeyBrief: "Saved journey map",
        },
      ],
    }),
  );

  const calls = [];
  const spawned = [];
  const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith("/auth/me")) {
      return json({
        user: { id: "u1", email: "a@b.c" },
        organizations: [
          {
            id: "o1",
            name: "Nitro",
            plan_tier: "free",
            projects: [
              { id: "proj_1", name: "Nitro Stack", status: "active", product_dna_complete: true },
            ],
          },
        ],
      });
    }
    if (href.endsWith("/journeys")) return json({ id: "j1" }, 201);
    if (href.endsWith("/grow/funnels")) return json({ saved: [] }, 201);
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "s1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx", ingest_url: "http://ingest.test" });
    }
    if (href.includes("/grow/gateway-token")) {
      return new Response("should not mint a track token", { status: 500 });
    }
    return new Response("not found", { status: 404 });
  };
  const io = {
    out: [],
    err: [],
    stdout(text) {
      this.out.push(text);
    },
    stderr(text) {
      this.err.push(text);
    },
  };
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--apply"], {
    io,
    configFile,
    env: { PATH: "/usr/bin" },
    fetchImpl,
    lookupBin: async (name) =>
      ["opencode", "npm"].includes(name) ? `/usr/bin/${name}` : null,
    spawnCommand: async (command) => {
      spawned.push(command);
      return { code: 0 };
    },
    prompt: async () => "yes",
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(spawned.includes("opencode"), false);
  assert.equal(spawned.includes("npm"), true);
  const authSource = fs.readFileSync(path.join(root, "src/auth.ts"), "utf8");
  assert.match(authSource, /resetAuthRace\(\);\n  trackEvent\('auth_login_started', \{ surface: 'auth' \}\);/);
  const analyticsSource = fs.readFileSync(path.join(root, "src/analytics.ts"), "utf8");
  assert.match(analyticsSource, /cauldron\.track\('old_event'\)/);
  assert.equal(analyticsSource.includes("posthog.capture('old_event')"), false);
  assert.ok(calls.some((href) => href.endsWith("/journeys")));
  assert.ok(calls.some((href) => href.endsWith("/grow/funnels")));
  assert.ok(calls.some((href) => href.endsWith("/cauldron/keys")));
  assert.equal(calls.some((href) => href.includes("/grow/gateway-token")), false);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  const runRecord = checkpoint.runs.find((item) => item.projectId === "proj_1");
  assert.ok(runRecord.completed.includes("track"));
  assert.deepEqual(runRecord.appliedEdits.sort(), [
    "auth-login-started",
    "migrate-old-event",
    "sdk-import",
  ]);
  assert.equal(runRecord.trackedEvents.includes("auth_login_started"), true);
  assert.equal(runRecord.validatedEvents.includes("auth_login_completed"), true);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["posthog-js"], undefined);
  assert.ok(pkg.dependencies["helix-cauldron"]);
});

test("v3 plan accepts a hinted $pageview existing event even when the scan missed it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-pageview-hint-"));
  write(
    root,
    "src/TrackPageViewEffect.tsx",
    "eventTracker(AnalyticsType['PAGEVIEW'], { properties: {} });\n",
  );
  const plan = completePlan({
    mode: "instrument",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Twenty",
    answers: {},
    journey: {},
    existingInventory: buildExistingInventory({
      filesScanned: 1,
      routes: [],
      surfaces: [],
      existingCalls: [],
    }),
    existingEventNames: [],
    planVersion: 3,
    critic: { score: 9, passed: true, findings: [] },
    model: {
      summary: "Track signup and reuse the existing pageview event.",
      events: [
        event("$pageview", "/", "Pageview already tracked by the app.", {
          origin: "existing",
          hints: [
            {
              file: "src/TrackPageViewEffect.tsx",
              line: 1,
              surface: "pageview",
            },
          ],
        }),
        event("signup_completed", "/signup", "Signup finishes.", { origin: "new" }),
      ],
      funnels: [funnel("acquisition", "$pageview", "signup_completed")],
      funnelGaps: [
        { bucket: "activation", reason: "No activation event." },
        { bucket: "monetization", reason: "No revenue event." },
      ],
      implementation: {
        strategy: "insert_only",
        edits: [
          {
            id: "signup-completed",
            event: "signup_completed",
            file: "src/TrackPageViewEffect.tsx",
            lineHint: 1,
            anchor: "eventTracker(AnalyticsType['PAGEVIEW'], { properties: {} });",
            op: "insert_after",
            text: "eventTracker(AnalyticsType['TRACK'], { event: 'signup_completed' });",
            kind: "new_event",
          },
        ],
        fallbackTasks: [],
      },
    },
  });
  assert.equal(plan.events.find((item) => item.name === "$pageview").origin, "existing");
  const ok = validatePlan(plan, { dir: root, existingEventNames: [] });
  assert.equal(ok.ok, true, ok.errors.join("; "));
  // Without pageview evidence the existing claim is still rejected.
  const noHint = JSON.parse(JSON.stringify(plan));
  noHint.events.find((item) => item.name === "$pageview").hints = [];
  const bad = validatePlan(noHint, { dir: root, existingEventNames: [] });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((message) => message.includes('marked existing but "$pageview"')));
});
