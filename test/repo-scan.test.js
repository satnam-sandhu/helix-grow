import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { formatRepoEvidence, scanRepoEvidence } from "../dist/repo-scan.js";

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "grow-scan-"));
}

function write(root, rel, text) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
}

test("finds tracking calls with line numbers and resolves constants", () => {
  const root = temp();
  write(
    root,
    "src/analytics.ts",
    [
      "trackEvent('upload_started', { surface: 'upload' });",
      'client.track("upload_failed", {});',
      "posthog.capture('checkout_completed');",
      "// trackEvent('commented_out');",
      "/* capture('blocked_out'); */",
      "trackEvent(UPLOAD_FAILED);",
      "client.track(EVENTS.saveStarted);",
    ].join("\n"),
  );
  write(
    root,
    "src/events.ts",
    [
      "export const UPLOAD_FAILED = 'upload_failed_remote';",
      "export const EVENTS = { saveStarted: 'save_started' };",
    ].join("\n"),
  );

  const evidence = scanRepoEvidence(root);
  const calls = evidence.existingCalls.map(
    (call) => `${call.file}:${call.line}:${call.kind}:${call.name}`,
  );
  assert.deepEqual(calls, [
    "src/analytics.ts:1:trackEvent:upload_started",
    "src/analytics.ts:2:track:upload_failed",
    "src/analytics.ts:3:capture:checkout_completed",
    "src/analytics.ts:6:trackEvent:upload_failed_remote",
    "src/analytics.ts:7:track:save_started",
  ]);
  assert.equal(evidence.filesScanned, 2);
  assert.ok(!calls.some((call) => call.includes("commented_out")));
  assert.ok(!calls.some((call) => call.includes("blocked_out")));
});

test("finds wrapped onboarding events and page views", () => {
  const root = temp();
  write(
    root,
    "src/onboarding-analytics.ts",
    [
      "export const ONBOARDING_EVENTS = {",
      "  FLOW_COMPLETED: 'activation_onboarding_flow_completed',",
      "  CHAT_CREATE_DONE: 'activation_onboarding_chat_create_done',",
      "} as const;",
    ].join("\n"),
  );
  write(
    root,
    "src/onboarding.ts",
    [
      "trackOnboardingEvent(ONBOARDING_EVENTS.FLOW_COMPLETED, { turns: 3 });",
      "trackOnboardingEvent(ONBOARDING_EVENTS.CHAT_CREATE_DONE, {});",
      "trackPageView('creator_feedback');",
    ].join("\n"),
  );

  const evidence = scanRepoEvidence(root);
  const calls = evidence.existingCalls.map(
    (call) => `${call.file}:${call.line}:${call.kind}:${call.name}`,
  );
  assert.deepEqual(calls, [
    "src/onboarding.ts:1:trackOnboardingEvent:activation_onboarding_flow_completed",
    "src/onboarding.ts:2:trackOnboardingEvent:activation_onboarding_chat_create_done",
    "src/onboarding.ts:3:trackPageView:$pageview",
  ]);
});

test("ignores tests, docs, .helix, declaration files, and node_modules", () => {
  const root = temp();
  write(root, "src/app.ts", "track('real_event');\n");
  write(root, "src/app.test.ts", "track('test_event');\n");
  write(root, "test/helper.ts", "track('dir_test_event');\n");
  write(root, "docs/events.md", "track('doc_event');\n");
  write(root, ".helix/cauldron/cauldron.ts", "track('helix_event');\n");
  write(root, "src/types.d.ts", "declare const x: string;\ntrack('dts_event');\n");
  write(root, "node_modules/pkg/index.js", "track('vendor_event');\n");

  const evidence = scanRepoEvidence(root);
  assert.deepEqual(
    evidence.existingCalls.map((call) => call.name),
    ["real_event"],
  );
  assert.equal(evidence.filesScanned, 1);
});

test("extracts routes from app/pages paths and route literals", () => {
  const root = temp();
  write(root, "src/app/page.tsx", "export default function Page() { return <main />; }\n");
  write(root, "src/app/dashboard/page.tsx", "export default function Dashboard() { return <main />; }\n");
  write(
    root,
    "src/app/projects/[id]/page.tsx",
    "export default function Project() { return <main />; }\n",
  );
  write(root, "src/app/(marketing)/pricing/page.tsx", "export default function Pricing() { return <main />; }\n");
  write(root, "src/pages/settings.tsx", "export default function Settings() { return <main />; }\n");
  write(root, "src/pages/blog/[slug].tsx", "export default function Post() { return <main />; }\n");
  write(
    root,
    "src/router.ts",
    [
      'const routes = [{ path: "/pricing" }, { path: "/docs/:id" }];',
      'router.get("/api/health", handler);',
    ].join("\n"),
  );

  const evidence = scanRepoEvidence(root);
  assert.deepEqual(evidence.routes, [
    "/",
    "/api/health",
    "/blog/:slug",
    "/dashboard",
    "/docs/:id",
    "/pricing",
    "/projects/:id",
    "/settings",
  ]);
});

