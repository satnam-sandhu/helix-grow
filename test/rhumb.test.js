import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ensureRhumb, readJourney, RHUMB_REPO_URL, summarizeJourney } from "../dist/rhumb.js";

function fakeRhumbSpawn(state) {
  return async (command, args) => {
    state.calls.push([command, ...args]);
    if (command === "git" && args[0] === "ls-remote") {
      if (state.gitFails) return { code: 1, stderr: "offline" };
      return { code: 0, stdout: `${state.remoteRev}\tHEAD\n` };
    }
    if (command === "python3" && args[0] === "-m" && args[1] === "venv") {
      const dir = args[2];
      fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
      fs.writeFileSync(path.join(dir, "bin", "pip"), "#!/bin/sh\n", { mode: 0o755 });
      return { code: 0, stdout: "" };
    }
    if (command.endsWith(path.join("bin", "pip")) && args[0] === "install") {
      const venv = path.dirname(path.dirname(command));
      fs.writeFileSync(path.join(venv, "bin", "rhumb"), "#!/bin/sh\n", { mode: 0o755 });
      state.installs.push(args.at(-1));
      return { code: 0, stdout: "" };
    }
    return { code: 0, stdout: "" };
  };
}

function rhumbEnv(root, extra = {}) {
  return {
    HELIX_RHUMB_REPO_URL: RHUMB_REPO_URL,
    HELIX_RHUMB_VENV: path.join(root, "cache"),
    HELIX_RHUMB_BASE: path.join(root, "base"),
    HELIX_RHUMB_TMP: path.join(root, "tmp"),
    ...extra,
  };
}

function seedRhumb(dir, rev) {
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "bin", "rhumb"), "#!/bin/sh\n", { mode: 0o755 });
  fs.writeFileSync(path.join(dir, ".helix-rhumb-rev"), `${rev}\n`);
}

test("ensureRhumb installs from GitHub and updates when HEAD changes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-rhumb-runtime-"));
  const state = { remoteRev: "aaaaaaa", calls: [], installs: [], gitFails: false };
  const env = rhumbEnv(root);
  const run = fakeRhumbSpawn(state);

  const first = await ensureRhumb({ env, run });
  assert.equal(first, path.join(env.HELIX_RHUMB_VENV, "bin", "rhumb"));
  assert.deepEqual(state.installs, [`git+${RHUMB_REPO_URL}@aaaaaaa`]);
  assert.equal(fs.readFileSync(path.join(env.HELIX_RHUMB_VENV, ".helix-rhumb-rev"), "utf8"), "aaaaaaa\n");

  const second = await ensureRhumb({ env, run });
  assert.equal(second, first);
  assert.equal(state.installs.length, 1, "same HEAD should not reinstall");
  assert.equal(state.calls.filter((call) => call[0] === "git").length, 2, "every run checks GitHub");

  state.remoteRev = "bbbbbbb";
  const updated = await ensureRhumb({ env, run });
  assert.equal(updated, first);
  assert.deepEqual(state.installs, [
    `git+${RHUMB_REPO_URL}@aaaaaaa`,
    `git+${RHUMB_REPO_URL}@bbbbbbb`,
  ]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("ensureRhumb uses the baked image install when it matches GitHub HEAD", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-rhumb-baked-"));
  const env = rhumbEnv(root);
  seedRhumb(env.HELIX_RHUMB_BASE, "ccccccc");
  const state = { remoteRev: "ccccccc", calls: [], installs: [], gitFails: false };

  const command = await ensureRhumb({ env, run: fakeRhumbSpawn(state) });
  assert.equal(command, path.join(env.HELIX_RHUMB_BASE, "bin", "rhumb"));
  assert.deepEqual(state.installs, []);
  assert.ok(state.calls.some((call) => call[0] === "git" && call[1] === "ls-remote"));
  fs.rmSync(root, { recursive: true, force: true });
});

test("ensureRhumb falls back to cached, baked, or PATH rhumb when offline", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-rhumb-offline-"));
  const env = rhumbEnv(root);
  const offline = { remoteRev: "ddddddd", calls: [], installs: [], gitFails: true };

  seedRhumb(env.HELIX_RHUMB_VENV, "older");
  assert.equal(
    await ensureRhumb({ env, run: fakeRhumbSpawn(offline) }),
    path.join(env.HELIX_RHUMB_VENV, "bin", "rhumb"),
  );

  fs.rmSync(env.HELIX_RHUMB_VENV, { recursive: true, force: true });
  seedRhumb(env.HELIX_RHUMB_BASE, "older");
  assert.equal(
    await ensureRhumb({ env, run: fakeRhumbSpawn(offline) }),
    path.join(env.HELIX_RHUMB_BASE, "bin", "rhumb"),
  );

  fs.rmSync(env.HELIX_RHUMB_BASE, { recursive: true, force: true });
  assert.equal(await ensureRhumb({ env, run: fakeRhumbSpawn(offline) }), "rhumb");
  fs.rmSync(root, { recursive: true, force: true });
});

test("an empty journey map is not treated as an app with no routes", () => {
  const text = summarizeJourney(JSON.stringify({ projects: [] }));
  assert.match(text, /no extracted routes/);
  assert.match(text, /not proof this app has no routes/);
  assert.match(text, /Expo Router/);
});

