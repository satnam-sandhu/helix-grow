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

test("init refuses to run without a session", async () => {
  const io = capture();
  const file = path.join(os.tmpdir(), `grow-nosession-${process.pid}-${Date.now()}.json`);
  const code = await run(["init"], {
    io: io.io,
    configFile: file,
    env: {},
    lookupBin: async () => "/usr/bin/opencode",
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /Checking your project/);
  assert.match(io.out.join(""), /grow login/);
  assert.equal(io.err.join(""), "");
});

test("init refuses to mint a token when rhumb is missing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-norhumb-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  const calls = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url) => {
      calls.push(String(url));
      return new Response("nope", { status: 500 });
    },
    lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
    spawnCommand: async () => ({ code: 0 }),
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /rhumb is not on PATH/);
  assert.doesNotMatch(io.out.join(""), /Mapping routes/);
  assert.equal(io.err.join(""), "");
  assert.deepEqual(calls, []);
});

test("init writes the SDK env and starts OpenCode without showing secrets", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }));
  const seen = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    seen.push({ href, body: init?.body });
    if (href.endsWith("/journeys")) {
      return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
    }
    if (href.endsWith("/cauldron/stream")) {
      return json({ stream_id: "stream_1", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token")) {
      return json({
        run_id: "run_1",
        token: "hx_run_testtoken",
        base_url: "http://localhost:8000/grow/proxy/v1",
        model: "claude-sonnet-4-6",
      });
    }
    if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
    return new Response("nope", { status: 404 });
  };
  const spawned = [];
  const spawnCommand = async (command, args, options) => {
    const record = { command, args, env: options.env };
    if (command === "opencode") {
      record.config = JSON.parse(fs.readFileSync(options.env.OPENCODE_CONFIG, "utf8"));
      record.configPath = options.env.OPENCODE_CONFIG;
    }
    spawned.push(record);
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") return { code: 0, stdout: "OPENCODE TRACE hx_live_testkey\n" };
    return { code: 0, stdout: "npm http fetch log\n" };
  };

  const io = capture();
  const code = await run(["init", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand,
    sdkDir: path.join(import.meta.dirname, "../vendor/cauldron"),
  });

  assert.equal(code, 0);
  const envText = fs.readFileSync(path.join(root, ".env.local"), "utf8");
  assert.match(envText, /CAULDRON_KEY=hx_live_testkey/);
  assert.match(envText, /CAULDRON_HOST=http:\/\/ingest.test/);
  assert.doesNotMatch(envText, /hx_run/);
  assert.match(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), /\.env\.local/);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["@helix/cauldron"], "file:.helix/cauldron");
  assert.equal(pkg.dependencies.next, "15.0.0");
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(root, ".helix/cauldron/package.json"), "utf8")).name,
    "@helix/cauldron",
  );
  assert.equal(spawned[0].command, "rhumb");
  assert.equal(spawned[0].args.at(-1), "--journey");
  assert.equal(spawned[1].command, "npm");
  assert.deepEqual(spawned[1].args, ["install", "--no-audit", "--no-fund", "--ignore-scripts"]);
  assert.equal(spawned[2].command, "opencode");
  assert.deepEqual(spawned[2].args.slice(0, 4), ["run", "--standalone", "--auto", "--model"]);
  assert.equal(spawned[2].args[4], "anthropic/claude-sonnet-4-6");
  assert.equal(spawned[2].config.model, "anthropic/claude-sonnet-4-6");
  assert.equal(spawned[2].config.small_model, "anthropic/claude-sonnet-4-6");
  assert.equal(spawned[2].config.agent.build.model, "anthropic/claude-sonnet-4-6");
  assert.equal(spawned[2].config.agents.build.model, "anthropic/claude-sonnet-4-6");
  assert.match(spawned[2].args.at(-1), /process\.env\.CAULDRON_KEY/);
  assert.match(spawned[2].args.at(-1), /Rhumb journey map/);
  assert.match(spawned[2].args.at(-1), /\/chat/);
  assert.equal(spawned[2].env.ANTHROPIC_API_KEY, "hx_run_testtoken");
  assert.equal(spawned[2].config.providers.anthropic.settings.baseURL, "http://localhost:8000/grow/proxy/v1");
  assert.doesNotMatch(JSON.stringify(spawned[2].config), /hx_run|hx_live/);
  assert.doesNotMatch(spawned[2].args.join("\n"), /hx_run|hx_live/);
  assert.equal(fs.existsSync(spawned[2].configPath), false);
  const output = io.out.join("");
  assert.doesNotMatch(output, /grow init/);
  assert.doesNotMatch(output, /OPENCODE TRACE/);
  assert.doesNotMatch(output, /npm http fetch/);
  assert.doesNotMatch(output, /hx_live_testkey/);
  assert.doesNotMatch(output, /hx_run_testtoken/);
  assert.equal(io.err.join(""), "");
  assert.equal(JSON.parse(output).ok, true);
  const uploaded = seen.find((call) => call.href.endsWith("/journeys"));
  assert.deepEqual(JSON.parse(uploaded.body), { source: "init", document: JSON.parse(journeyStdout()) });
  assert.ok(seen.indexOf(uploaded) < seen.findIndex((call) => call.href.endsWith("/cauldron/stream")));
  assert.ok(seen.indexOf(uploaded) < seen.findIndex((call) => call.href.endsWith("/grow/gateway-token")));
  assert.doesNotMatch(spawned[2].args.at(-1), /journey_1/);
  assert.ok(seen.some((call) => call.href.endsWith("/cauldron/stream")));
  assert.match(seen.find((call) => call.href.endsWith("/grow/gateway-token")).body, /"purpose":"init"/);
  const expired = seen.find((call) => call.href.endsWith("/grow/gateway-token/run_1/expire"));
  assert.equal(expired.body, "{}");
  assert.doesNotMatch(expired.href, /hx_run/);
  assert.ok(seen.indexOf(expired) > seen.findIndex((call) => call.href.endsWith("/grow/gateway-token")));
});

