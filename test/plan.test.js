import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  completePlan,
  funnelUpload,
  planBrief,
  planEventNames,
  planHashForBody,
  planHashForPlan,
  planHashMatches,
  planRevisionBrief,
  readApprovedPlan,
  recommendedAhas,
  writePlan,
} from "../dist/plan.js";
import { readInstrumentation, saveInstrumentation } from "../dist/checkpoint.js";

const journey = {
  projects: [
    {
      framework: "expo-router",
      root: ".",
      ends: {
        "/chat": [["/", "/chat"], ["/login", "/chat"]],
        "/settings": [["/settings"]],
      },
    },
  ],
};

function funnel(entry, aha, bucket = "activation", label = "Core journey") {
  return {
    bucket,
    label,
    steps: [
      { event: entry, label: "Start", role: "entry" },
      { event: aha, label: "Finish", role: "aha" },
    ],
  };
}

const model = {
  summary: "The aha is seeing the chat answer, which is not the word chat.",
  ahaEnds: ["/chat"],
  events: [
    { name: "opened_app", route: "/", why: "The path starts here." },
    { name: "saw_answer", route: "/chat", why: "The user sees the answer." },
    { name: "opened_settings", route: "/settings", why: "The user changes a setting after the first success." },
    { name: "checked_health", route: "/health", why: "The user checks server health after the first deploy." },
  ],
  funnels: [
    funnel("opened_app", "saw_answer", "activation", "Signup to first answer"),
    funnel("opened_settings", "checked_health", "acquisition", "Open settings, check health"),
  ],
};

test("a free plan drafts every journey, including use after the aha moment", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "the deploy finishes" },
    journey,
    model,
  });
  assert.equal(plan.scope, "full");
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/", "/chat", "/settings", "/health", "/login"],
  );
  assert.equal(plan.events[1].name, "saw_answer");
  assert.equal(plan.events.find((event) => event.route === "/login").name, "login");
  assert.deepEqual(
    plan.funnels.map((item) => item.bucket),
    ["activation", "acquisition"],
  );
  assert.deepEqual(
    plan.funnels[1].steps.map((step) => step.event),
    ["opened_settings", "checked_health"],
  );
});

test("funnels-only uses only the events the existing instrumentation names", () => {
  const plan = completePlan({
    mode: "funnels-only",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the chat answer" },
    journey,
    model: {
      summary: "Keep PostHog.",
      ahaEnds: ["/chat"],
      events: [
        { name: "opened_app", route: "/", why: "Existing PostHog event." },
        { name: "saw_answer", route: "/chat", why: "Existing PostHog aha." },
      ],
      funnels: [funnel("opened_app", "saw_answer")],
    },
  });
  assert.equal(plan.mode, "funnels-only");
  assert.equal(plan.scopeLabel, "Existing instrumentation");
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/", "/chat"],
  );
  assert.equal(plan.migration, undefined);
});

test("a migration plan carries the provider, gap, and event mapping", () => {
  const plan = completePlan({
    mode: "migrate",
    planTier: "pro",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the chat answer" },
    journey,
    model: {
      ...model,
      migration: {
        providers: ["posthog"],
        notes: ["Replace posthog.capture with cauldron.track."],
        gaps: ["Deploy has no event today."],
        eventMap: [{ from: "posthog.capture('opened_app')", to: "cauldron.track('opened_app')" }],
      },
    },
    existing: {
      providers: [{ id: "posthog", name: "PostHog", evidence: ["package.json: posthog-js"] }],
      cauldron: false,
    },
  });
  assert.equal(plan.mode, "migrate");
  assert.equal(plan.migration.providers[0], "posthog");
  assert.deepEqual(plan.migration.gaps, ["Deploy has no event today."]);
  assert.equal(plan.migration.eventMap[0].to, "cauldron.track('opened_app')");
});

test("full keeps every journey even when the model names one end", () => {
  const plan = completePlan({
    planTier: "pro",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the chat answer" },
    journey,
    model,
  });
  assert.equal(plan.scope, "full");
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/", "/chat", "/settings", "/health", "/login"],
  );
  assert.equal(plan.events.find((event) => event.route === "/settings").name, "opened_settings");
  assert.equal(plan.events.find((event) => event.route === "/login").name, "login");
});

test("a route the map missed stays on the plan", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Outline",
    answers: { aha_moment: "edits the current page" },
    journey,
    model: {
      summary: "The map only has the landing path.",
      ahaEnds: ["/chat"],
      events: [
        { name: "opened_app", route: "/", why: "The path starts here." },
        { name: "saw_answer", route: "/chat", why: "The user sees the answer." },
        { name: "edited_page", route: "/doc/:id", why: "The user edits the current page." },
      ],
      funnels: [funnel("opened_app", "edited_page")],
    },
  });
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/", "/chat", "/doc/:id", "/login", "/settings"],
  );
  assert.equal(plan.events.find((event) => event.route === "/doc/:id").why, "The user edits the current page.");
});

