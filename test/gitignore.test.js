import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ensureHelixGitignored, ensureHelixIgnore } from "../dist/gitignore.js";
import { writePlanEvidence } from "../dist/plan-evidence.js";
import { createRunTrace } from "../dist/trace.js";

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "grow-gitignore-"));
}

test("creates .gitignore with .helix/ when missing", () => {
  const root = temp();
  assert.equal(ensureHelixGitignored(root), true);
  assert.equal(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), ".helix/\n");
  assert.equal(ensureHelixGitignored(root), false);
  assert.equal(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), ".helix/\n");
});

test("appends .helix/ to an existing .gitignore without a trailing newline", () => {
  const root = temp();
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/");
  ensureHelixGitignored(root);
  assert.equal(
    fs.readFileSync(path.join(root, ".gitignore"), "utf8"),
    "node_modules/\n.helix/\n",
  );
});

test("does not duplicate equivalent .helix ignore entries", () => {
  for (const line of [".helix", ".helix/", "/.helix", "/.helix/"]) {
    const root = temp();
    const original = `node_modules/\n${line}\n`;
    fs.writeFileSync(path.join(root, ".gitignore"), original);
    assert.equal(ensureHelixGitignored(root), false);
    assert.equal(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), original);
  }
  assert.equal(ensureHelixIgnore("dist\n"), "dist\n.helix/\n");
});

test("CLI writers that create .helix state also update .gitignore", () => {
  const root = temp();
  writePlanEvidence(root, {
    evidence: {
      filesScanned: 0,
      routes: [],
      existingCalls: [],
      surfaces: [],
    },
    journeyComplete: "",
  });
  assert.match(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), /^\.helix\/$/m);

  const traceRoot = temp();
  createRunTrace({
    dir: traceRoot,
    command: "init",
    cliVersion: "9.9.9",
    env: { PATH: "/usr/bin" },
  });
  assert.match(fs.readFileSync(path.join(traceRoot, ".gitignore"), "utf8"), /^\.helix\/$/m);
});