test("init uses the lockfile installer and the bundler's env names", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-expo-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { expo: "55.0.0" } }));
  fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: initFetch,
    lookupBin: async (name) => (name === "pnpm" || name === "opencode" || name === "rhumb" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args) => {
      spawned.push({ command, args });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      return { code: 0 };
    },
    sdkDir: path.join(import.meta.dirname, "../vendor/cauldron"),
  });
  assert.equal(code, 0);
  const text = io.out.join("");
  const labels = [
    "Checking your project",
    "Mapping routes",
    "Saving the route map",
    "Setting up analytics",
    "Adding the SDK",
    "Installing packages",
    "Adding a track call",
    "Finishing",
  ];
  let at = -1;
  for (const label of labels) {
    const next = text.indexOf(`✓  ${label}`, at + 1);
    assert.ok(next > at, label);
    at = next;
  }
  assert.match(text, /OpenCode finished/);
  assert.doesNotMatch(text, /hx_live_testkey/);
  assert.equal(io.err.join(""), "");
  const envText = fs.readFileSync(path.join(root, ".env.local"), "utf8");
  assert.match(envText, /EXPO_PUBLIC_CAULDRON_KEY=hx_live_testkey/);
  assert.match(envText, /EXPO_PUBLIC_CAULDRON_HOST=http:\/\/ingest.test/);
  assert.doesNotMatch(envText, /^CAULDRON_KEY=/m);
  assert.equal(spawned[0].command, "rhumb");
  assert.equal(spawned[1].command, "pnpm");
  assert.deepEqual(spawned[1].args, ["install", "--ignore-scripts"]);
  assert.match(spawned[2].args.at(-1), /process\.env\.EXPO_PUBLIC_CAULDRON_KEY/);
  assert.match(spawned[2].args.at(-1), /\/chat/);
});

test("init uses npm when pnpm is missing and package-lock.json is present", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-npm-fallback-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { vite: "6.0.0" } }));
  fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  fs.writeFileSync(path.join(root, "package-lock.json"), "{}\n");
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: initFetch,
    lookupBin: async (name) => (name === "npm" || name === "opencode" || name === "rhumb" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args) => {
      spawned.push({ command, args });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      return { code: 0 };
    },
    sdkDir: path.join(import.meta.dirname, "../vendor/cauldron"),
  });
  assert.equal(code, 0);
  assert.equal(spawned[1].command, "npm");
  assert.deepEqual(spawned[1].args, ["install", "--no-audit", "--no-fund", "--ignore-scripts"]);
});