test("a route the map missed stays beside the mapped journeys", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Outline",
    answers: { aha_moment: "edits the current page" },
    journey,
    model: {
      summary: "Rhumb did not extract the editor.",
      ahaEnds: ["/doc/:id"],
      events: [
        { name: "edited_page", route: "/doc/:id", why: "The user edits the current page." },
        { name: "saved_page", route: "/doc/:id/save", why: "The user saves the page." },
      ],
      funnels: [funnel("edited_page", "saved_page")],
    },
  });
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/doc/:id", "/doc/:id/save", "/", "/chat", "/login", "/settings"],
  );
});

test("an empty model still fails", () => {
  assert.throws(
    () =>
      completePlan({
        planTier: "free",
        projectId: "proj_1",
        projectName: "Nitro Stack",
        answers: { aha_moment: "sees the chat answer" },
        journey: { projects: [] },
        model: { summary: "unsure", ahaEnds: ["/missing"], events: [] },
      }),
    /did not name any events/,
  );
});

test("a funnel event that is not in the plan is rejected", () => {
  assert.throws(
    () =>
      completePlan({
        planTier: "free",
        projectId: "proj_1",
        projectName: "Nitro Stack",
        answers: {},
        journey,
        model: {
          events: model.events,
          funnels: [funnel("opened_app", "not_in_the_plan")],
        },
      }),
    /not in the plan/,
  );
});

test("an empty funnel list is rejected", () => {
  assert.throws(
    () =>
      completePlan({
        planTier: "free",
        projectId: "proj_1",
        projectName: "Nitro Stack",
        answers: {},
        journey,
        model: { events: model.events, funnels: [] },
      }),
    /did not name any funnels/,
  );
});

test("a retention funnel is rejected because funnels bucket three ways", () => {
  assert.throws(
    () =>
      completePlan({
        planTier: "free",
        projectId: "proj_1",
        projectName: "Nitro Stack",
        answers: {},
        journey,
        model: { events: model.events, funnels: [funnel("opened_app", "saw_answer", "retention")] },
      }),
    /unknown funnel bucket: retention/,
  );
});

test("the funnel upload carries every event and the activation ahas", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the chat answer" },
    journey,
    model,
  });
  const upload = funnelUpload(plan);
  assert.equal(upload.source, "init");
  assert.deepEqual(
    upload.events,
    plan.events.map((event) => event.name),
  );
  assert.ok(upload.events.includes("saw_answer"));
  assert.ok(upload.events.includes("checked_health"));
  assert.deepEqual(upload.recommended_ahas, ["saw_answer"]);
  assert.equal(upload.funnels.length, plan.funnels.length);
  assert.deepEqual(
    upload.funnels.map((funnel) => funnel.bucket),
    ["activation", "acquisition"],
  );
});

test("the funnel upload dedupes event names and ahas in plan order", () => {
  const plan = {
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Two activation funnels end on the same value event.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/", why: "Start." },
      { name: "opened_app", route: "/again", journey: "/again", why: "Start again." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "The aha." },
      { name: "checked_health", route: "/health", journey: "/health", why: "Post-signup value." },
    ],
    funnels: [
      funnel("opened_app", "saw_answer", "activation", "Open to answer"),
      funnel("opened_app", "saw_answer", "activation", "Open again to answer"),
      funnel("opened_app", "checked_health", "acquisition", "Check health"),
    ],
  };
  assert.deepEqual(planEventNames(plan), ["opened_app", "saw_answer", "checked_health"]);
  assert.deepEqual(recommendedAhas(plan), ["saw_answer"]);
  const upload = funnelUpload(plan);
  assert.deepEqual(upload.events, ["opened_app", "saw_answer", "checked_health"]);
  assert.deepEqual(upload.recommended_ahas, ["saw_answer"]);
  assert.equal(upload.funnels.length, 3);
});

test("recommended ahas are empty without an activation funnel", () => {
  const upload = funnelUpload({
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Acquisition only.",
    answers: {},
    events: [
      { name: "opened_settings", route: "/settings", journey: "/settings", why: "Setup." },
      { name: "checked_health", route: "/health", journey: "/health", why: "Post-signup value." },
    ],
    funnels: [funnel("opened_settings", "checked_health", "acquisition", "Check health")],
  });
  assert.deepEqual(upload.recommended_ahas, []);
  assert.deepEqual(upload.events, ["opened_settings", "checked_health"]);
});

