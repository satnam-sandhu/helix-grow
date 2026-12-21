import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  changedSourceFiles,
  detectPackageRunner,
  runValidationScripts,
  snapshotSourceFiles,
  validateBatch,
  validateFinalScripts,
} from "../dist/validate-ladder.js";

function tempRepo(pkg = { name: "app" }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-validate-ladder-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
  return root;
}

function writeSource(root, text) {
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "app.ts"), text);
}

test("snapshotSourceFiles detects added, modified, and deleted source files", () => {
  const root = tempRepo();
  writeSource(root, "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "src", "old.ts"), "export const old = true;\n");
  fs.mkdirSync(path.join(root, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(root, "node_modules", "pkg", "index.js"), "ignored();\n");
  const before = snapshotSourceFiles(root);
  assert.ok("src/app.ts" in before);
  assert.equal("node_modules/pkg/index.js" in before, false);

  writeSource(root, "export const a = 2;\n");
  fs.rmSync(path.join(root, "src", "old.ts"));
  fs.writeFileSync(path.join(root, "src", "new.ts"), "export const added = true;\n");
  const after = snapshotSourceFiles(root);
  assert.deepEqual(changedSourceFiles(before, after), [
    "src/app.ts",
    "src/new.ts",
    "src/old.ts",
  ]);
  assert.deepEqual(changedSourceFiles(before, before), []);
});

test("validateBatch fails with no_source_changes before spawning anything", async () => {
  const root = tempRepo();
  writeSource(root, "export const a = 1;\n");
  const before = snapshotSourceFiles(root);
  const spawned = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      spawned.push([command, ...args]);
      return { code: 0 };
    },
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failures[0].step, "no_source_changes");
  assert.deepEqual(result.changedFiles, []);
  assert.equal(spawned.length, 0);
});

test("validateBatch fails coverage when changed source does not track the batch events", async () => {
  const root = tempRepo();
  writeSource(root, "export const a = 1;\n");
  const before = snapshotSourceFiles(root);
  writeSource(root, "export const a = 2;\ntrackEvent('something_else');\n");
  const spawned = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      spawned.push([command, ...args]);
      return { code: 0 };
    },
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: false,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failures[0].step, "coverage");
  assert.match(result.failures[0].message, /opened_app/);
  assert.deepEqual(result.changedFiles, ["src/app.ts"]);
  assert.equal(spawned.length, 0);
});

test("validateBatch accepts pre-existing coverage with no source changes", async () => {
  const root = tempRepo();
  writeSource(root, "trackEvent('opened_app', {});\n");
  const before = snapshotSourceFiles(root);
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async () => ({ code: 0 }),
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: true,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.failures, []);
});

test("validateBatch runs typecheck before lint and short-circuits on the first failure", async () => {
  const root = tempRepo({
    name: "app",
    scripts: { typecheck: "tsc --noEmit", lint: "eslint ." },
  });
  writeSource(root, "trackEvent('opened_app', {});\n");
  const before = snapshotSourceFiles(root);
  const calls = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === "typecheck") {
        return {
          code: 1,
          stderr: "src/app.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
        };
      }
      return { code: 0 };
    },
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].step, "typecheck");
  assert.match(result.failures[0].output ?? "", /TS2322/);
  assert.deepEqual(calls, [["npm", "run", "typecheck", "--silent"]]);
});

test("validateBatch reports lint failure after a passing typecheck", async () => {
  const root = tempRepo({
    name: "app",
    scripts: { typecheck: "tsc --noEmit", lint: "eslint ." },
  });
  writeSource(root, "trackEvent('opened_app', {});\n");
  const before = snapshotSourceFiles(root);
  const calls = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === "lint") return { code: 2, stderr: "lint error" };
      return { code: 0 };
    },
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.failures[0].step, "lint");
  assert.match(result.failures[0].output ?? "", /lint error/);
  assert.deepEqual(calls, [
    ["npm", "run", "typecheck", "--silent"],
    ["npm", "run", "lint", "--silent"],
  ]);
});

test("validateBatch skips absent scripts and never spawns", async () => {
  const root = tempRepo({ name: "app" });
  writeSource(root, "trackEvent('opened_app', {});\n");
  const before = snapshotSourceFiles(root);
  const calls = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0 };
    },
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: true,
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 0);
});

test("validateBatch can skip repo scripts so intermediate batches stay cheap", async () => {
  const root = tempRepo({
    name: "app",
    scripts: { typecheck: "tsc --noEmit", lint: "eslint ." },
  });
  writeSource(root, "trackEvent('opened_app', {});\n");
  const before = snapshotSourceFiles(root);
  const calls = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0 };
    },
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: true,
    scripts: [],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, []);
});

