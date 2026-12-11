import assert from "node:assert/strict";
import test from "node:test";

import { installBrief } from "../dist/init.js";

const events = [
  {
    name: "project_created",
    route: "/projects/new",
    journey: "signup to first project",
    why: "delivers the aha moment",
  },
];

test("install brief links a visit to the signed-in user", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
  });
  assert.match(brief, /createClient\(\)\.identify\(userId\)/);
  assert.match(brief, /once per session/);
  assert.match(brief, /never pass an email/);
  assert.match(brief, /Do not call createClient a second time/);
});

test("install brief lets an app without sign-in stay anonymous", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
  });
  assert.match(brief, /no sign-in, skip identify/);
});

test("install brief keeps the Next.js identify client side", () => {
  const brief = installBrief({
    framework: "next",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
  });
  assert.match(brief, /client component after the session resolves/);
});

test("install brief describes the vendored copy by default", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
  });
  assert.match(brief, /already on disk at \.helix\/cauldron/);
  assert.match(brief, /file:\.helix\/cauldron/);
});

test("install brief names the published spec when one is pinned", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
    sdkSpec: "@helix/cauldron@0.2.0",
  });
  assert.match(brief, /depends on @helix\/cauldron at @helix\/cauldron@0\.2\.0/);
  assert.doesNotMatch(brief, /already on disk/);
});
