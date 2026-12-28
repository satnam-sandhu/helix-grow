import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";

import { captureSpawn, coverageFixBrief, installBrief } from "../dist/init.js";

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
  assert.match(brief, /createClient\(\)\.identify\(userId, personProperties\)/);
  assert.match(brief, /client\.reset\(\)/);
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

test("install brief names the pinned npm package by default", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
  });
  assert.match(brief, /depends on helix-cauldron at 0\.2\.0/);
  assert.doesNotMatch(brief, /already on disk/);
});

test("install brief names the published spec when one is pinned", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
    sdkSpec: "helix-cauldron@0.2.0",
  });
  assert.match(brief, /depends on helix-cauldron at 0\.2\.0/);
  assert.doesNotMatch(brief, /already on disk/);
});

test("install brief instruments attempt, success and failure outcomes with shared properties", () => {
  const brief = installBrief({
    framework: "vite",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events,
  });
  assert.match(brief, /Instrument failure and outcome paths/);
  assert.match(brief, /matched attempt, success, and failure events/);
  assert.match(brief, /promise rejections/);
  assert.match(brief, /retry exhaustion/);
  assert.match(brief, /action_id or request_id/);
  assert.match(brief, /error_type or error_code/);
  assert.match(brief, /duration_ms/);
  assert.match(brief, /cancellation or abandonment/);
  assert.match(brief, /never in render or loops/);
  assert.match(brief, /every approved attempt, success, and failure outcome event/);
  assert.match(brief, /not only in a mapping table/);
  assert.match(brief, /not only in a mapping file or document/);
  assert.match(brief, /Do not create summary, verification, migration, checklist, or architecture/);
});

test("coverage remediation brief names only the missing events and reuses the existing client", () => {
  const brief = coverageFixBrief({
    framework: "next",
    events: [
      {
        name: "upload_failed",
        route: "/upload",
        journey: "upload a file",
        why: "Failure paired with upload_started.",
      },
    ],
    pass: 1,
    totalPasses: 2,
  });
  assert.match(brief, /already instrumented with helix-cauldron/);
  assert.match(brief, /remediation pass 1 of 2/);
  assert.match(brief, /Do not reinstall the SDK, create a second client/);
  assert.match(brief, /There are 1 missing approved event/);
  assert.match(brief, /Work through the numbered list below one event at a time/);
  assert.match(brief, /upload_failed on \/upload/);
  assert.match(brief, /not only add names to an event mapping file/);
  assert.match(brief, /Do not create summary, verification, migration, checklist, or architecture/);
});

test("coverage remediation brief includes concrete validation errors from the previous pass", () => {
  const brief = coverageFixBrief({
    framework: "vite",
    events,
    pass: 1,
    totalPasses: 2,
    validationErrors: [
      "typecheck: typecheck failed (npm run typecheck --silent exited 1).\nsrc/app.ts(4,2): error TS2322: Type 'string' is not assignable to type 'number'.",
      "lint: lint failed (npm run lint --silent exited 1).",
    ],
  });
  assert.match(brief, /previous pass failed validation/);
  assert.match(brief, /1\. typecheck: typecheck failed/);
  assert.match(brief, /TS2322/);
  assert.match(brief, /2\. lint: lint failed/);
});

test("migration install brief adds approved events that are not tracked yet", () => {
  const brief = installBrief({
    mode: "migrate",
    framework: "next",
    ingestUrl: "https://cauldron.test",
    journey: "",
    events: [
      ...events,
      {
        name: "upload_started",
        route: "/upload",
        journey: "upload a file",
        why: "Attempt paired with upload_failed.",
      },
      {
        name: "upload_failed",
        route: "/upload",
        journey: "upload a file",
        why: "Failure paired with upload_started.",
      },
    ],
    sdkSpec: "helix-cauldron@0.2.0",
  });
  assert.match(brief, /Add one createClient\(\)\.track call for every approved event in this list that the repository does not track yet/);
  assert.match(brief, /upload_failed/);
  assert.match(brief, /code path has no track call yet/);
});

test("captureSpawn kills a helper command that exceeds timeoutMs", async () => {
  const started = Date.now();
  const result = await captureSpawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 5000)"],
    { cwd: os.tmpdir(), env: process.env, timeoutMs: 50 },
  );
  assert.equal(result.code, 124);
  assert.match(result.stderr ?? "", /Timed out after 50ms/);
  assert.ok(Date.now() - started < 3000);
});
