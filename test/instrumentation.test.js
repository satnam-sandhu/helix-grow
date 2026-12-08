import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { detectInstrumentation, describeInstrumentation } from "../dist/instrumentation.js";

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "grow-instrumentation-"));
}

test("detects package and snippet instrumentation", () => {
  const root = temp();
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ dependencies: { "posthog-js": "1.200.0" } }),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/app.ts"), "posthog.capture('old'); gtag('event', 'x');\n");
  const detection = detectInstrumentation(root);
  assert.deepEqual(
    detection.providers.map((provider) => provider.id).sort(),
    ["google_analytics", "posthog"],
  );
  assert.match(describeInstrumentation(detection), /PostHog/);
});

test("does not treat an empty repository as instrumented", () => {
  const root = temp();
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { react: "19.0.0" } }));
  const detection = detectInstrumentation(root);
  assert.equal(detection.providers.length, 0);
  assert.equal(detection.cauldron, false);
});

test("ignores node_modules and test directories", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "node_modules/posthog-js"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules/posthog-js/index.js"), "posthog.capture('x');\n");
  fs.mkdirSync(path.join(root, "test"), { recursive: true });
  fs.writeFileSync(path.join(root, "test/app.test.ts"), "gtag('event', 'x');\n");
  const detection = detectInstrumentation(root);
  assert.equal(detection.providers.length, 0);
});
