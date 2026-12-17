import assert from "node:assert/strict";
import test from "node:test";

import { eventActionBase, partitionPlanEvents } from "../dist/event-batches.js";

function event(name) {
  return { name, route: "/x", journey: "j", why: "w" };
}

test("keeps attempt, success and failure events in the same unit", () => {
  const events = [
    event("upload_started"),
    event("upload_failed"),
    event("upload_succeeded"),
    event("auth_login_started"),
    event("auth_login_failed"),
  ];
  assert.equal(eventActionBase("upload_started"), "upload");
  assert.equal(eventActionBase("upload_failed"), "upload");
  const batches = partitionPlanEvents(events, { maxBatchSize: 3 });
  assert.equal(batches.length, 2);
  const upload = batches.flatMap((b) => b.events).filter((e) => e.name.startsWith("upload_"));
  assert.deepEqual(
    upload.map((e) => e.name),
    ["upload_started", "upload_failed", "upload_succeeded"],
  );
  assert.ok(batches.some((b) => b.events.length === 3));
});

test("keeps a unit bigger than maxBatchSize intact", () => {
  const events = [
    event("op_started"),
    event("op_attempted"),
    event("op_failed"),
    event("op_succeeded"),
  ];
  const batches = partitionPlanEvents(events, { maxBatchSize: 2 });
  assert.equal(batches.length, 1);
  assert.equal(batches[0].events.length, 4);
});

test("packs small families up to maxBatchSize and includes every event once", () => {
  const events = [
    event("a_started"),
    event("a_failed"),
    event("b_started"),
    event("b_failed"),
    event("c_started"),
    event("c_failed"),
    event("d_started"),
    event("d_failed"),
  ];
  const batches = partitionPlanEvents(events, { maxBatchSize: 4 });
  assert.deepEqual(
    batches.map((b) => b.events.length),
    [4, 4],
  );
  const names = batches.flatMap((b) => b.events.map((e) => e.name));
  assert.deepEqual(new Set(names), new Set(events.map((e) => e.name)));
  assert.equal(names.length, events.length);
  assert.equal(batches[0].label, "a,b");
  assert.equal(batches[1].label, "c,d");
});

test("empty plans produce no batches", () => {
  assert.deepEqual(partitionPlanEvents([]), []);
});