test("the plan prompt asks for every journey and a funnel bucket", () => {
  const prompt = planBrief({
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
  });
  assert.match(prompt, /will not match a route letter for letter/);
  assert.match(prompt, /Scope is full instrumentation/);
  assert.match(prompt, /every journey in the map/);
  assert.match(prompt, /map missed/);
  assert.match(prompt, /Identify the value events first/);
  assert.match(prompt, /Do not add a funnel for recurrence/);
  assert.match(prompt, /Never emit a one-step funnel/);
  assert.doesNotMatch(prompt, /retention/);
});

test("the plan prompt asks for attempt, success and failure outcomes on every failing surface", () => {
  const prompt = planBrief({
    mode: "instrument",
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
  });
  assert.match(prompt, /every user action or surface that can fail/);
  assert.match(prompt, /matched attempt event/);
  assert.match(prompt, /terminal failure event/);
  assert.match(prompt, /upload_started and upload_failed/);
  assert.match(prompt, /catch blocks/);
  assert.match(prompt, /retry exhaustion/);
  assert.match(prompt, /not funnel steps/);
  assert.match(prompt, /action_id or request_id/);
});

test("funnels-only plan prompt does not invent failure events", () => {
  const prompt = planBrief({
    mode: "funnels-only",
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: ["posthog.capture"] }], cauldron: false },
  });
  assert.match(prompt, /Do not invent new failure or attempt events/);
  assert.doesNotMatch(prompt, /upload_started and upload_failed/);
});

test("a one-step funnel is dropped instead of failing the whole plan", () => {
  const oneStep = {
    bucket: "acquisition",
    label: "New User Signup",
    steps: [{ event: "opened_app", label: "Start", role: "entry" }],
  };
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: {},
    journey,
    model: { ...model, funnels: [model.funnels[0], oneStep] },
  });
  assert.equal(plan.funnels.length, 1);
  assert.equal(plan.funnels[0].bucket, "activation");
  assert.match(plan.warnings[0], /acquisition:New User Signup/);
});

test("a plan with only one-step funnels is rejected with the real reason", () => {
  const oneStep = {
    bucket: "acquisition",
    label: "New User Signup",
    steps: [{ event: "opened_app", label: "Start", role: "entry" }],
  };
  assert.throws(
    () =>
      completePlan({
        planTier: "free",
        projectId: "proj_1",
        projectName: "Nitro Stack",
        answers: {},
        journey,
        model: { ...model, funnels: [oneStep] },
      }),
    /did not name any valid funnels/,
  );
});

test("completePlan preserves optional event fields and plan metadata", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "the deploy finishes" },
    journey,
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      why: "No existing instrumentation.",
      ruleId: "instrument-new",
    },
    critic: { score: 9, passed: true, findings: [] },
    model: {
      summary: "The aha is seeing the chat answer.",
      ahaEnds: ["/chat"],
      events: [
        {
          name: "opened_app",
          route: "/",
          why: "The path starts here.",
          outcome: "attempt",
          hints: [{ file: "src/app/page.tsx", line: 4, surface: "home" }],
          evidence: "trackEvent('opened_app')",
        },
        {
          name: "saw_answer",
          route: "/chat",
          why: "The user sees the answer.",
          outcome: "success",
          hints: [{ file: "src/app/chat/page.tsx", line: 12 }],
        },
      ],
      funnels: [funnel("opened_app", "saw_answer")],
    },
  });

  assert.equal(plan.planVersion, 2);
  assert.deepEqual(plan.policy, { name: "default", version: 1 });
  assert.equal(plan.route.playbook, "instrumentation");
  assert.equal(plan.route.ruleId, "instrument-new");
  assert.deepEqual(plan.critic, { score: 9, passed: true, findings: [] });
  const opened = plan.events.find((event) => event.name === "opened_app");
  assert.equal(opened.outcome, "attempt");
  assert.deepEqual(opened.hints, [{ file: "src/app/page.tsx", line: 4, surface: "home" }]);
  assert.equal(opened.evidence, "trackEvent('opened_app')");
  const answer = plan.events.find((event) => event.name === "saw_answer");
  assert.equal(answer.outcome, "success");
  assert.deepEqual(answer.hints, [{ file: "src/app/chat/page.tsx", line: 12 }]);
});

