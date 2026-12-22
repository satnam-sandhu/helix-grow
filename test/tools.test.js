import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ensureOpenCodeTool, ensureRhumbTool, ensureTools } from "../dist/tools.js";

function rhumbEnv(root) {
  return {
    HELIX_RHUMB_VENV: path.join(root, "cache"),
    HELIX_RHUMB_BASE: path.join(root, "base"),
    HELIX_RHUMB_TMP: path.join(root, "tmp"),
  };
}

function fakeInstallSpawn({ pipFails = false } = {}) {
  return async (command, args) => {
    if (command === "git" && args[0] === "ls-remote") {
      return { code: 0, stdout: "aaaaaaa\tHEAD\n" };
    }
    if (args[0] === "-c") return { code: 0, stdout: "" };
    if (args[0] === "-m" && args[1] === "venv") {
      fs.mkdirSync(path.join(args[2], "bin"), { recursive: true });
      fs.writeFileSync(path.join(args[2], "bin", "pip"), "#!/bin/sh\n", { mode: 0o755 });
      return { code: 0, stdout: "" };
    }
    if (command.endsWith(path.join("bin", "pip")) && args[0] === "install") {
      if (pipFails) return { code: 1, stderr: "ERROR: Could not find a version\n" };
      const venv = path.dirname(path.dirname(command));
      fs.writeFileSync(path.join(venv, "bin", "rhumb"), "#!/bin/sh\n", { mode: 0o755 });
      return { code: 0, stdout: "" };
    }
    return { code: 0, stdout: "" };
  };
}

test("ensureOpenCodeTool resolves the override and fails with setup guidance when absent", async () => {
  const found = await ensureOpenCodeTool({
    env: { HELIX_OPENCODE_BIN: "/opt/opencode" },
  });
  assert.equal(found.command, "/opt/opencode");
  await assert.rejects(
    () => ensureOpenCodeTool({ env: {}, lookupBin: async () => null }),
    /OpenCode|@opencode\/cli/,
  );
});

test("ensureRhumbTool installs the managed Rhumb venv when it is missing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-tools-install-"));
  const env = rhumbEnv(root);
  const result = await ensureRhumbTool({
    env,
    spawnCommand: fakeInstallSpawn(),
    provision: true,
    lookupBin: async () => null,
  });
  assert.equal(result.available, true);
  assert.equal(result.command, path.join(env.HELIX_RHUMB_VENV, "bin", "rhumb"));
  assert.equal(result.warning, undefined);
  assert.equal(
    fs.readFileSync(path.join(env.HELIX_RHUMB_VENV, ".helix-rhumb-rev"), "utf8"),
    "aaaaaaa\n",
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test("ensureRhumbTool reports an unavailable Rhumb when the install fails and no fallback exists", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-tools-fail-"));
  const env = rhumbEnv(root);
  const warnings = [];
  const result = await ensureRhumbTool({
    env,
    spawnCommand: fakeInstallSpawn({ pipFails: true }),
    provision: true,
    lookupBin: async () => null,
    onWarning: (warning) => warnings.push(warning.message),
  });
  assert.equal(result.available, false);
  assert.equal(result.command, "rhumb");
  assert.match(result.warning ?? "", /Could not find a version/);
  assert.match(result.warning ?? "", /source scanning/);
  assert.ok(warnings.some((message) => /Could not find a version/.test(message)));
  fs.rmSync(root, { recursive: true, force: true });
});

test("ensureRhumbTool in lookup-only mode never spawns and uses the PATH fallback", async () => {
  const result = await ensureRhumbTool({
    env: {},
    provision: false,
    lookupBin: async (name) => (name === "rhumb" ? "/usr/bin/rhumb" : null),
    spawnCommand: async () => {
      throw new Error("lookup-only preflight must not spawn");
    },
  });
  assert.equal(result.available, true);
  assert.equal(result.command, "/usr/bin/rhumb");
});

test("ensureTools checks both tools before a command starts", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-tools-both-"));
  const env = {
    ...rhumbEnv(root),
    HELIX_OPENCODE_BIN: "/opt/opencode",
  };
  const tools = await ensureTools({
    env,
    spawnCommand: fakeInstallSpawn(),
    provision: true,
    lookupBin: async () => null,
  });
  assert.equal(tools.opencode.command, "/opt/opencode");
  assert.equal(tools.rhumbAvailable, true);
  assert.equal(tools.rhumb, path.join(env.HELIX_RHUMB_VENV, "bin", "rhumb"));
  fs.rmSync(root, { recursive: true, force: true });
});
