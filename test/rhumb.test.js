import assert from "node:assert/strict";
import test from "node:test";

import { readJourney, summarizeJourney } from "../dist/rhumb.js";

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
