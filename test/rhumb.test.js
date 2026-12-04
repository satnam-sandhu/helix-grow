import assert from "node:assert/strict";
import test from "node:test";

import { summarizeJourney } from "../dist/rhumb.js";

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
  assert.match(text, /experiment placement later/);
});

test("rhumb output that is not JSON is refused", () => {
  assert.throws(() => summarizeJourney("Mode: instrument"), /journey map/);
});
