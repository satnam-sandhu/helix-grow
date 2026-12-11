import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_INGEST_URL,
  createClient,
  resolveIngestUrl,
} from "../vendor/cauldron/cauldron.ts";

function withHost(value, fn) {
  const previous = process.env.CAULDRON_HOST;
  try {
    if (value === undefined) delete process.env.CAULDRON_HOST;
    else process.env.CAULDRON_HOST = value;
    return fn();
  } finally {
    if (previous === undefined) delete process.env.CAULDRON_HOST;
    else process.env.CAULDRON_HOST = previous;
  }
}

function recorder() {
  const calls = [];
  return {
    calls,
    transport: async (url) => {
      calls.push(url);
      return { status: 202, json: async () => ({}) };
    },
  };
}

test("the installed SDK sends to cloud ingest with no host", () => {
  assert.equal(DEFAULT_INGEST_URL, "https://helix-cauldron-ingest.wekan.company");
  assert.equal(withHost(undefined, () => resolveIngestUrl()), DEFAULT_INGEST_URL);
});

test("no host and no environment sends events to the cloud endpoint", async () => {
  const { calls, transport } = recorder();
  await withHost(undefined, async () => {
    const client = createClient({ key: "hx_live_test", transport });
    client.track("project_created");
    await client.flush();
  });
  assert.deepEqual(calls, [`${DEFAULT_INGEST_URL}/v1/collect`]);
});

test("createClient host is the override, and a trailing slash is dropped", async () => {
  const { calls, transport } = recorder();
  const client = createClient({ key: "hx_live_test", host: "http://localhost:8091/", transport });
  client.identify("usr_123");
  await client.flush();
  assert.deepEqual(calls, ["http://localhost:8091/v1/collect"]);
});

test("CAULDRON_HOST overrides the cloud default when no host is passed", () => {
  assert.equal(
    withHost("https://cauldron.example.test/", () => resolveIngestUrl()),
    "https://cauldron.example.test",
  );
  assert.equal(
    withHost("https://cauldron.example.test", () => resolveIngestUrl("https://explicit.example.test")),
    "https://explicit.example.test",
  );
});
