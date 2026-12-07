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
    ["/", "/chat", "/settings", "/login"],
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
    },
  });
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/", "/chat", "/doc/:id", "/login"],
  );
  assert.equal(plan.events.find((event) => event.route === "/doc/:id").why, "The user edits the current page.");
});

test("core keeps the model's events when the aha end is not on the map", () => {
  const plan = completePlan({
    planTier: "free",
    projectId: "proj_1",
    projectName: "Outline",
    answers: { aha_moment: "edits the current page" },
    journey,
    model: {
      summary: "Rhumb did not extract the editor.",
      ahaEnds: ["/doc/:id"],
      events: [{ name: "edited_page", route: "/doc/:id", why: "The user edits the current page." }],
    },
  });
  assert.deepEqual(
    plan.events.map((event) => event.route),
    ["/doc/:id"],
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
        journey,
        model: { summary: "unsure", ahaEnds: ["/missing"], events: [] },
      }),
    /did not name any events/,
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
  assert.match(core, /only find in the source/);
  assert.match(full, /map missed/);
});