test("writePlan and readApprovedPlan preserve optional event fields and metadata", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-"));
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "the deploy finishes" },
    journey,
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      vagueness: "low",
      why: "No existing instrumentation.",
      ruleId: "instrument-new",
    },
    critic: { score: 8, passed: true, findings: ["Check hint provenance."] },
    model: {
      summary: "The aha is seeing the chat answer.",
      ahaEnds: ["/chat"],
      events: [
        {
          name: "opened_app",
          route: "/",
          why: "The path starts here.",
          outcome: "neutral",
          hints: [{ file: "src/app/page.tsx", surface: "home" }],
          evidence: "root route",
        },
        {
          name: "saw_answer",
          route: "/chat",
          why: "The user sees the answer.",
          hints: [{ file: "src/app/chat/page.tsx", line: 12 }],
        },
      ],
      funnels: [funnel("opened_app", "saw_answer")],
    },
  });

  const file = writePlan(dir, plan);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.planVersion, 2);
  assert.equal(raw.policy.name, "default");
  assert.equal(raw.route.playbook, "instrumentation");
  assert.equal(raw.critic.score, 8);

  const approved = readApprovedPlan(dir);
  assert.ok(approved);
  assert.equal(approved.planVersion, 2);
  assert.deepEqual(approved.policy, { name: "default", version: 1 });
  assert.deepEqual(approved.route, {
    signals: { sourceReadable: true, hasExistingInstrumentation: false },
    playbook: "instrumentation",
    vagueness: "low",
    why: "No existing instrumentation.",
    ruleId: "instrument-new",
  });
  assert.deepEqual(approved.critic, {
    score: 8,
    passed: true,
    findings: ["Check hint provenance."],
  });
  const opened = approved.events.find((event) => event.name === "opened_app");
  assert.equal(opened.outcome, "neutral");
  assert.deepEqual(opened.hints, [{ file: "src/app/page.tsx", surface: "home" }]);
  assert.equal(opened.evidence, "root route");
});

test("readApprovedPlan stays backward compatible with older plan files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-old-"));
  fs.mkdirSync(path.join(dir, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Old plan.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "Start." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
      ],
      funnels: [funnel("opened_app", "saw_answer")],
    }),
  );
  const approved = readApprovedPlan(dir);
  assert.ok(approved);
  assert.equal(approved.planVersion, undefined);
  assert.equal(approved.policy, undefined);
  assert.equal(approved.route, undefined);
  assert.equal(approved.critic, undefined);
  assert.deepEqual(
    approved.events.map((event) => event.name),
    ["opened_app", "saw_answer"],
  );
  assert.equal("outcome" in approved.events[0], false);
});

test("planBrief appends repository evidence and the selected playbook", () => {
  const prompt = planBrief({
    mode: "instrument",
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
    playbook: "Instrumentation",
    evidence: {
      filesScanned: 2,
      existingCalls: [{ name: "upload_started", file: "src/upload.ts", line: 4, kind: "track" }],
      routes: ["/", "/dashboard"],
      surfaces: [{ kind: "catch", file: "src/upload.ts", line: 9, hint: "catch (error) {" }],
    },
  });
  assert.match(prompt, /Selected playbook: Instrumentation\. Follow this playbook's scope and rules exactly\./);
  assert.match(prompt, /Repository evidence \(deterministic scan\)/);
  assert.match(prompt, /Files scanned: 2/);
  assert.match(prompt, /Routes: \/, \/dashboard/);
  assert.match(prompt, /src\/upload\.ts:4 track upload_started/);
  assert.match(prompt, /src\/upload\.ts:9 catch: catch \(error\) \{/);

  const textPrompt = planBrief({
    mode: "instrument",
    scope: "full",
    answers: {},
    journey: "Map.",
    planFile: ".helix/grow-plan.json",
    evidence: "Files scanned: 1\nRoutes: /home",
  });
  assert.match(textPrompt, /Repository evidence \(deterministic scan\)\nFiles scanned: 1\nRoutes: \/home/);
  assert.doesNotMatch(textPrompt, /Selected playbook:/);
});


test("planRevisionBrief lists the concrete errors and asks for the full JSON plan again", () => {
  const prompt = planRevisionBrief({
    mode: "instrument",
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
    evidence: "Files scanned: 1\nRoutes: /chat",
    playbook: "Instrumentation",
    errors: [
      "plan.summary must be a non-empty string.",
      "funnels[0] is a one-step funnel; funnels need at least two steps.",
    ],
    previous: '{"summary":""}',
    revision: 1,
    maxRevisions: 1,
  });
  assert.match(prompt, /Selected playbook: Instrumentation/);
  assert.match(prompt, /Repository evidence \(deterministic scan\)/);
  assert.match(prompt, /Revision pass 1 of 1/);
  assert.match(prompt, /plan\.summary must be a non-empty string\./);
  assert.match(prompt, /funnels\[0\] is a one-step funnel/);
  assert.match(prompt, /Previous plan:/);
  assert.match(prompt, /Write the full corrected JSON plan to \.helix\/grow-plan\.json/);
  assert.match(prompt, /Write only \.helix\/grow-plan\.json/);
});

test("planBrief avoids a fixed event quota and points at complete evidence", () => {
  const prompt = planBrief({
    mode: "instrument",
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
    evidence: {
      filesScanned: 938,
      existingCalls: [{ name: "upload_started", file: "src/upload.ts", line: 4, kind: "track" }],
      routes: ["/", "/chat"],
      surfaces: [{ kind: "catch", file: "src/upload.ts", line: 9, hint: "catch (error) {" }],
    },
    evidenceFile: ".helix/grow-evidence.md",
    requiredConcepts: [
      {
        concept: "visit",
        name: "Visit",
        description: "A visit.",
        synonyms: ["visit", "pageview", "landing_visits"],
      },
    ],
  });
  assert.doesNotMatch(prompt, /40–100|40-100|typically 40/);
  assert.match(prompt, /there is no fixed event quota/);
  assert.match(prompt, /Complete deterministic evidence is saved at \.helix\/grow-evidence\.md/);
  assert.match(prompt, /Do not re-read your plan/);
  assert.match(prompt, /do not emit a separate failure event for every catch block/);
  assert.match(prompt, /Prefer these relevant canonical concept ids: visit, activation/);
  assert.match(prompt, /consult the full canonical concept list in \.helix\/grow-evidence\.md/);
  assert.doesNotMatch(prompt, /"synonyms"/);
  assert.doesNotMatch(prompt, /abandoned_carts_messaged/);
  assert.doesNotMatch(prompt, /src\/upload\.ts:9 catch/);
});

test("planBrief reconciles outcome tracking with focused core journeys", () => {
  const prompt = planBrief({
    mode: "migrate",
    scope: "full",
    answers: {},
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: ["posthog.capture"] }], cauldron: false },
  });
  assert.match(prompt, /Plan outcome and error tracking for every user action or surface that can fail within the focused core journeys/);
  assert.match(prompt, /at most one terminal failure event per distinct error outcome/);
  assert.match(prompt, /The events array is the core-journey plan, not an inventory of every existing call/);
});

