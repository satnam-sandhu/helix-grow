import assert from "node:assert/strict";
import test from "node:test";

import { completePlan, planBrief } from "../dist/plan.js";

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

const model = {
  summary: "The aha is seeing the chat answer, which is not the word chat.",
  ahaEnds: ["/chat"],
  events: [
    { name: "opened_app", route: "/", why: "The path starts here." },
    { name: "saw_answer", route: "/chat", why: "The user sees the answer." },
    { name: "opened_settings", route: "/settings", why: "This journey does not reach the aha." },
  ],
};

test("core keeps every step on journeys that reach the aha end", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    answers: { aha_moment: "the deploy finishes" },
    journey,
    model,
  });
  assert.equal(plan.scope, "core");
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/", "/chat", "/login"],
  );
  assert.equal(plan.events[1].name, "saw_answer");
  assert.match(plan.events[2].why, /journey to the aha moment/);
  assert.equal(plan.events[2].name, "login");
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
    ["/", "/chat", "/login", "/settings"],
  );
  assert.equal(plan.events[3].name, "opened_settings");
});

test("core stops when OpenCode does not name an end from the map", () => {
  assert.throws(
    () =>
      completePlan({
        planTier: "free",
        projectId: "proj_1",
        projectName: "Nitro Stack",
        answers: { aha_moment: "sees the chat answer" },
        journey,
        model: { summary: "unsure", ahaEnds: ["/missing"], events: [] },
      }),
    /could not tell which journeys reach the aha moment/,
  );
});

test("the plan prompt asks OpenCode to cover journeys, not a letter match", () => {
  const core = planBrief({
    scope: "core",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
  });
  assert.match(core, /will not match a route letter for letter/);
  assert.match(core, /every journey that reaches the aha moment/);
  const full = planBrief({
    scope: "full",
    answers: { aha_moment: "sees the chat answer" },
    journey: "Rhumb journey map.",
    planFile: ".helix/grow-plan.json",
  });
  assert.match(full, /every journey in the map/);
});
