import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { run } from "../dist/cli.js";

function capture() {
  const out = [];
  const err = [];
  return {
    out,
    err,
    io: {
      stdout(text) {
        out.push(text);
      },
      stderr(text) {
        err.push(text);
      },
    },
  };
}

test("init is a phase gate", async () => {
  const io = capture();
  const code = await run(["init"], { io: io.io });
  assert.equal(code, 2);
  assert.match(io.out.join(""), /Phase 1/);
  assert.match(io.out.join(""), /Cauldron/);
  assert.doesNotMatch(io.out.join(""), /Umami/);
  assert.doesNotMatch(io.out.join(""), /PostHog SDK/);
});

test("login stores a verified cookie token and whoami reuses it", async () => {
  const file = path.join(os.tmpdir(), `grow-config-${process.pid}-${Date.now()}.json`);
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) {
      return new Response(
        JSON.stringify({
          user: { id: "user_1", email: "ada@example.com", display_name: "Ada" },
          organizations: [
            {
              id: "org_1",
              name: "Nitro",
              plan_tier: "pro",
              projects: [{ id: "proj_1", name: "Nitro Stack", status: "active" }],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (href.endsWith("/health")) {
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }
    return new Response("nope", { status: 404 });
  };

  const loginIo = capture();
  const loginCode = await run(["login", "--token", "cookie-token", "--api-url", "http://engine.test"], {
    io: loginIo.io,
    configFile: file,
    fetchImpl,
    env: {},
  });
  assert.equal(loginCode, 0);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.accessToken, "cookie-token");
  assert.equal(saved.apiUrl, "http://engine.test");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const useIo = capture();
  const useCode = await run(["project", "use", "proj_1", "--json"], {
    io: useIo.io,
    configFile: file,
    fetchImpl,
    env: {},
  });
  assert.equal(useCode, 0);
  const used = JSON.parse(useIo.out.join(""));
  assert.equal(used.project.name, "Nitro Stack");
  assert.equal(used.organization.id, "org_1");

  fs.rmSync(file, { force: true });
});

test("doctor reports a missing session without calling whoami", async () => {
  const file = path.join(os.tmpdir(), `grow-doctor-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ apiUrl: "http://engine.test" }));
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  };
  const io = capture();
  const code = await run(["doctor", "--json"], {
    io: io.io,
    configFile: file,
    fetchImpl,
    env: {},
    lookupBin: async () => null,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.ok(body.checks.some((check) => check.name === "Session" && check.state === "missing"));
  assert.ok(body.checks.some((check) => check.name === "Cauldron stream" && check.state === "later"));
  assert.deepEqual(calls, ["http://engine.test/health"]);
  fs.rmSync(file, { force: true });
});