test("planBrief asks for optional event outcome and source hints", () => {
  const prompt = planBrief({
    mode: "instrument",
    scope: "full",
    answers: {},
    journey: "Map.",
    planFile: ".helix/grow-plan.json",
  });
  assert.match(prompt, /"outcome":"success"/);
  assert.match(prompt, /"hints":\[\{"file":"src\/path\.ts","line":12/);
  assert.match(prompt, /optional "outcome" \(attempt, success, failure, or neutral\)/);
  assert.match(prompt, /grounded in the deterministic repository evidence/);
});

test("writePlan stores a deterministic planHash and readApprovedPlan preserves it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-hash-"));
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the chat answer" },
    journey,
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      ruleId: "instrument-new",
    },
    critic: { score: 9, passed: true, findings: [] },
    model,
  });
  const file = writePlan(dir, plan);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.match(raw.planHash, /^[0-9a-f]{64}$/);
  assert.equal(plan.planHash, raw.planHash);
  assert.equal(planHashForPlan(plan), raw.planHash);
  assert.equal(planHashForBody(raw), raw.planHash);

  const approved = readApprovedPlan(dir);
  assert.ok(approved);
  assert.equal(approved.planHash, raw.planHash);
  assert.equal(planHashMatches(approved), true);
  assert.equal(planHashForPlan(approved), raw.planHash);

  const tampers = [
    (body) => { body.mode = "migrate"; },
    (body) => { body.events[0].why = "Changed after approval."; },
    (body) => { body.funnels[0].label = "Changed funnel"; },
    (body) => { body.projectId = "proj_9"; },
    (body) => { body.policy.name = "overlay"; },
    (body) => { body.route.playbook = "discovery"; },
    (body) => { body.critic.passed = false; },
    (body) => { body.approved = false; },
  ];
  for (const tamper of tampers) {
    const copy = JSON.parse(fs.readFileSync(file, "utf8"));
    tamper(copy);
    assert.notEqual(planHashForBody(copy), raw.planHash);
  }
  const eventTampered = JSON.parse(fs.readFileSync(file, "utf8"));
  eventTampered.events[0].why = "Changed after approval.";
  fs.writeFileSync(file, JSON.stringify(eventTampered));
  const reread = readApprovedPlan(dir);
  assert.equal(reread.planHash, raw.planHash);
  assert.equal(planHashMatches(reread), false);
  const criticTampered = JSON.parse(fs.readFileSync(file, "utf8"));
  criticTampered.events[0].why = plan.events[0].why;
  criticTampered.critic.passed = false;
  fs.writeFileSync(file, JSON.stringify(criticTampered));
  assert.equal(planHashMatches(readApprovedPlan(dir)), false);
});