test("a journey map names the end route and keeps gaps unresolved", () => {
  const text = summarizeJourney(
    JSON.stringify({
      projects: [
        {
          framework: "expo-router",
          root: ".",
          ends: { "/chat": [["/", "/chat"], ["/login", "/chat"]] },
          gaps: [{ message: "unresolved tab", source_file: "app/_layout.tsx", source_line: 4 }],
        },
      ],
    }),
  );
  assert.match(text, /\/ \-> \/chat/);
  assert.match(text, /\/login -> \/chat/);
  assert.match(text, /Gap: app\/_layout\.tsx:4 unresolved tab/);
  assert.match(text, /map can be incomplete/);
  assert.match(text, /do not treat it as a path/);
  assert.match(text, /experiment placement later/);
});

test("complete journey summary keeps every end and gap", () => {
  const ends = {};
  for (let index = 0; index < 20; index += 1) {
    ends[`/end-${index}`] = [["/", `/end-${index}`]];
  }
  const gaps = Array.from({ length: 15 }, (_, index) => ({
    message: `gap ${index}`,
    source_file: `app/file-${index}.tsx`,
    source_line: index + 1,
  }));
  const payload = JSON.stringify({
    projects: [{ framework: "next", root: ".", ends, gaps }],
  });
  const compact = summarizeJourney(payload);
  assert.match(compact, /Further ends were omitted/);
  assert.doesNotMatch(compact, /\/end-19/);
  const complete = summarizeJourney(payload, { complete: true });
  assert.doesNotMatch(complete, /Further ends were omitted/);
  assert.match(complete, /\/end-19/);
  assert.match(complete, /gap 14/);
});

test("a rhumb failure still asks for a plan from source", async () => {
  const read = await readJourney({
    cwd: "/tmp",
    env: {},
    spawnCommand: async () => ({
      code: 1,
      stderr: "Error: No frontend projects detected in the given path.\n",
    }),
  });
  assert.deepEqual(read.document, { projects: [] });
  assert.match(read.brief, /did not return a journey map/);
  assert.match(read.brief, /No frontend projects detected/);
  assert.match(read.brief, /Read the source/);
});

test("rhumb output that is not JSON is refused", () => {
  assert.throws(() => summarizeJourney("Mode: instrument"), /journey map/);
});

test("ensureRhumb falls back when the install fails and does not retry within the cooldown", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-rhumb-fail-"));
  const env = rhumbEnv(root);
  const calls = [];
  const warnings = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (command === "git" && args[0] === "ls-remote") {
      return { code: 0, stdout: "eeeeeee\tHEAD\n" };
    }
    if (args[0] === "-c") return { code: 0, stdout: "" };
    if (args[0] === "-m" && args[1] === "venv") {
      fs.mkdirSync(path.join(args[2], "bin"), { recursive: true });
      fs.writeFileSync(path.join(args[2], "bin", "pip"), "#!/bin/sh\n", { mode: 0o755 });
      return { code: 0, stdout: "" };
    }
    if (command.endsWith(path.join("bin", "pip")) && args[0] === "install") {
      return {
        code: 1,
        stderr: "ERROR: Could not find a version that satisfies the requirement tree-sitter>=0.23.0\n",
      };
    }
    return { code: 0, stdout: "" };
  };
  const onWarning = (warning) => warnings.push(warning.message);

  assert.equal(await ensureRhumb({ env, run, onWarning }), "rhumb");
  const pipCalls = () =>
    calls.filter((call) => call[0].endsWith(path.join("bin", "pip")));
  assert.equal(pipCalls().length, 1);
  assert.deepEqual(
    pipCalls()[0].slice(1, 9),
    [
      "install",
      "--quiet",
      "--no-cache-dir",
      "--disable-pip-version-check",
      "--retries",
      "1",
      "--timeout",
      "15",
    ],
  );
  assert.equal(pipCalls()[0].at(-1), `git+${RHUMB_REPO_URL}@eeeeeee`);
  assert.match(warnings[0], /tree-sitter/);

  assert.equal(await ensureRhumb({ env, run, onWarning }), "rhumb");
  assert.equal(pipCalls().length, 1, "failed install is remembered during the cooldown");
  assert.match(warnings[1], /Skipped Rhumb update/);

  assert.equal(
    await ensureRhumb({ env, run, onWarning, timeouts: { cooldownMs: 0 } }),
    "rhumb",
  );
  assert.equal(pipCalls().length, 2, "cooldown=0 allows a fresh attempt");
  fs.rmSync(root, { recursive: true, force: true });
});

test("ensureRhumb bounds a hung install and still returns the fallback", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-rhumb-hang-"));
  const env = rhumbEnv(root);
  const warnings = [];
  const run = async (command, args) => {
    if (command === "git" && args[0] === "ls-remote") {
      return { code: 0, stdout: "fffffff\tHEAD\n" };
    }
    if (args[0] === "-c") return { code: 0, stdout: "" };
    if (args[0] === "-m" && args[1] === "venv") {
      fs.mkdirSync(path.join(args[2], "bin"), { recursive: true });
      fs.writeFileSync(path.join(args[2], "bin", "pip"), "#!/bin/sh\n", { mode: 0o755 });
      return { code: 0, stdout: "" };
    }
    if (command.endsWith(path.join("bin", "pip")) && args[0] === "install") {
      return new Promise(() => {});
    }
    return { code: 0, stdout: "" };
  };
  const started = Date.now();
  const command = await ensureRhumb({
    env,
    run,
    timeouts: { probeMs: 25, installMs: 30, cooldownMs: 60_000 },
    onWarning: (warning) => warnings.push(warning.message),
  });
  assert.equal(command, "rhumb");
  assert.ok(Date.now() - started < 1_000, "hung install must not stall the caller");
  assert.match(warnings[0], /Timed out after 30ms/);
  assert.equal(fs.existsSync(env.HELIX_RHUMB_VENV), false);
  fs.rmSync(root, { recursive: true, force: true });
});