test("finds candidate surfaces from catch, fetch, form, throw, and action keywords", () => {
  const root = temp();
  write(
    root,
    "src/upload.ts",
    [
      "async function upload(file: File) {",
      "  try {",
      "    const response = await fetch('/api/upload');",
      "  } catch (error) {",
      "    throw new Error('upload failed');",
      "  }",
      "}",
      "promise.catch(() => undefined);",
      "export function DeployForm() {",
      "  return <form onSubmit={submit}>",
      "    <button>Deploy now</button>",
      "  </form>;",
      "}",
    ].join("\n"),
  );
  write(root, "src/static.ts", "export const label = 'hello';\n");

  const evidence = scanRepoEvidence(root);
  const byKind = new Map();
  for (const surface of evidence.surfaces) {
    const kinds = byKind.get(surface.file) ?? new Set();
    kinds.add(surface.kind);
    byKind.set(surface.file, kinds);
  }
  const uploadKinds = byKind.get("src/upload.ts");
  assert.ok(uploadKinds.has("try"));
  assert.ok(uploadKinds.has("fetch"));
  assert.ok(uploadKinds.has("catch"));
  assert.ok(uploadKinds.has("throw"));
  assert.ok(uploadKinds.has("promise-catch"));
  assert.ok(uploadKinds.has("form"));
  assert.ok(uploadKinds.has("keyword"));
  assert.equal(byKind.has("src/static.ts"), false);
  assert.equal(evidence.surfaces[0].file, "src/upload.ts");
  const findSurface = (kind, line) =>
    evidence.surfaces.find((surface) => surface.kind === kind && surface.line === line);
  assert.ok(findSurface("try", 2));
  assert.ok(findSurface("fetch", 3));
  assert.ok(findSurface("catch", 4));
  assert.ok(findSurface("throw", 5));
  assert.ok(findSurface("promise-catch", 8));
  assert.ok(findSurface("form", 10));
  assert.match(findSurface("throw", 5).hint, /throw new Error/);
});

test("scans deterministically and formats compact evidence", () => {
  const root = temp();
  write(
    root,
    "src/app/dashboard/page.tsx",
    "trackEvent('dashboard_opened');\ntry { fetch('/api/data'); } catch (e) {}\n",
  );
  write(
    root,
    "src/analytics.ts",
    "trackEvent('upload_started');\nconst a = 'deploy';\n",
  );

  const first = scanRepoEvidence(root);
  const second = scanRepoEvidence(root);
  assert.deepEqual(first, second);
  const files = first.existingCalls.map((call) => call.file);
  assert.deepEqual(files, [...files].sort());
  const surfaceKeys = first.surfaces.map(
    (surface) => `${surface.file}:${surface.line}:${surface.kind}`,
  );
  assert.deepEqual(surfaceKeys, [...surfaceKeys].sort());

  const text = formatRepoEvidence(first);
  assert.match(text, /Files scanned: 2/);
  assert.match(text, /Routes: \/dashboard/);
  assert.match(text, /Existing tracking calls:/);
  assert.match(text, /src\/analytics\.ts:1 trackEvent upload_started/);
  assert.match(text, /Candidate surfaces:/);
  assert.match(text, /src\/app\/dashboard\/page\.tsx:2 catch \[\/dashboard\]/);

  const summary = formatRepoEvidence(first, { summary: true });
  assert.match(summary, /Files scanned: 2/);
  assert.match(summary, /Routes: 1/);
  assert.match(summary, /Existing tracking calls: 2/);
  assert.match(summary, /Candidate surfaces: 4/);
  assert.doesNotMatch(summary, /src\/analytics/);
});

test("complete evidence formatting does not truncate routes or candidate surfaces", () => {
  const routes = Array.from({ length: 80 }, (_, index) => `/route-${index}`);
  const surfaces = Array.from({ length: 80 }, (_, index) => ({
    kind: "catch",
    file: `src/file-${index}.ts`,
    line: index + 1,
    hint: "catch (error) {}",
  }));
  const evidence = {
    filesScanned: 80,
    existingCalls: Array.from({ length: 80 }, (_, index) => ({
      name: `event_${index}`,
      file: `src/file-${index}.ts`,
      line: 1,
      kind: "trackEvent",
    })),
    routes,
    surfaces,
  };
  const compact = formatRepoEvidence(evidence);
  assert.match(compact, /more surfaces/);
  assert.doesNotMatch(compact, /src\/file-79\.ts:80 catch/);
  assert.doesNotMatch(compact, /\/route-79/);
  const complete = formatRepoEvidence(evidence, { complete: true });
  assert.doesNotMatch(complete, /more surfaces/);
  assert.match(complete, /src\/file-79\.ts:80 catch/);
  assert.match(complete, /\/route-79/);
  assert.match(complete, /event_79/);
});