test("checkpoint saves and returns the planHash and preserves it across later saves", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-checkpoint-hash-"));
  const savedJourney = { document: journey, brief: "Saved map" };
  saveInstrumentation(dir, {
    projectId: "proj_1",
    completed: ["plan"],
    journey: savedJourney,
    trackedEvents: [],
    planHash: "abc123",
  });
  assert.equal(readInstrumentation(dir, "proj_1").planHash, "abc123");
  saveInstrumentation(dir, {
    projectId: "proj_1",
    completed: ["plan", "journey", "funnels"],
    journey: savedJourney,
    trackedEvents: ["opened_app"],
  });
  const stored = readInstrumentation(dir, "proj_1");
  assert.equal(stored.planHash, "abc123");
  assert.deepEqual(stored.completed, ["plan", "journey", "funnels"]);
});

test("completePlan preserves semantic concepts, entity types, property concepts and identity links", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_semantic",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the deploy succeed" },
    journey: { projects: [{ framework: "next", root: ".", ends: { "/signup": [["/", "/signup"]] } }] },
    model: {
      summary: "Instrument signup, deploy and billing with semantic concepts.",
      ahaEnds: ["/signup"],
      events: [
        {
          name: "landing_viewed",
          route: "/",
          why: "Visitor lands on the product.",
          outcome: "neutral",
          concept: "visit",
          entityType: "visitor",
        },
        {
          name: "signed_up",
          route: "/signup",
          why: "User signs up.",
          outcome: "success",
          concept: "signup",
          entityType: "user",
        },
        {
          name: "invoice_paid",
          route: "/billing",
          why: "User pays an invoice.",
          outcome: "success",
          concept: "purchase",
          entityType: "user",
        },
        {
          name: "health_check",
          route: "/health",
          why: "User checks health.",
          outcome: "neutral",
        },
      ],
      funnels: [
        {
          bucket: "activation",
          label: "Landing to signup",
          steps: [
            { event: "landing_viewed", label: "Landing", role: "entry", concept: "visit" },
            { event: "signed_up", label: "Sign up", role: "aha", concept: "signup" },
          ],
        },
      ],
      propertyConcepts: [
        { event: "invoice_paid", property: "amount", concept: "revenue", unit: "USD" },
      ],
      identityMap: [
        {
          entityType: "user",
          sourceField: "person_id",
          targetField: "entity_id",
          notes: "canonical ClickHouse person_id",
        },
      ],
    },
  });

  const landing = plan.events.find((event) => event.name === "landing_viewed");
  assert.equal(landing.concept, "visit");
  assert.equal(landing.entityType, "visitor");
  assert.equal(plan.events.find((event) => event.name === "health_check").concept, undefined);
  assert.equal(plan.funnels[0].steps[0].concept, "visit");
  assert.equal(plan.funnels[0].steps[1].concept, "signup");
  assert.deepEqual(plan.propertyConcepts, [
    { event: "invoice_paid", property: "amount", concept: "revenue", unit: "USD" },
  ]);
  assert.deepEqual(plan.identityMap, [
    {
      entityType: "user",
      sourceField: "person_id",
      targetField: "entity_id",
      notes: "canonical ClickHouse person_id",
    },
  ]);

  const upload = funnelUpload(plan);
  assert.deepEqual(upload.events, [
    { event: "landing_viewed", concept: "visit", entity_type: "visitor" },
    { event: "signed_up", concept: "signup", entity_type: "user" },
    { event: "invoice_paid", concept: "purchase", entity_type: "user" },
    "health_check",
  ]);
  assert.equal(upload.funnels[0].steps[0].concept, "visit");
  assert.deepEqual(upload.properties, [
    { event: "invoice_paid", property: "amount", concept: "revenue", unit: "USD" },
  ]);
  assert.deepEqual(upload.identity_map, [
    {
      entity_type: "user",
      source_field: "person_id",
      target_field: "entity_id",
      notes: "canonical ClickHouse person_id",
    },
  ]);
});

test("legacy funnel upload payload never adds semantic keys", () => {
  const upload = funnelUpload({
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Legacy plan.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/", why: "Start." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
    ],
    funnels: [funnel("opened_app", "saw_answer")],
  });
  assert.deepEqual(upload.events, ["opened_app", "saw_answer"]);
  assert.equal("properties" in upload, false);
  assert.equal("identity_map" in upload, false);
  assert.equal("concept" in upload.funnels[0].steps[0], false);
  assert.deepEqual(upload.funnels[0].steps, [
    { event: "opened_app", label: "Start", role: "entry" },
    { event: "saw_answer", label: "Finish", role: "aha" },
  ]);
});

