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

test("login opens the authorize URL and stores the bearer session", async () => {
  const file = path.join(os.tmpdir(), `grow-browser-${process.pid}-${Date.now()}.json`);
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    seen.push({ href, method: init.method ?? "GET", headers: init.headers, body: init.body });
    if (href.endsWith("/oauth/register")) {
      return jsonResponse({ client_id: "helix-dcr:grow" }, 201);
    }
    if (href.endsWith("/oauth/token")) {
      const params = new URLSearchParams(String(init.body));
      assert.equal(params.get("grant_type"), "authorization_code");
      assert.equal(params.get("client_id"), "helix-dcr:grow");
      assert.equal(params.get("code"), "auth-code");
      assert.ok(params.get("code_verifier"));
      assert.match(params.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      return jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 900,
        token_type: "bearer",
      });
    }
    if (href.endsWith("/auth/me")) {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("authorization"), "Bearer access-1");
      return jsonResponse({
        user: { id: "user_1", email: "ada@example.com", display_name: "Ada" },
        organizations: [],
      });
    }
    return new Response("nope", { status: 404 });
  };

  const io = capture();
  const code = await run(["login", "--api-url", "http://engine.test"], {
    io: io.io,
    configFile: file,
    fetchImpl,
    env: {},
    openBrowser: async (url) => {
      const authorize = new URL(url);
      assert.equal(authorize.pathname, "/oauth/authorize");
      assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
      assert.equal(authorize.searchParams.get("scope"), "onboarding");
      const redirect = authorize.searchParams.get("redirect_uri");
      const state = authorize.searchParams.get("state");
      const callback = await fetch(`${redirect}?code=auth-code&state=${state}`);
      assert.equal(callback.status, 200);
      assert.match(await callback.text(), /close this tab/);
    },
  });

  assert.equal(code, 0);
  assert.match(io.out.join(""), /ada@example.com/);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.tokenType, "bearer");
  assert.equal(saved.accessToken, "access-1");
  assert.equal(saved.refreshToken, "refresh-1");
  assert.equal(saved.clientId, "helix-dcr:grow");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(seen.some((call) => call.href.endsWith("/oauth/register")));
  fs.rmSync(file, { force: true });
});

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