test("init stops when the lockfile's package manager is missing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-pnpm-missing-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app", dependencies: { vite: "6.0.0" } }));
  fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  const spawned = [];
  const io = capture();
  initFetch.calls = [];
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: initFetch,
    lookupBin: async (name) => (name === "opencode" || name === "rhumb" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args) => {
      spawned.push({ command, args });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      return { code: 0 };
    },
    sdkDir: path.join(import.meta.dirname, "../vendor/cauldron"),
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /pnpm is not on PATH/);
  assert.match(io.out.join(""), /✗  Installing packages/);
  assert.doesNotMatch(io.out.join(""), /Adding a track call/);
  assert.deepEqual(spawned.map((call) => call.command), ["rhumb"]);
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /VITE_CAULDRON_KEY=hx_live_testkey/);
  assert.ok(initFetch.calls.some((href) => href.endsWith("/grow/gateway-token/run_1/expire")));
});

function journeyStdout() {
  return JSON.stringify({
    projects: [
      {
        framework: "expo-router",
        root: ".",
        ends: { "/chat": [["/", "/chat"]] },
        gaps: [
          {
            message: "unresolved tab",
            source_file: "app/_layout.tsx",
            source_line: 4,
            confidence: "medium",
          },
        ],
      },
    ],
  });
}

function initFetch(url) {
  const href = String(url);
  initFetch.calls.push(href);
  if (href.endsWith("/journeys")) {
    return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
  }
  if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1", ingest_url: "http://ingest.test" });
  if (href.endsWith("/cauldron/keys")) {
    return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
  }
  if (href.endsWith("/grow/gateway-token")) {
    return json({
      run_id: "run_1",
      token: "hx_run_testtoken",
      base_url: "http://localhost:8000/grow/proxy/v1",
      model: "claude-sonnet-4-6",
    });
  }
  if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
  return new Response("nope", { status: 404 });
}
initFetch.calls = [];

test("init does not mint a run token when the journey map is refused", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-journey-refused-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  const calls = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url) => {
      const href = String(url);
      calls.push(href);
      if (href.endsWith("/journeys")) {
        return new Response(JSON.stringify({ detail: "no" }), {
          status: 422,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("nope", { status: 500 });
    },
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command) => (command === "rhumb" ? { code: 0, stdout: journeyStdout() } : { code: 0 }),
    sdkDir: path.join(import.meta.dirname, "../vendor/cauldron"),
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /The journey map was not saved/);
  assert.match(io.out.join(""), /✗  Saving the route map/);
  assert.equal(io.err.join(""), "");
  assert.ok(calls.some((href) => href.endsWith("/journeys")));
  assert.equal(calls.some((href) => href.includes("/grow/gateway-token")), false);
  assert.equal(calls.some((href) => href.endsWith("/cauldron/stream")), false);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
});

test("init hides the OpenCode stream and shows the failing step", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-quiet-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
      projectId: "proj_1",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  const log = Array.from({ length: 20 }, (_, index) => `trace-line-${index}`).join("\n");
  initFetch.calls = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: initFetch,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode") return { code: 4, stdout: `${log}\nhx_run_testtoken\n` };
      return { code: 0, stdout: "added 1 package\n" };
    },
    sdkDir: path.join(import.meta.dirname, "../vendor/cauldron"),
  });
  const text = io.out.join("");
  assert.equal(code, 4);
  assert.match(text, /✗  Adding a track call/);
  assert.match(text, /OpenCode exited 4/);
  assert.match(text, /trace-line-19/);
  assert.doesNotMatch(text, /trace-line-0/);
  assert.doesNotMatch(text, /added 1 package/);
  assert.doesNotMatch(text, /hx_run_testtoken/);
  assert.match(text, /\[redacted\]/);
  assert.doesNotMatch(text, /OpenCode finished/);
  assert.equal(io.err.join(""), "");
  assert.ok(initFetch.calls.some((href) => href.endsWith("/grow/gateway-token/run_1/expire")));
});

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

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
  assert.ok(body.checks.some((check) => check.name === "Rhumb" && check.state === "warn"));
  assert.ok(body.checks.some((check) => check.name === "Cauldron stream" && check.state === "later"));
  assert.deepEqual(calls, ["http://engine.test/health"]);
  fs.rmSync(file, { force: true });
});