test("legacy approved plan hash remains valid after semantic fields are added", () => {
  const body = {
    approved: true,
    mode: "instrument",
    scope: "full",
    planTier: "free",
    projectId: "proj_legacy",
    projectName: "Legacy",
    summary: "Legacy instrumentation plan for the core chat journey.",
    events: [
      { name: "opened_app", route: "/", journey: "/ -> /chat", why: "Start." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
    ],
    funnels: [
      {
        bucket: "activation",
        label: "Open to answer",
        steps: [
          { event: "opened_app", label: "Start", role: "entry" },
          { event: "saw_answer", label: "Finish", role: "aha" },
        ],
      },
    ],
    planVersion: 2,
  };
  const legacyHash = "664781a3ca05601996aa573f5ed3905757f80907dc8b5898502d079c8d2b475c";
  assert.equal(planHashForBody(body), legacyHash);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-legacy-hash-"));
  fs.mkdirSync(path.join(dir, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".helix/grow-plan.json"),
    JSON.stringify({ ...body, planHash: legacyHash }),
  );
  const approved = readApprovedPlan(dir);
  assert.ok(approved);
  assert.equal(approved.planHash, legacyHash);
  assert.equal(planHashForPlan(approved), legacyHash);
  assert.equal(planHashMatches(approved), true);
  assert.equal("concept" in approved.events[0], false);
  assert.equal("entityType" in approved.events[0], false);
  assert.equal("propertyConcepts" in approved, false);
  assert.equal("identityMap" in approved, false);
});

test("completePlan drops malformed optional identity links instead of failing the plan", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_semantic",
    projectName: "Nitro Stack",
    answers: { aha_moment: "signs up" },
    journey: { projects: [{ framework: "next", root: ".", ends: { "/signup": [["/", "/signup"]] } }] },
    model: {
      summary: "Semantic plan with a prose identity field.",
      ahaEnds: ["/signup"],
      events: [
        { name: "opened_app", route: "/", why: "Start.", concept: "visit", entityType: "visitor" },
        { name: "signed_up", route: "/signup", why: "Sign up.", concept: "signup", entityType: "user" },
      ],
      funnels: [
        {
          bucket: "activation",
          label: "Open to signup",
          steps: [
            { event: "opened_app", label: "Open", role: "entry", concept: "visit" },
            { event: "signed_up", label: "Sign up", role: "aha", concept: "signup" },
          ],
        },
      ],
      identityMap: [
        {
          entityType: "user",
          sourceField: "NitroCloud user id (nitrocloud_user.id, passed to identifyUser as distinct id)",
        },
        { entityType: "user", sourceField: "person_id" },
        { entityType: "user", sourceField: "person_id", notes: "duplicate" },
        { entityType: "alien", sourceField: "alien_id" },
      ],
    },
  });
  assert.deepEqual(plan.identityMap, [{ entityType: "user", sourceField: "person_id" }]);
});

test("writePlan and readApprovedPlan preserve semantic maps and hash them", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-semantic-"));
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_semantic",
    projectName: "Nitro Stack",
    answers: { aha_moment: "signs up" },
    journey: { projects: [{ framework: "next", root: ".", ends: { "/signup": [["/", "/signup"]] } }] },
    model: {
      summary: "Semantic plan with concepts and maps.",
      ahaEnds: ["/signup"],
      events: [
        { name: "opened_app", route: "/", why: "Start.", concept: "visit", entityType: "visitor" },
        { name: "signed_up", route: "/signup", why: "Sign up.", concept: "signup", entityType: "user" },
      ],
      funnels: [
        {
          bucket: "activation",
          label: "Open to signup",
          steps: [
            { event: "opened_app", label: "Open", role: "entry", concept: "visit" },
            { event: "signed_up", label: "Sign up", role: "aha", concept: "signup" },
          ],
        },
      ],
      propertyConcepts: [{ property: "amount", concept: "revenue", unit: "USD" }],
      identityMap: [{ entityType: "user", sourceField: "person_id" }],
    },
  });
  const file = writePlan(dir, plan);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.events[0].concept, "visit");
  assert.equal(raw.events[0].entityType, "visitor");
  assert.equal(raw.funnels[0].steps[0].concept, "visit");
  assert.deepEqual(raw.propertyConcepts, [{ property: "amount", concept: "revenue", unit: "USD" }]);
  assert.deepEqual(raw.identityMap, [{ entityType: "user", sourceField: "person_id" }]);
  assert.equal(planHashForBody(raw), raw.planHash);

  const approved = readApprovedPlan(dir);
  assert.ok(approved);
  assert.equal(approved.events[0].concept, "visit");
  assert.equal(approved.events[0].entityType, "visitor");
  assert.equal(approved.funnels[0].steps[0].concept, "visit");
  assert.deepEqual(approved.propertyConcepts, raw.propertyConcepts);
  assert.deepEqual(approved.identityMap, raw.identityMap);
  assert.equal(planHashForPlan(approved), raw.planHash);
  assert.equal(planHashMatches(approved), true);

  const tampered = JSON.parse(fs.readFileSync(file, "utf8"));
  tampered.events[0].concept = "signup";
  assert.notEqual(planHashForBody(tampered), raw.planHash);
});

