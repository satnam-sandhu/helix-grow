import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createRunTrace } from "../dist/trace.js";

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "grow-trace-"));
}

test("run trace writes redacted append-only events, manifest, and artifacts", () => {
  const root = temp();
  const secret = "hx_run_supersecret_token";
  const trace = createRunTrace({
    dir: root,
    command: "init",
    cliVersion: "9.9.9",
    env: { HELIX_SECRET_TOKEN: secret, PATH: "/usr/bin" },
    metadata: { projectId: "proj_1", planHash: "abc" },
  });
  trace.redact("explicit-secret-value");
  trace.event("step_started", {
    step: "draft",
    message: `token is ${secret} and explicit-secret-value`,
    nested: { secret },
  });
  const artifact = trace.artifact("prompts/plan-1.txt", `prompt ${secret}`);
  assert.ok(artifact);
  trace.artifact("../escape.txt", "ignored path name");
  trace.updateManifest({ gatewayRunId: "run_1" });
  trace.finish({ exitCode: 0, ok: true });

  assert.equal(trace.enabled, true);
  assert.equal(trace.runId.startsWith("grow-"), true);
  assert.ok(fs.existsSync(trace.manifestFile));
  assert.ok(fs.existsSync(trace.eventsFile));
  assert.ok(fs.existsSync(artifact.file));
  assert.equal(fs.existsSync(path.join(root, "escape.txt")), false);

  const events = fs
    .readFileSync(trace.eventsFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(events[0].event, "run_started");
  assert.equal(events.at(-1).event, "run_finished");
  assert.equal(events.some((event) => event.event === "step_started"), true);
  const step = events.find((event) => event.event === "step_started");
  assert.match(step.message, /\[redacted\]/);
  assert.match(step.nested.secret, /\[redacted\]/);
  assert.equal(step.runId, trace.runId);
  assert.ok(step.ts);

  const manifest = JSON.parse(fs.readFileSync(trace.manifestFile, "utf8"));
  assert.equal(manifest.runId, trace.runId);
  assert.equal(manifest.command, "init");
  assert.equal(manifest.cliVersion, "9.9.9");
  assert.equal(manifest.projectId, "proj_1");
  assert.equal(manifest.gatewayRunId, "run_1");
  assert.equal(manifest.ok, true);
  assert.ok(manifest.finishedAt);

  const artifactText = fs.readFileSync(artifact.file, "utf8");
  assert.equal(artifactText.includes(secret), false);
  assert.match(artifactText, /\[redacted\]/);
  assert.equal(fs.readFileSync(trace.eventsFile, "utf8").includes(secret), false);
});

test("run trace can be disabled with GROW_TRACE=0", () => {
  const root = temp();
  const trace = createRunTrace({
    dir: root,
    command: "init",
    cliVersion: "9.9.9",
    env: { GROW_TRACE: "0" },
  });
  trace.event("x", { a: 1 });
  trace.artifact("prompts/a.txt", "hello");
  trace.finish({ exitCode: 0 });
  assert.equal(trace.enabled, false);
  assert.equal(fs.existsSync(trace.directory), false);
});
