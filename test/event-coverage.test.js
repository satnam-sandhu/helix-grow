import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { missingPlanEvents } from "../dist/event-coverage.js";

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "grow-coverage-"));
}

test("finds events only in real tracking calls", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/analytics.ts"),
    "trackEvent('upload_started', { surface: 'upload' });\nclient.track(\"upload_failed\", {});\n",
  );
  fs.writeFileSync(
    path.join(root, "src/other.ts"),
    "// trackEvent('commented_event');\n/* track('block_comment'); */\nexport const name = 'upload_succeeded';\n",
  );
  const missing = missingPlanEvents(root, [
    { name: "upload_started" },
    { name: "upload_failed" },
    { name: "upload_succeeded" },
  ]);
  assert.deepEqual(missing, ["upload_succeeded"]);
});

test("ignores markdown, mapping docs, tests and .helix", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.mkdirSync(path.join(root, ".helix/cauldron"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs/events.md"), "trackEvent('doc_event');\n");
  fs.writeFileSync(path.join(root, "test/app.test.ts"), "trackEvent('test_event');\n");
  fs.writeFileSync(path.join(root, ".helix/cauldron/cauldron.ts"), "trackEvent('helix_event');\n");
  fs.writeFileSync(path.join(root, "src/event-mapping.ts"), "export const EVENTS = { mapped_only: 'mapped_only' };\n");
  const missing = missingPlanEvents(root, [
    { name: "doc_event" },
    { name: "test_event" },
    { name: "helix_event" },
    { name: "mapped_only" },
  ]);
  assert.deepEqual(missing, ["doc_event", "test_event", "helix_event", "mapped_only"]);
});

test("resolves approved events passed through constants or object properties", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/events.ts"),
    [
      "export const UPLOAD_FAILED = 'upload_failed';",
      "export const EVENTS = { uploadStarted: 'upload_started' };",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "src/upload.ts"),
    "trackEvent(UPLOAD_FAILED);\nclient.track(EVENTS.uploadStarted);\n",
  );
  const missing = missingPlanEvents(root, [
    { name: "upload_failed" },
    { name: "upload_started" },
  ]);
  assert.deepEqual(missing, []);
});

test("resolves events forwarded through a custom wrapper function", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/onboarding.ts"),
    [
      "const ONBOARDING_EVENTS = { CHAT_SUBMITTED: 'activation_onboarding_chat_submitted' };",
      "export function trackOnboardingEvent(event, properties) {",
      "  trackEvent(event, properties);",
      "}",
      "export function submit() { trackOnboardingEvent(ONBOARDING_EVENTS.CHAT_SUBMITTED, {}); }",
    ].join("\n"),
  );
  const missing = missingPlanEvents(root, [
    { name: "activation_onboarding_chat_submitted" },
  ]);
  assert.deepEqual(missing, []);
});

test("counts trackPageView helper calls as $pageview coverage", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/page.ts"),
    "export function view() { trackPageView('home'); }\n",
  );
  assert.deepEqual(missingPlanEvents(root, [{ name: "$pageview" }]), []);
  assert.deepEqual(
    missingPlanEvents(root, [{ name: "$pageview" }, { name: "other" }]),
    ["other"],
  );
});

test("dedupes plan names and keeps plan order", () => {
  const root = temp();
  fs.writeFileSync(path.join(root, "a.js"), "track('b');\n");
  assert.deepEqual(
    missingPlanEvents(root, [
      { name: "a" },
      { name: "b" },
      { name: "a" },
      { name: "c" },
    ]),
    ["a", "c"],
  );
});

test("always inspects known changed files even when the repo walk skips or caps them", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "vendor"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "vendor/late.ts"),
    "client.track('late_event', { surface: 'x' });\n",
  );
  assert.deepEqual(missingPlanEvents(root, [{ name: "late_event" }]), ["late_event"]);
  assert.deepEqual(
    missingPlanEvents(root, [{ name: "late_event" }], ["vendor/late.ts"]),
    [],
  );
});

test("counts a custom PAGEVIEW analytics type as $pageview coverage", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/TrackPageViewEffect.tsx"),
    "eventTracker(AnalyticsType['PAGEVIEW'], { properties: {} });\n",
  );
  assert.deepEqual(missingPlanEvents(root, [{ name: "$pageview" }]), []);
});

test("inspects plan hint files for coverage when they sit beyond the scan", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "vendor"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "vendor/page.ts"),
    "eventTracker(AnalyticsType['PAGEVIEW'], {});\n",
  );
  assert.deepEqual(
    missingPlanEvents(root, [{ name: "$pageview" }], ["vendor/page.ts"]),
    [],
  );
});