test("planBrief asks for canonical concepts, property concepts and identity maps", () => {
  const prompt = planBrief({
    scope: "full",
    answers: { aha_moment: "sees the deploy finish" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
  });
  assert.match(prompt, /canonical concept/);
  assert.match(prompt, /Never invent a concept id/);
  assert.match(prompt, /propertyConcepts/);
  assert.match(prompt, /identityMap/);
  assert.match(prompt, /not a description/);
  assert.match(prompt, /activation/);
  assert.match(prompt, /entityType/);
});

test("completePlan normalizes concept synonyms to canonical engine ids", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_synonym",
    projectName: "Nitro Stack",
    answers: { aha_moment: "sees the chat answer" },
    journey: { projects: [{ framework: "next", root: ".", ends: { "/chat": [["/", "/chat"]] } }] },
    model: {
      summary: "Normalize session_start to the canonical session concept.",
      ahaEnds: ["/chat"],
      events: [
        { name: "opened_app", route: "/", why: "Start.", concept: "session_start" },
        { name: "saw_answer", route: "/chat", why: "Answer.", concept: "session_end" },
      ],
      funnels: [
        {
          bucket: "activation",
          label: "Open to answer",
          steps: [
            { event: "opened_app", label: "Open", role: "entry", concept: "session_start" },
            { event: "saw_answer", label: "See", role: "aha", concept: "session" },
          ],
        },
      ],
      propertyConcepts: [
        { event: "saw_answer", property: "duration_ms", concept: "session_start" },
      ],
    },
  });
  assert.equal(plan.events[0].concept, "session");
  assert.equal(plan.events[1].concept, "session");
  assert.equal(plan.funnels[0].steps[0].concept, "session");
  assert.equal(plan.funnels[0].steps[1].concept, "session");
  assert.equal(plan.propertyConcepts[0].concept, "session");
});

test("a drifted model plan is normalized before strict validation", () => {
  const plan = completePlan({
    mode: "migrate",
    planTier: "pro",
    projectId: "proj_drift",
    projectName: "Nitro Stack",
    answers: {},
    journey: { projects: [] },
    model: {
      summary: "Migrate PostHog to Cauldron.",
      ahaEnds: ["deployment_completed"],
      events: [
        {
          name: "deployment_completed",
          description: "MCP server is live.",
          outcome: "milestone",
          concepts: ["deployment", "activation"],
          entityTypes: ["deployment", "user"],
          hints: [{ file: "components/PostHogProvider.tsx", lines: "24-27", surface: "deploy" }],
        },
        {
          name: "deployment_started",
          description: "User starts a deploy.",
          why: "Attempt before deployment_completed.",
          outcome: "attempt",
          action: "deployment",
          hints: [{ file: "components/PostHogProvider.tsx" }],
        },
      ],
      funnels: [
        {
          name: "Launch to live endpoint",
          bucket: "activation",
          steps: ["deployment_started", "deployment_completed"],
          endsWith: "deployment_completed",
        },
      ],
      migration: {
        providers: ["posthog"],
        notes: [],
        gaps: [],
        eventMap: { "posthog.capture('deployment_started')": "cauldron.track('deployment_started')" },
      },
    },
    existing: { providers: [{ id: "posthog", name: "PostHog", evidence: [] }], cauldron: false },
  });
  assert.equal(plan.events.length, 2);
  assert.equal(plan.events[0].route, "components/PostHogProvider.tsx");
  assert.equal(plan.events[0].why, "MCP server is live.");
  assert.equal(plan.events[0].concept, "activation");
  assert.equal(plan.events[0].entityType, "user");
  assert.deepEqual(plan.funnels[0].steps, [
    { event: "deployment_started", label: "deployment_started", role: "entry" },
    { event: "deployment_completed", label: "deployment_completed", role: "aha" },
  ]);
  assert.equal(plan.funnels[0].label, "Launch to live endpoint");
  assert.deepEqual(plan.migration.eventMap, [
    {
      from: "posthog.capture('deployment_started')",
      to: "cauldron.track('deployment_started')",
    },
  ]);
});
