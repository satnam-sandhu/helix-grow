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
  const show = parseArgs(["exp", "show", "card_1"]);
  assert.equal(show.kind, "exp-show");
  if (show.kind === "exp-show") assert.equal(show.id, "card_1");
});
