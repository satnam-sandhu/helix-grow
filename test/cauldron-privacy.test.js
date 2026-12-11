import assert from "node:assert/strict";
import test from "node:test";

import { collectBody, scrubProperties, scrubUserId } from "../vendor/cauldron/cauldron.ts";

test("drops personal-data keys and keeps product facts", () => {
  const clean = scrubProperties({
    email: "founder@example.com",
    Phone: "+91 98765 43210",
    first_name: "Satnam",
    plan: "pro",
    seats: 4,
  });
  assert.deepEqual(clean, { plan: "pro", seats: 4 });
});

test("caps runaway values", () => {
  const long = "x".repeat(900);
  const clean = scrubProperties({ note: long });
  assert.equal(String(clean.note).length, 512);
});

test("a user id is never an email or a phone number", () => {
  assert.equal(scrubUserId("usr_123"), "usr_123");
  assert.equal(scrubUserId("  "), undefined);
  assert.equal(scrubUserId("founder@example.com"), undefined);
  assert.equal(scrubUserId("+91 98765 43210"), undefined);
  assert.equal(scrubUserId("9876543210"), undefined);
});

test("collect body is scrubbed on the way out", () => {
  const body = collectBody([
    {
      event_id: "e1",
      type: "identify",
      timestamp: "2026-01-01T00:00:00.000Z",
      anonymous_id: "anon",
      user_id: "founder@example.com",
      person_properties: { email: "founder@example.com", plan: "pro" },
    },
    {
      event_id: "e2",
      type: "track",
      timestamp: "2026-01-01T00:00:00.000Z",
      anonymous_id: "anon",
      event: "project_created",
      properties: { email: "founder@example.com", project_id: "p1" },
    },
  ]);
  assert.equal(body.batch[0].user_id, undefined);
  assert.deepEqual(body.batch[0].person_properties, { plan: "pro" });
  assert.deepEqual(body.batch[1].properties, { project_id: "p1" });
});
