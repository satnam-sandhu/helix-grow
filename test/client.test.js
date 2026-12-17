import assert from "node:assert/strict";
import test from "node:test";

import { createClient } from "../dist/client.js";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("createClient refreshes on 401 and retries once", async () => {
  const authHeaders = [];
  const client = createClient({
    apiUrl: "http://engine.test",
    accessToken: "old-token",
    auth: "bearer",
    onUnauthorized: async () => "new-token",
    fetchImpl: async (url, init) => {
      const href = String(url);
      if (href.endsWith("/oauth/token")) return json({});
      const auth = new Headers(init?.headers).get("authorization");
      authHeaders.push(auth);
      if (auth === "Bearer old-token") return json({ detail: "expired" }, 401);
      return json({ ok: true });
    },
  });
  const body = await client.get("/protected");
  assert.deepEqual(body, { ok: true });
  assert.deepEqual(authHeaders, ["Bearer old-token", "Bearer new-token"]);
});

test("createClient does not loop when the refreshed token is still rejected", async () => {
  let calls = 0;
  const client = createClient({
    apiUrl: "http://engine.test",
    accessToken: "old-token",
    auth: "bearer",
    onUnauthorized: async () => "new-token",
    fetchImpl: async () => {
      calls += 1;
      return json({ detail: "no" }, 401);
    },
  });
  await assert.rejects(() => client.get("/protected"), /rejected the session/);
  assert.equal(calls, 2);
});
