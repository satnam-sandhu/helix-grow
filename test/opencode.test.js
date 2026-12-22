import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  OPENCODE_BIN_ENV,
  OPENCODE_CLI_PACKAGE,
  configuredOpenCodeCliVersion,
  findBinaryOnPath,
  inspectOpenCodePackage,
  launchOpenCodeCommand,
  resolveOpenCode,
} from "../dist/opencode.js";
import { launchOpenCode } from "../dist/init.js";

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePackage(root, version, binary) {
  const dir = path.join(root, "opencode");
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "@opencode/cli", version }));
  if (binary !== null) {
    fs.writeFileSync(path.join(dir, "bin", "opencode.exe"), binary, { mode: 0o755 });
  }
  return dir;
}

test("helix-grow pins @opencode/cli to an exact version", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const spec = pkg.dependencies[OPENCODE_CLI_PACKAGE];
  assert.match(spec, /^\d+\.\d+\.\d+$/, "no caret, tilde, or tag");
  assert.equal(configuredOpenCodeCliVersion(), spec);
  assert.equal(spec, "2.4.2");
});

test("the runner image reads the OpenCode pin from helix-grow package.json", () => {
  const dockerfile = fs.readFileSync(
    new URL("../../../runner/job.Dockerfile", import.meta.url),
    "utf8",
  );
  assert.match(dockerfile, /COPY cli\/grow\/package\.json/);
  assert.match(dockerfile, /dependencies\['@opencode\/cli'\]/);
  assert.doesNotMatch(dockerfile, /@opencode\/cli@\d/);
});

test("inspectOpenCodePackage accepts the matching installed package", () => {
  const root = tempDir("grow-opencode-ok-");
  const dir = makePackage(root, "2.4.2", "#!/bin/sh\necho opencode\n");
  const found = inspectOpenCodePackage(dir, "2.4.2");
  assert.equal(found.command, path.join(dir, "bin", "opencode.exe"));
  assert.equal(found.source, "bundled");
  assert.equal(found.version, "2.4.2");
  fs.rmSync(root, { recursive: true, force: true });
});

test("inspectOpenCodePackage rejects a version mismatch with both versions named", () => {
  const root = tempDir("grow-opencode-mismatch-");
  const dir = makePackage(root, "1.19.6", "#!/bin/sh\necho opencode\n");
  assert.throws(
    () => inspectOpenCodePackage(dir, "2.4.2"),
    /@opencode\/cli@1\.19\.6 does not match .*@opencode\/cli@2\.4\.2/,
  );
  fs.rmSync(root, { recursive: true, force: true });
});

test("inspectOpenCodePackage reports a skipped postinstall instead of spawning the stub", () => {
  const root = tempDir("grow-opencode-stub-");
  const dir = makePackage(
    root,
    "2.4.2",
    "echo \"Error: @opencode/cli's postinstall script was not run.\" >&2\nexit 1\n",
  );
  assert.throws(() => inspectOpenCodePackage(dir, "2.4.2"), /postinstall script did not run/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("inspectOpenCodePackage reports a missing binary", () => {
  const root = tempDir("grow-opencode-missing-");
  const dir = makePackage(root, "2.4.2", null);
  assert.throws(() => inspectOpenCodePackage(dir, "2.4.2"), /missing its OpenCode binary/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("resolveOpenCode honors the explicit binary override", async () => {
  const found = await resolveOpenCode({ env: { [OPENCODE_BIN_ENV]: "/custom/opencode" } });
  assert.deepEqual(found, { command: "/custom/opencode", source: "env", version: "override" });
});

test("resolveOpenCode keeps the legacy lookup seam for tests", async () => {
  const found = await resolveOpenCode({
    env: {},
    lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
  });
  assert.equal(found.command, "/usr/bin/opencode");
  assert.equal(await resolveOpenCode({ env: {}, lookupBin: async () => null }), null);
});

test("launchOpenCode spawns the explicit or overridden binary", async () => {
  const seen = [];
  const base = {
    cwd: os.tmpdir(),
    model: "acme/acme-1",
    providers: {},
    apiKeyEnv: "ACME_API_KEY",
    token: "hx_run_secret",
    prompt: "plan",
    spawnCommand: async (command) => {
      seen.push(command);
      return { code: 0, stdout: "" };
    },
  };
  await launchOpenCode({ ...base, env: {}, binary: "/opt/bundled/opencode.exe" });
  await launchOpenCode({ ...base, env: { [OPENCODE_BIN_ENV]: "/debug/opencode" } });
  assert.deepEqual(seen, ["/opt/bundled/opencode.exe", "/debug/opencode"]);
});

test("launchOpenCodeCommand keeps the logical opencode name for injected spawners", () => {
  assert.equal(launchOpenCodeCommand({ env: {}, injectedSpawn: true }), "opencode");
  assert.equal(
    launchOpenCodeCommand({ env: {}, injectedSpawn: true, explicit: "/bin/opencode" }),
    "/bin/opencode",
  );
  assert.equal(
    launchOpenCodeCommand({ env: { [OPENCODE_BIN_ENV]: "/debug/opencode" }, injectedSpawn: true }),
    "/debug/opencode",
  );
});

test("findBinaryOnPath resolves executables without shelling out to which", () => {
  const root = tempDir("grow-path-");
  const tool = path.join(root, "tool");
  fs.writeFileSync(tool, "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(findBinaryOnPath("tool", { PATH: root }), tool);
  assert.equal(findBinaryOnPath("missing", { PATH: root }), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test("findBinaryOnPath checks PATHEXT on Windows", () => {
  const root = tempDir("grow-path-win-");
  const tool = path.join(root, "opencode.CMD");
  fs.writeFileSync(tool, "@echo off\n");
  assert.equal(
    findBinaryOnPath("opencode", { PATH: root, PATHEXT: ".EXE;.CMD" }, "win32"),
    tool,
  );
  fs.rmSync(root, { recursive: true, force: true });
});
