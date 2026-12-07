import assert from "node:assert/strict";
import test from "node:test";

import { beginRun } from "../dist/tui.js";

function capture() {
  const out = [];
  return {
    out,
    io: {
      stdout(text) {
        out.push(text);
      },
      stderr() {},
    },
  };
}

const steps = [
  { id: "map", label: "Mapping routes" },
  { id: "save", label: "Saving the route map" },
];

test("a terminal redraws one checklist and keeps later steps visible", () => {
  const io = capture();
  const run = beginRun(io.io, { title: "grow init", tty: true, steps });
  run.start("map");
  run.done("map", "Routes mapped");
  const text = io.out.join("");
  assert.match(text, /\u001b\[\d+A/);
  assert.match(text, /✓  Mapping routes  Routes mapped/);
  assert.match(text, /·  Saving the route map/);
  assert.equal(io.out.length, 2);
});

test("json mode prints no steps", () => {
  const io = capture();
  const run = beginRun(io.io, { title: "grow init", json: true, steps });
  run.start("map");
  run.fail("map", "The journey map was not saved.", "rhumb exploded");
  assert.deepEqual(io.out, []);
});

test("a failure prints a short tail and redacts secrets", () => {
  const io = capture();
  const run = beginRun(io.io, { title: "grow init", steps });
  const lines = Array.from({ length: 20 }, (_, index) => `trace-line-${index}`);
  lines[18] = "host hx_live_testkey";
  run.redact("hx_live_testkey");
  run.start("map");
  run.fail("map", "OpenCode exited 4.", lines.join("\n"));
  const text = io.out.join("");
  assert.match(text, /✗  Mapping routes/);
  assert.match(text, /OpenCode exited 4/);
  assert.match(text, /trace-line-19/);
  assert.match(text, /\[redacted\]/);
  assert.match(text, /lines hidden/);
  assert.doesNotMatch(text, /trace-line-0/);
  assert.doesNotMatch(text, /hx_live_testkey/);
});

test("verbose prints a longer tool tail after a finished step", () => {
  const io = capture();
  const run = beginRun(io.io, { title: "grow init", verbose: true, steps });
  const lines = Array.from({ length: 50 }, (_, index) => `verb-${index}`);
  run.start("map");
  run.done("map", undefined, lines.join("\n"));
  const text = io.out.join("");
  assert.match(text, /verb-49/);
  assert.match(text, /10 lines hidden/);
  assert.doesNotMatch(text, /verb-0/);
});