test("validateBatch returns structured checks and reports script runs", async () => {
  const root = tempRepo({
    name: "app",
    scripts: { typecheck: "tsc --noEmit", lint: "eslint ." },
  });
  writeSource(root, "trackEvent('opened_app', {});\n");
  const before = snapshotSourceFiles(root);
  const scriptRuns = [];
  const result = await validateBatch({
    dir: root,
    env: {},
    spawnCommand: async () => ({ code: 0, stdout: "ok", stderr: "" }),
    events: [{ name: "opened_app" }],
    before,
    alreadyCovered: true,
    scripts: ["typecheck", "lint"],
    onScriptRun: (run) => scriptRuns.push(run),
  });
  assert.equal(result.ok, true);
  assert.ok(result.durationMs >= 0);
  assert.deepEqual(
    result.checks.map((check) => check.step),
    ["source_changes", "syntax", "coverage", "typecheck", "lint"],
  );
  assert.deepEqual(result.checks[2].covered, ["opened_app"]);
  assert.equal(result.checks[3].script.exitCode, 0);
  assert.equal(result.checks[3].script.command, "npm");
  assert.equal(scriptRuns.length, 2);
  assert.equal(scriptRuns[0].script, "typecheck");
  assert.equal(scriptRuns[0].stdout, "ok");
});

test("validateFinalScripts runs build then test and short-circuits on failure", async () => {
  const root = tempRepo({
    name: "app",
    scripts: { typecheck: "tsc", build: "vite build", test: "node --test" },
  });
  const calls = [];
  const failed = await validateFinalScripts({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === "build") return { code: 1, stdout: "build broke" };
      return { code: 0 };
    },
  });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].step, "build");
  assert.match(failed[0].output ?? "", /build broke/);
  assert.deepEqual(calls, [["npm", "run", "build", "--silent"]]);

  const order = [];
  const passed = await validateFinalScripts({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      order.push([command, ...args]);
      return { code: 0 };
    },
  });
  assert.deepEqual(passed, []);
  assert.deepEqual(order, [
    ["npm", "run", "build", "--silent"],
    ["npm", "run", "test", "--silent"],
  ]);
});

test("validateFinalScripts runs explicit typecheck, lint, build, and test in order", async () => {
  const root = tempRepo({
    name: "app",
    scripts: {
      typecheck: "tsc --noEmit",
      lint: "eslint .",
      build: "vite build",
      test: "node --test",
    },
  });
  const order = [];
  const failures = await validateFinalScripts({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      order.push([command, ...args]);
      return { code: 0 };
    },
    scripts: ["typecheck", "lint", "build", "test"],
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(order, [
    ["npm", "run", "typecheck", "--silent"],
    ["npm", "run", "lint", "--silent"],
    ["npm", "run", "build", "--silent"],
    ["npm", "run", "test", "--silent"],
  ]);
});

test("detectPackageRunner uses packageManager and lockfiles", () => {
  const npmRoot = tempRepo();
  assert.equal(detectPackageRunner(npmRoot), "npm");
  fs.writeFileSync(path.join(npmRoot, "pnpm-lock.yaml"), "");
  assert.equal(detectPackageRunner(npmRoot), "pnpm");
  const yarnRoot = tempRepo({ name: "app", packageManager: "yarn@4.0.0" });
  assert.equal(detectPackageRunner(yarnRoot), "yarn");
  const bunRoot = tempRepo({ name: "app", packageManager: "bun@1.1.0" });
  assert.equal(detectPackageRunner(bunRoot), "bun");
});

test("runValidationScripts falls back to npm when the preferred runner binary is missing", async () => {
  const root = tempRepo({ name: "app", scripts: { lint: "eslint ." } });
  fs.writeFileSync(path.join(root, "bun.lock"), "");
  const calls = [];
  const failures = await runValidationScripts({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      if (command === "bun") {
        const err = new Error("spawn bun ENOENT");
        err.code = "ENOENT";
        throw err;
      }
      return { code: 0 };
    },
    scripts: ["typecheck", "lint"],
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(calls, [
    ["bun", "run", "lint"],
    ["npm", "run", "lint", "--silent"],
  ]);
});

test("runValidationScripts uses the repo package runner args", async () => {
  const root = tempRepo({ name: "app", scripts: { lint: "eslint ." } });
  fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "");
  const calls = [];
  const failures = await runValidationScripts({
    dir: root,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0 };
    },
    scripts: ["typecheck", "lint"],
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(calls, [["pnpm", "run", "lint"]]);
});
