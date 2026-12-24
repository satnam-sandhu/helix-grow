import assert from "node:assert/strict";
import test from "node:test";

import {
  codeFixImplementBrief,
  experimentImplementBrief,
  experimentPlanBrief,
  readExperimentPlan,
  renderExperimentPlan,
} from "../dist/experiment.js";

const card = {
  id: "card_1",
  intId: 4,
  experimentId: "4",
  code: "A1",
  title: "Fix the activation gate",
  status: "ready",
  bucket: "Activation",
  catalogId: "cat_1",
  hypothesis: "A clearer first step activates more teams.",
  control: "The current first step.",
  variant: "One field, then the tour.",
  metric: "workspace_created · expect up",
  metricEvent: "workspace_created",
  expect: "up",
  readout: "About 2 weeks",
  hold: null,
};

const journey = "Rhumb journey map.\n- /chat: / -> /chat";

test("the plan prompt names the card, its exposure id, and its metric event", () => {
  const prompt = experimentPlanBrief({
    card,
    journey,
    planFile: ".helix/grow-experiment-plan.json",
  });
  assert.match(prompt, /Experiment A1 \(exposure id 4\)/);
  assert.match(prompt, /Metric event: workspace_created/);
  assert.match(prompt, /Do not invent a new experiment id/);
  assert.match(prompt, /The app selects the arm/);
  assert.match(prompt, /\.helix\/grow-experiment-plan\.json/);
});

test("the implement prompt requires control and treatment and the metric event", () => {
  const prompt = experimentImplementBrief({
    card,
    plan: {
      summary: "One field before the tour.",
      venue: "/onboarding",
      exposure: "app/onboarding/page.tsx",
      metric: "app/api/workspaces/route.ts",
      change: "Replace the intro with one field.",
      files: ["app/onboarding/page.tsx"],
    },
    env: { key: "CAULDRON_KEY", host: "CAULDRON_HOST" },
    journey,
  });
  assert.match(prompt, /Experiment id: "4"/);
  assert.match(prompt, /"control" and "treatment"/);
  assert.match(prompt, /client\.exposure\("4", arm\)/);
  assert.match(prompt, /client\.track\("workspace_created"\)/);
  assert.match(prompt, /do not add a second one/);
  assert.match(prompt, /process\.env\.CAULDRON_KEY/);
  assert.match(prompt, /process\.env\.CAULDRON_HOST/);
  assert.match(prompt, /FNV-1a/);
  assert.match(prompt, /Do not commit, push, or create a branch/);
});

test("the code-fix prompt requires Cauldron and forbids PostHog", () => {
  const prompt = codeFixImplementBrief(
    {
      code: "F1",
      event: "booking_confirmed",
      title: "Add Helix Cauldron tracking for booking_confirmed",
      files: ["apps/web/bookings.tsx"],
    },
    {
      wrapper: "packages/lib/cauldron.ts",
      importPath: "@calcom/lib/cauldron",
      trackSymbol: "trackEvent",
    },
  );
  assert.match(prompt, /Helix Cauldron is the only analytics SDK/);
  assert.match(prompt, /import \{ trackEvent \} from "@calcom\/lib\/cauldron"/);
  assert.match(prompt, /trackEvent\("booking_confirmed"/);
  assert.match(prompt, /Never use PostHog/);
  assert.match(prompt, /do not fall back to PostHog/);
  assert.doesNotMatch(prompt, /existing analytics client/);
});

test("a fenced plan is read and every required field is checked", () => {
  const plan = readExperimentPlan(
    '```json\n{"summary":"s","venue":"/v","exposure":"e","metric":"m","change":"c","files":["a.ts"]}\n```',
  );
  assert.deepEqual(plan, {
    summary: "s",
    venue: "/v",
    exposure: "e",
    metric: "m",
    change: "c",
    files: ["a.ts"],
  });
  assert.throws(() => readExperimentPlan('{"summary":"s"}'), /without venue/);
  assert.throws(() => readExperimentPlan("not json"), /not JSON/);
});

test("the rendered plan shows the card, the metric, and the files", () => {
  const text = renderExperimentPlan(card, {
    summary: "One field before the tour.",
    venue: "/onboarding",
    exposure: "app/onboarding/page.tsx",
    metric: "app/api/workspaces/route.ts",
    change: "Replace the intro.",
    files: ["app/onboarding/page.tsx"],
  });
  assert.match(text, /^Experiment A1/);
  assert.match(text, /Exposure {2}4/);
  assert.match(text, /Metric {4}workspace_created/);
  assert.match(text, /app\/onboarding\/page\.tsx/);
});
