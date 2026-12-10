import assert from "node:assert/strict";
import test from "node:test";

import { parseArgs } from "../dist/args.js";

test("parses project use and global flags", () => {
  const parsed = parseArgs(["project", "use", "proj_1", "--json", "--api-url", "http://engine"]);
  assert.equal(parsed.kind, "project-use");
  if (parsed.kind !== "project-use") return;
  assert.equal(parsed.id, "proj_1");
  assert.equal(parsed.flags.json, true);
  assert.equal(parsed.flags.apiUrl, "http://engine");
});

test("rejects a token on commands other than login", () => {
  const parsed = parseArgs(["whoami", "--token", "secret"]);
  assert.equal(parsed.kind, "error");
});

test("maps experiment aliases", () => {
  assert.equal(parseArgs(["experiments"]).kind, "exp-list");
  assert.equal(parseArgs(["implement", "card_1"]).kind, "exp-implement");
  const implement = parseArgs(["exp", "implement", "A1"]);
  assert.equal(implement.kind, "exp-implement");
  if (implement.kind === "exp-implement") assert.equal(implement.id, "A1");
  const show = parseArgs(["exp", "show", "card_1"]);
  assert.equal(show.kind, "exp-show");
  if (show.kind === "exp-show") assert.equal(show.id, "card_1");
});

test("parses --project for init", () => {
  const spaced = parseArgs(["init", "--yes", "--json", "--project", "proj_2"]);
  assert.equal(spaced.kind, "init");
  if (spaced.kind === "init") {
    assert.equal(spaced.flags.project, "proj_2");
    assert.equal(spaced.flags.yes, true);
    assert.equal(spaced.flags.json, true);
  }
  const inline = parseArgs(["init", "--project=proj_2"]);
  assert.equal(inline.kind, "init");
  if (inline.kind === "init") assert.equal(inline.flags.project, "proj_2");
});

test("rejects --project outside init and when the value is missing", () => {
  assert.equal(parseArgs(["whoami", "--project", "proj_2"]).kind, "error");
  assert.equal(parseArgs(["project", "use", "proj_2", "--project", "proj_2"]).kind, "error");
  assert.equal(parseArgs(["init", "--project="]).kind, "error");
  assert.throws(() => parseArgs(["init", "--project"]), /Missing value for --project/);
});

test("parses --branch only with experiment implement", () => {
  const parsed = parseArgs(["exp", "implement", "A1", "--branch", "helix/custom"]);
  assert.equal(parsed.kind, "exp-implement");
  if (parsed.kind === "exp-implement") assert.equal(parsed.flags.branch, "helix/custom");
  const alias = parseArgs(["implement", "A1", "--branch=helix/custom"]);
  assert.equal(alias.kind, "exp-implement");
  if (alias.kind === "exp-implement") assert.equal(alias.flags.branch, "helix/custom");
  assert.equal(parseArgs(["init", "--branch", "helix/custom"]).kind, "error");
  assert.equal(parseArgs(["exp", "list", "--branch", "helix/custom"]).kind, "error");
  assert.equal(parseArgs(["exp", "implement", "A1", "--branch="]).kind, "error");
});
