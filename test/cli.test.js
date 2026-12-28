import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { run } from "../dist/cli.js";
import { installerCandidates, launchOpenCode, opencodeConfig, captureSpawn } from "../dist/init.js";
import { planHashForBody, writePlan } from "../dist/plan.js";
import { windowsSpawnInvocation } from "../dist/win-spawn.js";

function approve(question) {
  if (question.startsWith("Select")) return Promise.resolve("1");
  if (question.startsWith("Answer")) return Promise.resolve("yes");
  if (question.startsWith("Approve")) return Promise.resolve("yes");
  return Promise.resolve("no");
}

function gatewayToken() {
  return {
    run_id: "run_1",
    token: "hx_run_testtoken",
    base_url: "http://localhost:8000/grow/proxy/v1",
    model: "anthropic/claude-sonnet-4-6",
    api_key_env: "ANTHROPIC_API_KEY",
    clear_env: ["DEEPSEEK_API_KEY"],
    model_pricing: {
      provider: "anthropic",
      model: "claude-sonnet-4-6",
      currency: "USD",
      unit: "per_million_tokens",
      input_per_million: 3,
      output_per_million: 15,
      cache_read_per_million: 0.3,
      cache_write_per_million: 3.75,
      peak_multiplier: 1,
      peak_windows_utc: [],
    },
    opencode: {
      anthropic: {
        settings: {
          baseURL: "http://localhost:8000/grow/proxy/v1",
          apiKey: "{env:ANTHROPIC_API_KEY}",
        },
      },
    },
  };
}

function mePayload(planTier = "free") {
  return {
    user: { id: "user_1", email: "ada@example.com", display_name: "Ada" },
    organizations: [
      {
        id: "org_1",
        name: "Nitro",
        plan_tier: planTier,
        projects: [
          { id: "proj_1", name: "Nitro Stack", status: "active", product_dna_complete: true },
          { id: "proj_2", name: "Draft", status: "gathering-info", product_dna_complete: false },
        ],
      },
    ],
  };
}

function twoReadyPayload(planTier = "free") {
  return {
    user: { id: "user_1", email: "ada@example.com", display_name: "Ada" },
    organizations: [
      {
        id: "org_1",
        name: "Nitro",
        plan_tier: planTier,
        projects: [
          { id: "proj_1", name: "Nitro Stack", status: "active", product_dna_complete: true },
          { id: "proj_2", name: "Nitro Cloud", status: "active", product_dna_complete: true },
        ],
      },
    ],
  };
}

function readyFetch(me) {
  const calls = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith("/auth/me")) return json(me);
    if (href.endsWith("/product-dna")) return json(dnaPayload());
    if (href.endsWith("/journeys")) {
      return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
    }
    if (href.endsWith("/grow/funnels")) return savedFunnels();
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
    if (href.endsWith("/grow/gateway-token")) return json(gatewayToken());
    return new Response("nope", { status: 404 });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

function planPrompt(args) {
  return String(args?.at(-1) ?? "").includes("grow-plan.json");
}

function writeTrackingSource(cwd, events) {
  const names = events
    .map((event) => (typeof event === "string" ? event : event?.name))
    .filter((name) => typeof name === "string" && name.trim().length > 0);
  if (names.length === 0) return;
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(cwd, "src", "grow-analytics.ts"),
    names.map((name) => `trackEvent('${name}', {});`).join("\n") + "\n",
  );
}

function writeDraft(cwd, body) {
  const file = path.join(cwd, ".helix", "grow-plan.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const draft = body ?? {
    summary: "Seeing the chat answer is the aha.",
    ahaEnds: ["/chat"],
    events: [
      { name: "opened_app", route: "/", why: "The path to the answer starts here." },
      { name: "saw_answer", route: "/chat", why: "The user sees the chat answer." },
    ],
    funnels: [sampleFunnel("opened_app", "saw_answer")],
  };
  fs.writeFileSync(file, JSON.stringify(draft));
  const names = [
    ...(draft.events ?? []).map((event) => event?.name),
    ...(draft.funnels ?? []).flatMap((funnel) =>
      (funnel?.steps ?? []).map((step) => step?.event),
    ),
  ].filter((name) => typeof name === "string" && name.trim().length > 0);
  writeTrackingSource(cwd, names);
}

function sampleFunnel(entry, aha, bucket = "activation", label = "Open to answer") {
  return {
    bucket,
    label,
    steps: [
      { event: entry, label: "Start", role: "entry" },
      { event: aha, label: "Finish", role: "aha" },
    ],
  };
}

function savedFunnels(body, status = 201) {
  return json(
    body ?? {
      catalog_id: "grow",
      saved: [{ funnel_id: "grow-open", bucket: "activation", action: "created" }],
      skipped: [],
    },
    status,
  );
}

function dnaPayload(planTier = "free") {
  return {
    complete: true,
    plan_tier: planTier,
    answers: { product_name: "Nitro Stack", aha_moment: "sees the chat answer" },
  };
}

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

test("init starts sign-in when there is no session", async () => {
  const io = capture();
  const file = path.join(os.tmpdir(), `grow-nosession-${process.pid}-${Date.now()}.json`);
  const code = await run(["init"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async () => new Response("nope", { status: 500 }),
    lookupBin: async () => "/usr/bin/opencode",
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /not signed in/);
  assert.match(io.err.join(""), /sign-in/);
});

test("init --yes stops instead of opening a browser when there is no session", async () => {
  const io = capture();
  const file = path.join(os.tmpdir(), `grow-nosession-yes-${process.pid}-${Date.now()}.json`);
  const code = await run(["init", "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async () => new Response("nope", { status: 500 }),
    lookupBin: async () => "/usr/bin/opencode",
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /grow login --token <token>/);
  assert.equal(fs.existsSync(file), false);
});

test("init drafts from source when rhumb fails", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-norhumb-"));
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
  let prompt = "";
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.endsWith("/auth/me")) return json(mePayload());
      if (href.endsWith("/product-dna")) return json(dnaPayload());
      if (href.endsWith("/journeys")) return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
      if (href.endsWith("/cauldron/keys")) {
        return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
      }
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) {
        return json(gatewayToken());
      }
      return new Response("nope", { status: 404 });
    },
    lookupBin: async (name) => (name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") {
        return { code: 1, stderr: "Error: No frontend projects detected in the given path.\n" };
      }
      if (command === "opencode" && planPrompt(args)) {
        prompt = String(args.at(-1));
        writeDraft(options.cwd, {
          summary: "Read from source.",
          ahaEnds: ["/doc/:id"],
          events: [
            { name: "opened_doc", route: "/doc", why: "The user opens a document." },
            { name: "edited_page", route: "/doc/:id", why: "The user edits the current page." },
          ],
          funnels: [sampleFunnel("opened_doc", "edited_page", "activation", "Open a doc to edit")],
        });
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0);
  assert.match(prompt, /did not return a journey map/);
  assert.match(prompt, /Read the source/);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.deepEqual(
    saved.events.map((event) => event.route),
    ["/doc", "/doc/:id"],
  );
});

test("init --project selects the project without asking", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-project-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  const fetchImpl = readyFetch(twoReadyPayload());
  const questions = [];
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--project", "proj_2"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      spawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: async (question) => {
      questions.push(question);
      return approve(question);
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(questions, []);
  assert.deepEqual(spawned, ["rhumb", "opencode", "npm", "opencode"]);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).projectId, "proj_2");
  assert.ok(fetchImpl.calls.some((href) => href.endsWith("/projects/proj_2/grow/funnels")));
  assert.ok(fetchImpl.calls.some((href) => href.endsWith("/projects/proj_2/cauldron/keys")));
  assert.equal(fetchImpl.calls.some((href) => href.includes("/projects/proj_1/")), false);
  assert.doesNotMatch(io.out.join(""), /Select a project/);
  assert.equal(io.err.join(""), "");
});

test("init --yes asks for --project instead of prompting when several projects are ready", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-project-missing-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
    }),
  );
  const fetchImpl = readyFetch(twoReadyPayload());
  const questions = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async () => "/usr/bin/opencode",
    prompt: async (question) => {
      questions.push(question);
      return approve(question);
    },
  });
  assert.equal(code, 1);
  assert.deepEqual(questions, []);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /Pass --project <id>/);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/product-dna")), false);
});

test("init --project rejects a project without Product DNA", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-project-not-ready-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "cookie-token",
      tokenType: "cookie",
    }),
  );
  const fetchImpl = readyFetch(mePayload());
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--project", "proj_2"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async () => "/usr/bin/opencode",
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.match(body.error, /Product DNA for Draft is not complete/);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/product-dna")), false);
});

test("init --yes keeps the saved project when several projects are ready", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-saved-project-"));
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
  const fetchImpl = readyFetch(twoReadyPayload());
  const questions = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: async (question) => {
      questions.push(question);
      return approve(question);
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(questions, []);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).projectId, "proj_1");
  assert.ok(fetchImpl.calls.some((href) => href.endsWith("/projects/proj_1/grow/funnels")));
});

test("grow plan is not a command", async () => {
  const io = capture();
  const code = await run(["plan", "--yes"], { io: io.io, env: {} });
  assert.equal(code, 1);
  assert.match(io.err.join(""), /grow init drafts the plan/);
});

test("sync pushes the saved journey map and funnels to Helix", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-sync-"));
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
  const planFile = path.join(root, ".helix", "grow-plan.json");
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Sync test.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "App opened." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer seen." },
      ],
      funnels: [sampleFunnel("opened_app", "saw_answer")],
    }),
  );
  fs.writeFileSync(
    path.join(root, ".helix", "grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan", "journey", "funnels"],
          journeyDocument: {
            projects: [{ framework: "next", root: ".", ends: { "/chat": [["/", "/chat"]] }, gaps: [] }],
          },
          journeyBrief: "Rhumb journey map.",
        },
      ],
    }),
  );
  const seen = [];
  const io = capture();
  const code = await run(["sync", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url, init) => {
      const href = String(url);
      seen.push({ href, body: init?.body });
      if (href.endsWith("/journeys")) return json({ id: "journey_1" }, 201);
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      return new Response("nope", { status: 404 });
    },
  });
  assert.equal(code, 0);
  const journeys = seen.find((call) => call.href.endsWith("/journeys"));
  const funnels = seen.find((call) => call.href.endsWith("/grow/funnels"));
  assert.ok(journeys, "journeys should be pushed");
  assert.ok(funnels, "funnels should be pushed");
  const journeyBody = JSON.parse(journeys.body);
  assert.equal(journeyBody.source, "init");
  assert.equal(journeyBody.document.projects[0].framework, "next");
  const funnelBody = JSON.parse(funnels.body);
  assert.equal(funnelBody.source, "init");
  assert.equal(funnelBody.funnels.length, 1);
  assert.deepEqual(funnelBody.events, ["opened_app", "saw_answer"]);
  assert.deepEqual(funnelBody.recommended_ahas, ["saw_answer"]);
  assert.equal("properties" in funnelBody, false);
  assert.equal("identity_map" in funnelBody, false);
});

test("sync re-pushes semantic maps from the saved plan", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-sync-semantic-"));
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
  const planFile = path.join(root, ".helix", "grow-plan.json");
  fs.mkdirSync(path.dirname(planFile), { recursive: true });
  fs.writeFileSync(
    planFile,
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Semantic sync test.",
      events: [
        {
          name: "opened_app",
          route: "/",
          journey: "/",
          why: "App opened.",
          concept: "visit",
          entityType: "visitor",
        },
        {
          name: "saw_answer",
          route: "/chat",
          journey: "/ -> /chat",
          why: "Answer seen.",
          concept: "activation",
          entityType: "user",
        },
      ],
      funnels: [
        {
          bucket: "activation",
          label: "Open to answer",
          steps: [
            { event: "opened_app", label: "Start", role: "entry", concept: "visit" },
            { event: "saw_answer", label: "Finish", role: "aha", concept: "activation" },
          ],
        },
      ],
      propertyConcepts: [
        { event: "saw_answer", property: "latency_ms", concept: "activation", unit: "ms" },
      ],
      identityMap: [
        { entityType: "user", sourceField: "person_id", targetField: "entity_id" },
      ],
    }),
  );
  const seen = [];
  const io = capture();
  const code = await run(["sync", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url, init) => {
      const href = String(url);
      seen.push({ href, body: init?.body });
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      return new Response("nope", { status: 404 });
    },
  });
  assert.equal(code, 0);
  const funnels = seen.find((call) => call.href.endsWith("/grow/funnels"));
  assert.ok(funnels, "funnels should be pushed");
  const funnelBody = JSON.parse(funnels.body);
  assert.deepEqual(funnelBody.events, [
    { event: "opened_app", concept: "visit", entity_type: "visitor" },
    { event: "saw_answer", concept: "activation", entity_type: "user" },
  ]);
  assert.equal(funnelBody.funnels[0].steps[0].concept, "visit");
  assert.deepEqual(funnelBody.properties, [
    { event: "saw_answer", property: "latency_ms", concept: "activation", unit: "ms" },
  ]);
  assert.deepEqual(funnelBody.identity_map, [
    { entity_type: "user", source_field: "person_id", target_field: "entity_id" },
  ]);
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
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/product-dna")) return json(dnaPayload());
    if (href.endsWith("/journeys")) {
      return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
    }
    if (href.endsWith("/grow/funnels")) return savedFunnels();
    if (href.endsWith("/cauldron/stream")) {
      return json({ stream_id: "stream_1", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token")) {
      return json(gatewayToken());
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
    if (command === "opencode" && planPrompt(args)) {
      writeDraft(options.cwd);
      return { code: 0, stdout: "OPENCODE TRACE hx_live_testkey\n" };
    }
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
    prompt: approve,
  });

  assert.equal(code, 0);
  const envText = fs.readFileSync(path.join(root, ".env.local"), "utf8");
  assert.match(envText, /NEXT_PUBLIC_CAULDRON_KEY=hx_live_testkey/);
  assert.match(envText, /NEXT_PUBLIC_CAULDRON_HOST=http:\/\/ingest.test/);
  assert.doesNotMatch(envText, /hx_run/);
  assert.match(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), /\.env\.local/);
  assert.match(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), /^\.helix\/$/m);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["helix-cauldron"], "0.2.0");
  assert.equal(pkg.dependencies.next, "15.0.0");
  assert.equal(fs.existsSync(path.join(root, ".helix/cauldron")), false);
  assert.equal(spawned[0].command, "rhumb");
  assert.equal(spawned[0].args.at(-1), "--journey");
  const drafted = spawned.find((call) => call.command === "opencode" && planPrompt(call.args));
  const installed = spawned.find((call) => call.command === "npm");
  const instrumented = spawned.find((call) => call.command === "opencode" && !planPrompt(call.args));
  assert.ok(spawned.indexOf(drafted) < spawned.indexOf(installed));
  assert.deepEqual(installed.args, ["install", "--no-audit", "--no-fund", "--ignore-scripts"]);
  assert.match(drafted.args.at(-1), /Name every journey in the map/);
  assert.match(drafted.args.at(-1), /will not match a route letter for letter/);
  assert.match(drafted.args.at(-1), /Do not add a funnel for recurrence/);
  assert.equal(instrumented.command, "opencode");
  assert.deepEqual(instrumented.args.slice(0, 4), ["run", "--standalone", "--auto", "--model"]);
  assert.equal(instrumented.args[4], "anthropic/claude-sonnet-4-6");
  assert.equal(instrumented.config.model, "anthropic/claude-sonnet-4-6");
  assert.equal(instrumented.config.small_model, "anthropic/claude-sonnet-4-6");
  assert.equal(instrumented.config.agent.build.model, "anthropic/claude-sonnet-4-6");
  assert.equal(instrumented.config.agents.build.model, "anthropic/claude-sonnet-4-6");
  assert.match(instrumented.args.at(-1), /process\.env\.NEXT_PUBLIC_CAULDRON_KEY/);
  assert.match(instrumented.args.at(-1), /opened_app/);
  assert.match(instrumented.args.at(-1), /saw_answer/);
  assert.match(instrumented.args.at(-1), /Rhumb journey map/);
  assert.match(instrumented.args.at(-1), /\/chat/);
  assert.equal(instrumented.env.ANTHROPIC_API_KEY, "hx_run_testtoken");
  assert.equal(instrumented.config.providers.anthropic.settings.baseURL, "http://localhost:8000/grow/proxy/v1");
  assert.doesNotMatch(JSON.stringify(instrumented.config), /hx_run|hx_live/);
  assert.doesNotMatch(instrumented.args.join("\n"), /hx_run|hx_live/);
  assert.equal(fs.existsSync(instrumented.configPath), false);
  const output = io.out.join("");
  assert.doesNotMatch(output, /Instrumentation plan/);
  const savedPlan = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(savedPlan.scope, "full");
  assert.deepEqual(
    savedPlan.events.map((event) => event.route),
    ["/", "/chat"],
  );
  const funnelPost = seen.find((call) => call.href.endsWith("/grow/funnels"));
  assert.ok(funnelPost);
  const posted = JSON.parse(funnelPost.body);
  assert.equal(posted.source, "init");
  assert.deepEqual(
    posted.funnels[0].steps.map((step) => step.event),
    ["opened_app", "saw_answer"],
  );
  assert.deepEqual(posted.events, ["opened_app", "saw_answer"]);
  assert.deepEqual(posted.recommended_ahas, ["saw_answer"]);
  assert.doesNotMatch(output, /OPENCODE TRACE/);
  assert.doesNotMatch(output, /npm http fetch/);
  assert.doesNotMatch(output, /hx_live_testkey/);
  assert.doesNotMatch(output, /hx_run_testtoken/);
  assert.equal(io.err.join(""), "");
  assert.equal(JSON.parse(output).ok, true);
  const uploaded = seen.find((call) => call.href.endsWith("/journeys"));
  assert.deepEqual(JSON.parse(uploaded.body), { source: "init", document: JSON.parse(journeyStdout()) });
  const gateways = seen.filter((call) => call.href.endsWith("/grow/gateway-token"));
  assert.equal(gateways.length, 2);
  assert.ok(seen.indexOf(gateways[0]) < seen.indexOf(uploaded));
  assert.ok(seen.indexOf(uploaded) < seen.findIndex((call) => call.href.endsWith("/cauldron/stream")));
  assert.ok(seen.indexOf(uploaded) < seen.indexOf(gateways[1]));
  assert.doesNotMatch(instrumented.args.at(-1), /journey_1/);
  assert.ok(seen.some((call) => call.href.endsWith("/cauldron/stream")));
  assert.match(seen.find((call) => call.href.endsWith("/grow/gateway-token")).body, /"purpose":"init"/);
  const expired = seen.filter((call) => call.href.endsWith("/grow/gateway-token/run_1/expire"));
  assert.equal(expired.length, 2);
  assert.equal(expired[0].body, "{}");
  assert.doesNotMatch(expired[0].href, /hx_run/);
  assert.ok(seen.indexOf(expired[0]) > seen.indexOf(gateways[0]));
  assert.ok(seen.indexOf(expired[1]) > seen.indexOf(gateways[1]));
});

test("init fails track when approved events have no tracking calls after remediation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-missing-events-"));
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
  const trackPrompts = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        fs.rmSync(path.join(options.cwd, "src", "grow-analytics.ts"), { force: true });
        return { code: 0 };
      }
      if (command === "opencode") {
        trackPrompts.push(String(args.at(-1)));
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /did not add tracking calls/);
  assert.match(body.error, /opened_app/);
  assert.match(body.error, /saw_answer/);
  assert.match(body.error, /2 consecutive round\(s\) made no progress/);
  assert.equal(trackPrompts.length, 2);
  assert.match(trackPrompts[1], /remediation pass 1 of 2/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.equal(checkpoint.runs[0].completed.includes("track"), false);
});

test("init runs one remediation pass for missing approved events", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-fix-events-"));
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
  const trackPrompts = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        fs.rmSync(path.join(options.cwd, "src", "grow-analytics.ts"), { force: true });
        return { code: 0 };
      }
      if (command === "opencode") {
        trackPrompts.push(String(args.at(-1)));
        writeTrackingSource(
          options.cwd,
          trackPrompts.length === 1 ? ["opened_app"] : ["opened_app", "saw_answer"],
        );
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join(""));
  assert.equal(trackPrompts.length, 2);
  assert.match(trackPrompts[1], /1\. saw_answer on \/chat/);
  assert.doesNotMatch(trackPrompts[1], /1\. opened_app/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.equal(checkpoint.runs[0].completed.includes("track"), true);
});

test("init uses the second remediation pass when one pass is not enough", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-fix-events-twice-"));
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
  const trackPrompts = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        fs.rmSync(path.join(options.cwd, "src", "grow-analytics.ts"), { force: true });
        return { code: 0 };
      }
      if (command === "opencode") {
        trackPrompts.push(String(args.at(-1)));
        writeTrackingSource(
          options.cwd,
          trackPrompts.length < 3 ? ["opened_app"] : ["opened_app", "saw_answer"],
        );
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join(""));
  assert.equal(trackPrompts.length, 3);
  assert.match(trackPrompts[1], /remediation pass 1 of 2/);
  assert.match(trackPrompts[2], /remediation pass 2 of 2/);
  assert.match(trackPrompts[2], /1\. saw_answer on \/chat/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.equal(checkpoint.runs[0].completed.includes("track"), true);
});

test("init stops tracking after the maximum number of rounds", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-max-rounds-"));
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
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Three events.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "Open." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
        { name: "third_action", route: "/chat", journey: "/ -> /chat", why: "Third." },
      ],
      funnels: [sampleFunnel("opened_app", "saw_answer")],
    }),
  );
  fs.writeFileSync(
    path.join(root, ".helix/grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan", "journey", "funnels"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "Saved map",
        },
      ],
    }),
  );
  let trackCalls = 0;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {
      PATH: "/usr/bin",
      GROW_TRACK_MAX_ROUNDS: "2",
      GROW_TRACK_MAX_STALLED_ROUNDS: "5",
    },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) return { code: 1 };
      if (command === "opencode") {
        trackCalls += 1;
        writeTrackingSource(
          options.cwd,
          trackCalls === 1 ? ["opened_app"] : ["opened_app", "saw_answer"],
        );
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /maximum tracking rounds reached \(2\)/);
  assert.match(body.error, /third_action/);
  assert.equal(trackCalls, 2);
});

test("init stops tracking when an event reaches the maximum attempts", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-max-attempts-"));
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
  let trackCalls = 0;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin", GROW_TRACK_MAX_EVENT_ATTEMPTS: "1" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        fs.rmSync(path.join(options.cwd, "src", "grow-analytics.ts"), { force: true });
        return { code: 0 };
      }
      if (command === "opencode") {
        trackCalls += 1;
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.match(body.error, /maximum event attempts \(1\)/);
  assert.match(body.error, /opened_app/);
  assert.match(body.error, /saw_answer/);
  assert.equal(trackCalls, 1);
});

test("init stops tracking after consecutive OpenCode failures", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-opencode-failures-"));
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
  let trackCalls = 0;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin", GROW_TRACK_MAX_OPENCODE_FAILURES: "2" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        fs.rmSync(path.join(options.cwd, "src", "grow-analytics.ts"), { force: true });
        return { code: 0 };
      }
      if (command === "opencode") {
        trackCalls += 1;
        return { code: 1, stdout: "track failure log" };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.match(body.error, /^OpenCode exited 1\. /);
  assert.match(body.error, /OpenCode failed 2 consecutive time\(s\)/);
  assert.equal(trackCalls, 2);
});

test("init repairs a track pass that fails repo validation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-validate-repair-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", scripts: { typecheck: "tsc --noEmit" } }),
  );
  const trackPrompts = [];
  const npmCalls = [];
  let typecheckCalls = 0;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        return { code: 0 };
      }
      if (command === "opencode") {
        trackPrompts.push(String(args.at(-1)));
        writeTrackingSource(options.cwd, ["opened_app", "saw_answer"]);
        return { code: 0 };
      }
      if (command === "npm") {
        npmCalls.push(args);
        if (args[0] === "run" && args[1] === "typecheck") {
          typecheckCalls += 1;
          if (typecheckCalls === 1) {
            return {
              code: 1,
              stderr:
                "src/app.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.",
            };
          }
        }
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(trackPrompts.length, 2);
  assert.deepEqual(
    npmCalls.filter((args) => args[0] === "run"),
    [
      ["run", "typecheck", "--silent"],
      ["run", "typecheck", "--silent"],
    ],
  );
  assert.match(trackPrompts[1], /remediation pass 1 of 2/);
  assert.match(trackPrompts[1], /typecheck/);
  assert.match(trackPrompts[1], /TS2322/);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.equal(checkpoint.runs[0].completed.includes("track"), true);
});

test("init stops track when OpenCode edits the approved plan file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-plan-tamper-"));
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
  let trackCalls = 0;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        return { code: 0 };
      }
      if (command === "opencode") {
        trackCalls += 1;
        const planPath = path.join(options.cwd, ".helix", "grow-plan.json");
        const raw = JSON.parse(fs.readFileSync(planPath, "utf8"));
        raw.summary = "Tampered after approval.";
        fs.writeFileSync(planPath, JSON.stringify(raw));
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /Plan file changed after approval/);
  assert.equal(trackCalls, 1);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.equal(checkpoint.runs[0].completed.includes("track"), false);
});

test("init saves trackedEvents checkpoint after each verified batch", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-tracked-checkpoint-"));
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
  let trackCalls = 0;
  let seenBeforeSecondPass = null;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        fs.rmSync(path.join(options.cwd, "src", "grow-analytics.ts"), { force: true });
        return { code: 0 };
      }
      if (command === "opencode") {
        trackCalls += 1;
        if (trackCalls === 2) {
          const saved = JSON.parse(
            fs.readFileSync(path.join(options.cwd, ".helix/grow-checkpoint.json"), "utf8"),
          );
          seenBeforeSecondPass = saved.runs[0].trackedEvents;
        }
        writeTrackingSource(
          options.cwd,
          trackCalls === 1 ? ["opened_app"] : ["opened_app", "saw_answer"],
        );
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.deepEqual(seenBeforeSecondPass, ["opened_app"]);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.equal(checkpoint.runs[0].completed.includes("track"), true);
  assert.deepEqual(checkpoint.runs[0].trackedEvents, ["opened_app", "saw_answer"]);
});

test("init skips full-repo lint during intermediate batches and runs it once at final validation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-final-scripts-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "app",
      scripts: {
        typecheck: "tsc --noEmit",
        lint: "eslint .",
        build: "vite build",
        test: "node --test",
      },
    }),
  );
  const calls = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin", GROW_TRACK_BATCH_SIZE: "1" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        return { code: 0 };
      }
      if (command === "opencode") {
        calls.push(["opencode", "track"]);
        return { code: 0 };
      }
      if (command === "npm") {
        calls.push([command, ...args]);
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(calls.filter((call) => call[0] === "opencode").length, 2);
  assert.deepEqual(
    calls.filter((call) => call[0] === "npm"),
    [
      ["npm", "install", "--no-audit", "--no-fund", "--ignore-scripts"],
      ["npm", "run", "typecheck", "--silent"],
      ["npm", "run", "lint", "--silent"],
      ["npm", "run", "build", "--silent"],
      ["npm", "run", "test", "--silent"],
    ],
  );
  const lastTrack = calls.map((call) => call[0] === "opencode").lastIndexOf(true);
  const firstTypecheck = calls.findIndex(
    (call) => call[0] === "npm" && call[2] === "typecheck",
  );
  assert.ok(firstTypecheck > lastTrack, "typecheck/lint run after every OpenCode batch");
  assert.equal(
    calls.filter((call) => call[0] === "npm" && call[2] === "lint").length,
    1,
  );
});

test("init persists verified events on lint failure and only marks validated after final validation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-lint-checkpoint-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", scripts: { lint: "eslint ." } }),
  );
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Two events.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "Open." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
      ],
      funnels: [sampleFunnel("opened_app", "saw_answer")],
    }),
  );
  fs.writeFileSync(
    path.join(root, ".helix/grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan", "journey", "funnels"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "Saved map",
        },
      ],
    }),
  );
  let trackCalls = 0;
  let lintCalls = 0;
  let betweenBatches = null;
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {
      PATH: "/usr/bin",
      GROW_TRACK_BATCH_SIZE: "1",
      GROW_TRACK_BATCH_SCRIPTS: "lint",
    },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) return { code: 1 };
      if (command === "opencode") {
        trackCalls += 1;
        if (trackCalls === 2) {
          betweenBatches = JSON.parse(
            fs.readFileSync(path.join(options.cwd, ".helix/grow-checkpoint.json"), "utf8"),
          ).runs[0];
        }
        const prompt = String(args.at(-1));
        const names = [...prompt.matchAll(/^\d+\. ([a-zA-Z0-9_]+) on /gm)].map((m) => m[1]);
        const source = path.join(options.cwd, "src", "grow-analytics.ts");
        fs.mkdirSync(path.dirname(source), { recursive: true });
        const existing = fs.existsSync(source) ? fs.readFileSync(source, "utf8") : "";
        fs.writeFileSync(
          source,
          `${existing}${names.map((name) => `trackEvent('${name}', {});`).join("\n")}\n`,
        );
        return { code: 0 };
      }
      if (command === "npm" && args[1] === "lint") {
        lintCalls += 1;
        return lintCalls === 1
          ? { code: 1, stderr: "src/app.ts:1:1 lint error" }
          : { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(trackCalls, 2);
  assert.deepEqual(betweenBatches.trackedEvents, ["opened_app"]);
  assert.equal("validatedEvents" in betweenBatches, false);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.deepEqual(
    new Set(checkpoint.runs[0].trackedEvents),
    new Set(["opened_app", "saw_answer"]),
  );
  assert.deepEqual(
    new Set(checkpoint.runs[0].validatedEvents),
    new Set(["opened_app", "saw_answer"]),
  );
});

test("init persists coverage on a syntax failure and still schedules a remediation pass", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-syntax-repair-"));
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
  const trackPrompts = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        return { code: 0 };
      }
      if (command === "opencode") {
        trackPrompts.push(String(args.at(-1)));
        const source = path.join(options.cwd, "src", "analytics.js");
        fs.mkdirSync(path.dirname(source), { recursive: true });
        fs.writeFileSync(
          source,
          trackPrompts.length === 1
            ? "trackEvent('opened_app');\ntrackEvent('saw_answer');\nconst = broken;\n"
            : "trackEvent('opened_app');\ntrackEvent('saw_answer');\n",
        );
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(trackPrompts.length, 2);
  assert.match(trackPrompts[1], /Syntax error/);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.equal(checkpoint.runs[0].completed.includes("track"), true);
  assert.deepEqual(
    new Set(checkpoint.runs[0].trackedEvents),
    new Set(["opened_app", "saw_answer"]),
  );
});

test("init time-budget stop persists verified coverage and the next run resumes without OpenCode", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-budget-resume-"));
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
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Two events.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "Open." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
      ],
      funnels: [sampleFunnel("opened_app", "saw_answer")],
    }),
  );
  fs.writeFileSync(
    path.join(root, ".helix/grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan", "journey", "funnels"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "Saved map",
        },
      ],
    }),
  );
  let firstTrackCalls = 0;
  const first = capture();
  const firstCode = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: first.io,
    configFile: file,
    env: {
      PATH: "/usr/bin",
      GROW_TRACK_BATCH_SIZE: "1",
      GROW_TRACK_MAX_MS: "500",
    },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "opencode" && planPrompt(args)) return { code: 1 };
      if (command === "opencode") {
        firstTrackCalls += 1;
        // The first pass writes both events, including one in a later batch.
        writeTrackingSource(options.cwd, ["opened_app", "saw_answer"]);
        await new Promise((resolve) => setTimeout(resolve, 550));
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(firstCode, 1);
  assert.equal(firstTrackCalls, 1);
  const firstBody = JSON.parse(first.out.join(""));
  assert.equal(firstBody.track.outcome, "partial");
  assert.equal(firstBody.track.verified, 2);
  const firstCheckpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.deepEqual(
    new Set(firstCheckpoint.runs[0].trackedEvents),
    new Set(["opened_app", "saw_answer"]),
  );

  const secondCalls = [];
  const second = capture();
  const secondCode = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: second.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args) => {
      secondCalls.push({ command, plan: planPrompt(args) });
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(secondCode, 0, second.out.join("") + second.err.join(""));
  assert.equal(secondCalls.some((call) => call.command === "opencode"), false);
  const secondBody = JSON.parse(second.out.join(""));
  assert.equal(secondBody.track.ok, true);
  assert.equal(secondBody.track.batches, 0);
  assert.equal(secondBody.track.verified, 2);
});

test("init resume seeds coverage from source when the checkpoint lags", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-resume-coverage-"));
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
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Two events.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "Open." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
      ],
      funnels: [sampleFunnel("opened_app", "saw_answer")],
    }),
  );
  fs.writeFileSync(
    path.join(root, ".helix/grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan", "journey", "funnels"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "Saved map",
          trackedEvents: ["opened_app"],
        },
      ],
    }),
  );
  writeTrackingSource(root, ["opened_app", "saw_answer"]);
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args) => {
      spawned.push({ command, plan: planPrompt(args) });
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(spawned.some((call) => call.command === "opencode"), false);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.track.ok, true);
  assert.equal(body.track.batches, 0);
  assert.equal(body.track.verified, 2);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.deepEqual(
    new Set(checkpoint.runs[0].trackedEvents),
    new Set(["opened_app", "saw_answer"]),
  );
});

test("init writes a structured run trace with prompts, agent logs, validation checks and redaction", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-trace-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", scripts: { lint: "eslint ." } }),
  );
  const remoteTracePosts = [];
  const baseFetch = readyFetch(mePayload());
  const fetchImpl = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/grow/proxy/trace")) {
      remoteTracePosts.push({
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return json({ ok: true, recorded: 1 });
    }
    return baseFetch(url, init);
  };
  let planConfig = null;
  const planJson = [
    JSON.stringify({
      type: "step_start",
      sessionID: "ses_plan_live_123",
      part: { type: "step-start" },
    }),
    JSON.stringify({
      type: "tool_use",
      sessionID: "ses_plan_live_123",
      part: {
        id: "call_plan_1",
        type: "tool",
        tool: "read",
        state: {
          status: "completed",
          input: { path: "src/app.ts", offset: 1, limit: 20 },
          time: { start: 1000, end: 1100 },
        },
      },
    }),
    JSON.stringify({
      type: "text",
      sessionID: "ses_plan_live_123",
      part: { type: "text", text: "Plan drafted." },
    }),
    JSON.stringify({
      type: "step_finish",
      sessionID: "ses_plan_live_123",
      part: {
        type: "step-finish",
        reason: "stop",
        cost: 0,
        tokens: { input: 100, output: 20, reasoning: 3, cache: { read: 40, write: 0 } },
      },
    }),
    JSON.stringify({
      type: "error",
      sessionID: "ses_plan_live_123",
      error: {
        type: "provider.transport",
        message: "Connection lost while reading the response: ECONNRESET",
      },
    }),
  ].join("\n") + "\n";
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {
      PATH: "/usr/bin",
      GROW_TRACK_BATCH_SIZE: "1",
      HELIX_OWN_SECRET_TOKEN: "env-secret-token-value",
    },
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        planConfig = JSON.parse(fs.readFileSync(options.env.OPENCODE_CONFIG, "utf8"));
        writeDraft(options.cwd);
        options.onData?.("stdout", planJson.slice(0, 120));
        options.onData?.("stdout", planJson.slice(120));
        return {
          code: 0,
          stdout: `${planJson}plan log hx_run_testtoken env-secret-token-value\nprovider.transport ECONNRESET\n`,
          stderr: "",
        };
      }
      if (command === "opencode") {
        return { code: 0, stdout: "track stdout line\n", stderr: "track stderr line\n" };
      }
      return { code: 0, stdout: "npm ok\n", stderr: "" };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const body = JSON.parse(io.out.join(""));
  assert.ok(body.trace);
  assert.equal(body.trace.runId.startsWith("grow-"), true);
  assert.ok(body.trace.directory.startsWith(path.join(root, ".helix", "grow-runs")));
  assert.ok(fs.existsSync(body.trace.eventsFile));
  const events = fs
    .readFileSync(body.trace.eventsFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const names = new Set(events.map((event) => event.event));
  for (const expected of [
    "run_started",
    "steps_planned",
    "step_started",
    "step_done",
    "plan_evidence_written",
    "gateway_token_minted",
    "agent_started",
    "agent_session",
    "agent_tool",
    "agent_text",
    "agent_step",
    "agent_error",
    "agent_transport_error",
    "agent_finished",
    "agent_transport_errors",
    "track_started",
    "batch_started",
    "validation_completed",
    "batch_verified",
    "track_completed",
    "init_complete",
    "run_finished",
  ]) {
    assert.equal(names.has(expected), true, `missing trace event ${expected}`);
  }
  const planEvidence = events.find((event) => event.event === "plan_evidence_written");
  assert.ok(planEvidence);
  assert.ok(fs.existsSync(planEvidence.path));
  const transport = events.find((event) => event.event === "agent_transport_errors");
  assert.ok(transport);
  assert.equal(transport.count >= 1, true);
  assert.equal(transport.patterns.includes("econnreset"), true);
  const planAgent = events.find(
    (event) => event.event === "agent_started" && event.stage === "plan",
  );
  assert.ok(planAgent);
  assert.match(fs.readFileSync(planAgent.promptPath, "utf8"), /grow-evidence\.md/);
  const planSession = events.find((event) => event.event === "agent_session");
  assert.ok(planSession);
  assert.equal(planSession.sessionId, "ses_plan_live_123");
  const planTool = events.find((event) => event.event === "agent_tool");
  assert.ok(planTool);
  assert.equal(planTool.tool, "read");
  assert.equal(planTool.path, "src/app.ts");
  assert.equal(planTool.durationMs, 100);
  assert.equal(events.some((event) => event.event === "agent_text"), true);
  assert.equal(events.some((event) => event.event === "agent_step"), true);
  const liveError = events.find((event) => event.event === "agent_transport_error");
  assert.ok(liveError);
  assert.match(liveError.error, /ECONNRESET/);
  const planFinished = events.find(
    (event) => event.event === "agent_finished" && event.stage === "plan",
  );
  assert.ok(planFinished);
  assert.equal(planFinished.sessionId, "ses_plan_live_123");
  assert.equal(planFinished.steps, 1);
  assert.equal(planFinished.toolCalls, 1);
  assert.equal(planFinished.usage.cacheRead, 40);
  assert.equal(planFinished.cost, 0.000657);
  assert.equal(planFinished.costStatus, "estimated");
  assert.equal(planFinished.costSource, "pricing_table:claude-sonnet-4-6");
  assert.equal(planFinished.usage.cost, planFinished.cost);
  const planStep = events.find(
    (event) => event.event === "agent_step" && event.stage === "plan",
  );
  assert.ok(planStep);
  assert.equal(planStep.cost, planFinished.cost);
  assert.equal(planStep.costStatus, "estimated");
  assert.equal(planStep.reportedCost, 0);
  assert.equal(transport.liveDetected, true);
  assert.equal(planConfig.providers.anthropic.settings.headers["x-helix-grow-run-id"], body.trace.runId);
  assert.equal(planConfig.providers.anthropic.settings.headers["x-helix-grow-phase"], "plan");
  assert.equal(planConfig.providers.anthropic.settings.headers["x-helix-grow-label"], "plan-attempt-1");
  assert.equal(planConfig.providers.anthropic.settings.headers["x-helix-grow-attempt"], "1");
  assert.ok(remoteTracePosts.length >= 1);
  assert.equal(remoteTracePosts[0].auth, "Bearer hx_run_testtoken");
  const remoteEventNames = remoteTracePosts.flatMap((post) =>
    post.body.events.map((event) => event.event),
  );
  assert.equal(remoteEventNames.includes("agent_session"), true);
  assert.equal(remoteEventNames.includes("validation_completed"), true);
  assert.equal(remoteEventNames.includes("plan_evidence_written"), true);
  const trackAgent = events.find(
    (event) => event.event === "agent_started" && event.stage === "track",
  );
  assert.ok(trackAgent);
  assert.ok(trackAgent.promptPath);
  const prompt = fs.readFileSync(trackAgent.promptPath, "utf8");
  assert.match(prompt, /opened_app|saw_answer/);
  const trackFinished = events.find(
    (event) => event.event === "agent_finished" && event.stage === "track",
  );
  assert.ok(trackFinished);
  assert.equal(trackFinished.exitCode, 0);
  assert.ok(trackFinished.stdoutPath);
  assert.ok(trackFinished.stderrPath);
  assert.match(fs.readFileSync(trackFinished.stdoutPath, "utf8"), /track stdout line/);
  const batchValidation = events.find(
    (event) => event.event === "validation_completed" && event.scope === "batch",
  );
  assert.ok(batchValidation);
  assert.equal(batchValidation.ok, true);
  assert.equal(
    batchValidation.checks.some((check) => check.step === "coverage" && check.ok),
    true,
  );
  const finalValidation = events.find(
    (event) => event.event === "validation_completed" && event.scope === "final",
  );
  assert.ok(finalValidation);
  assert.equal(
    finalValidation.checks.some(
      (check) => check.script?.script === "lint" && check.ok === true,
    ),
    true,
  );
  const lintScript = events.find(
    (event) => event.event === "validation_script" && event.script === "lint",
  );
  assert.ok(lintScript);
  assert.ok(lintScript.logPath);
  assert.ok(fs.existsSync(lintScript.logPath));
  const manifest = JSON.parse(fs.readFileSync(body.trace.manifestFile, "utf8"));
  assert.equal(manifest.planHash, body.planHash);
  assert.equal(manifest.model, "anthropic/claude-sonnet-4-6");
  assert.equal(manifest.outcome, "completed");
  assert.equal(manifest.planSessionId, "ses_plan_live_123");
  assert.ok(manifest.finishedAt);

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(body.trace.directory);
  assert.ok(files.length >= 6);
  for (const traceFile of files) {
    const text = fs.readFileSync(traceFile, "utf8");
    assert.equal(text.includes("hx_run_testtoken"), false, `token leaked in ${traceFile}`);
    assert.equal(text.includes("env-secret-token-value"), false, `env secret leaked in ${traceFile}`);
  }
});

test("init refreshes the bearer token on 401 and retries the saved journey", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-refresh-"));
  const file = path.join(root, "grow.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      apiUrl: "http://engine.test",
      accessToken: "old-token",
      refreshToken: "r1",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      clientId: "client-1",
      tokenType: "bearer",
      projectId: "proj_1",
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  let refreshes = 0;
  const journeyAuth = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/oauth/token")) {
      refreshes += 1;
      return json({
        access_token: "fresh-token",
        refresh_token: "r2",
        expires_in: 900,
        token_type: "bearer",
      });
    }
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/product-dna")) return json(dnaPayload());
    if (href.endsWith("/journeys")) {
      const auth = new Headers(init?.headers).get("authorization");
      journeyAuth.push(auth);
      if (auth === "Bearer old-token") return json({ detail: "expired" }, 401);
      return json({ id: "journey_1" }, 201);
    }
    if (href.endsWith("/grow/funnels")) return savedFunnels();
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) return json(gatewayToken());
    return new Response("nope", { status: 404 });
  };
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join(""));
  assert.equal(refreshes, 1);
  assert.deepEqual(journeyAuth, ["Bearer old-token", "Bearer fresh-token"]);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.accessToken, "fresh-token");
  assert.equal(saved.refreshToken, "r2");
});

test("init succeeds when expiring the run token fails after instrumentation", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-expire-warning-"));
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
  const baseFetch = readyFetch(mePayload());
  const fetchImpl = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/expire")) return json({ detail: "expired" }, 401);
    if (href.endsWith("/grow/gateway-token")) return json(gatewayToken());
    return baseFetch(url, init);
  };
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join(""));
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
});

test("init --apply rejects a plan with a concept synonym before any funnel upload", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-apply-synonym-"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  writePlan(root, {
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Saved plan using a concept synonym.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/ -> /chat", why: "Start.", concept: "session_start" },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Answer." },
    ],
    funnels: [
      {
        bucket: "activation",
        label: "Open to answer",
        steps: [
          { event: "opened_app", label: "Start", role: "entry", concept: "session_start" },
          { event: "saw_answer", label: "Finish", role: "aha" },
        ],
      },
    ],
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      ruleId: "instrument-new",
    },
    critic: { score: 9, passed: true, findings: [] },
  });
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
  const fetchImpl = readyFetch(mePayload());
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--apply"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async () => ({ code: 0 }),
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /session_start/);
  assert.match(body.error, /synonym of canonical concept "session"/);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/grow/funnels")), false);
});

test("init partitions large plans into surface batches and persists progress", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-batches-"));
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
  const families = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
  const planEvents = families.flatMap((family) => [
    { name: `${family}_started`, route: `/${family}`, journey: family, why: "attempt" },
    { name: `${family}_failed`, route: `/${family}`, journey: family, why: "failure" },
  ]);
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Many surfaces.",
      events: planEvents,
      funnels: [
        {
          bucket: "activation",
          label: "Alpha",
          steps: [
            { event: "alpha_started", label: "Start", role: "entry" },
            { event: "alpha_failed", label: "Fail", role: "aha" },
          ],
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(root, ".helix/grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan", "journey", "funnels"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "Saved map",
        },
      ],
    }),
  );
  const trackPrompts = [];
  const trackSessions = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin", GROW_TRACK_BATCH_SIZE: "6" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) return { code: 1 };
      if (command === "opencode") {
        const prompt = String(args.at(-1));
        trackPrompts.push(prompt);
        const sessionFlag = args.indexOf("--session");
        trackSessions.push(sessionFlag >= 0 ? args[sessionFlag + 1] : null);
        const names = [...prompt.matchAll(/^\d+\. ([a-zA-Z0-9_]+) on /gm)].map((m) => m[1]);
        fs.mkdirSync(path.join(options.cwd, "src"), { recursive: true });
        const source = path.join(options.cwd, "src", "grow-analytics.ts");
        const existing = fs.existsSync(source) ? fs.readFileSync(source, "utf8") : "";
        const added = names.map((name) => `trackEvent('${name}', {});`).join("\n");
        fs.writeFileSync(source, `${existing}${added}\n`);
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join(""));
  assert.equal(trackPrompts.length, 2);
  assert.match(trackPrompts[0], /alpha_started/);
  assert.match(trackPrompts[1], /zeta_started/);
  assert.equal(trackSessions[0].startsWith("ses_"), true);
  assert.equal(trackSessions[1], trackSessions[0]);
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.equal(checkpoint.runs[0].completed.includes("track"), true);
  assert.equal(checkpoint.runs[0].trackedEvents.length, 12);
  assert.equal(checkpoint.runs[0].opencodeSessionId, trackSessions[0]);
});

test("verify-events checks approved plan coverage in application source", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-verify-events-"));
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: "instrument",
      scope: "full",
      planTier: "free",
      projectId: "proj_1",
      projectName: "Nitro Stack",
      summary: "Check.",
      events: [
        { name: "opened_app", route: "/", journey: "/", why: "Open." },
        { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Value." },
      ],
      funnels: [sampleFunnel("opened_app", "saw_answer")],
    }),
  );
  writeTrackingSource(root, ["opened_app"]);
  const file = path.join(root, "grow.json");
  fs.writeFileSync(file, JSON.stringify({ apiUrl: "http://engine.test" }));
  const first = capture();
  const firstCode = await run(["verify-events", "--install-dir", root, "--json"], {
    io: first.io,
    configFile: file,
    env: {},
  });
  assert.equal(firstCode, 1);
  assert.deepEqual(JSON.parse(first.out.join("")).missing, ["saw_answer"]);
  fs.appendFileSync(path.join(root, "src/grow-analytics.ts"), "client.track('saw_answer', {});\n");
  const second = capture();
  const secondCode = await run(["verify-events", "--install-dir", root, "--json"], {
    io: second.io,
    configFile: file,
    env: {},
  });
  assert.equal(secondCode, 0);
  assert.equal(JSON.parse(second.out.join("")).ok, true);
});

function verifyPlanFixture() {
  return {
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Verify the approved plan.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/", why: "Open." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "Value." },
    ],
    funnels: [sampleFunnel("opened_app", "saw_answer")],
  };
}

function writeVerifyConfig(root) {
  const file = path.join(root, "grow.json");
  fs.writeFileSync(file, JSON.stringify({ apiUrl: "http://engine.test" }));
  return file;
}

test("verify-events rejects a tampered approved plan hash", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-verify-events-tamper-"));
  const planFile = writePlan(root, verifyPlanFixture());
  const raw = JSON.parse(fs.readFileSync(planFile, "utf8"));
  raw.events[0].why = "Tampered after approval.";
  fs.writeFileSync(planFile, JSON.stringify(raw));
  writeTrackingSource(root, ["opened_app", "saw_answer"]);
  const file = writeVerifyConfig(root);
  const io = capture();
  const code = await run(["verify-events", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.equal(body.planHash, raw.planHash);
  assert.deepEqual(body.missing, []);
  assert.ok(body.errors.some((error) => /plan hash mismatch|plan file changed/i.test(error)));
});

test("verify-events fails when the approved plan has validator errors", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-verify-events-validator-"));
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  const plan = verifyPlanFixture();
  plan.events[0].name = "Opened App";
  plan.funnels = [sampleFunnel("Opened App", "saw_answer")];
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      mode: plan.mode,
      scope: plan.scope,
      planTier: plan.planTier,
      projectId: plan.projectId,
      projectName: plan.projectName,
      summary: plan.summary,
      events: plan.events,
      funnels: plan.funnels,
    }),
  );
  writeTrackingSource(root, ["Opened App", "saw_answer"]);
  const file = writeVerifyConfig(root);
  const io = capture();
  const code = await run(["verify-events", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.deepEqual(body.missing, []);
  assert.ok(body.errors.some((error) => /snake_case/.test(error)));
});

test("verify-events fails when the plan critic failed", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-verify-events-critic-"));
  const plan = verifyPlanFixture();
  plan.critic = {
    score: 5,
    passed: false,
    findings: ["No failure outcome events are planned."],
  };
  writePlan(root, plan);
  writeTrackingSource(root, ["opened_app", "saw_answer"]);
  const file = writeVerifyConfig(root);
  const io = capture();
  const code = await run(["verify-events", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.deepEqual(body.missing, []);
  assert.ok(body.errors.some((error) => /critic/i.test(error)));
  assert.ok(body.errors.some((error) => /No failure outcome events/.test(error)));
});

test("verify-events runs repo scripts and reports validation failures", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-verify-events-scripts-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "app",
      scripts: {
        typecheck: "tsc --noEmit",
        lint: "eslint .",
        build: "vite build",
        test: "node --test",
      },
    }),
  );
  writePlan(root, verifyPlanFixture());
  writeTrackingSource(root, ["opened_app", "saw_answer"]);
  const file = writeVerifyConfig(root);
  const calls = [];
  const io = capture();
  const code = await run(["verify-events", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      if (args[1] === "build") return { code: 1, stdout: "build broke" };
      return { code: 0 };
    },
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.ok(
    body.validationFailures.some((failure) => failure.step === "build"),
  );
  assert.ok(body.errors.some((error) => /build broke/.test(error)));
  assert.deepEqual(calls, [
    ["npm", "run", "typecheck", "--silent"],
    ["npm", "run", "lint", "--silent"],
    ["npm", "run", "build", "--silent"],
  ]);
});

test("verify-events passes when coverage and every repo script pass", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-verify-events-pass-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "app",
      scripts: {
        typecheck: "tsc --noEmit",
        lint: "eslint .",
        build: "vite build",
        test: "node --test",
      },
    }),
  );
  const plan = verifyPlanFixture();
  writePlan(root, plan);
  writeTrackingSource(root, ["opened_app", "saw_answer"]);
  const file = writeVerifyConfig(root);
  const calls = [];
  const io = capture();
  const code = await run(["verify-events", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    spawnCommand: async (command, args) => {
      calls.push([command, ...args]);
      return { code: 0 };
    },
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
  assert.deepEqual(body.errors, []);
  assert.deepEqual(body.validationFailures, []);
  assert.match(body.planHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(calls, [
    ["npm", "run", "typecheck", "--silent"],
    ["npm", "run", "lint", "--silent"],
    ["npm", "run", "build", "--silent"],
    ["npm", "run", "test", "--silent"],
  ]);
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
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, args });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0);
  const text = io.out.join("");
  assert.match(text, /Preparing tools/);
  assert.match(text, /Checking OpenCode/);
  assert.match(text, /Checking Rhumb/);
  const labels = [
    "Saving the route map",
    "Saving funnels",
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
  assert.match(text, /Full instrumentation/);
  assert.match(text, /Projects with Product DNA complete/);
  assert.doesNotMatch(text, /\d  Draft/);
  assert.match(text, /OpenCode finished/);
  assert.doesNotMatch(text, /hx_live_testkey/);
  assert.equal(io.err.join(""), "");
  const envText = fs.readFileSync(path.join(root, ".env.local"), "utf8");
  assert.match(envText, /EXPO_PUBLIC_CAULDRON_KEY=hx_live_testkey/);
  assert.match(envText, /EXPO_PUBLIC_CAULDRON_HOST=http:\/\/ingest.test/);
  assert.doesNotMatch(envText, /^CAULDRON_KEY=/m);
  assert.equal(spawned[0].command, "rhumb");
  const pnpm = spawned.find((call) => call.command === "pnpm");
  const instrumented = spawned.find((call) => call.command === "opencode" && !planPrompt(call.args));
  assert.deepEqual(pnpm.args, ["install", "--ignore-scripts"]);
  assert.match(instrumented.args.at(-1), /process\.env\.EXPO_PUBLIC_CAULDRON_KEY/);
  assert.match(instrumented.args.at(-1), /\/chat/);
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
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, args });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0);
  const npm = spawned.find((call) => call.command === "npm");
  assert.deepEqual(npm.args, ["install", "--no-audit", "--no-fund", "--ignore-scripts"]);
});

test("init installs a Yarn 4 repository with skip-build instead of ignore-scripts", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-yarn4-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", packageManager: "yarn@4.18.0", dependencies: { vite: "6.0.0" } }),
  );
  fs.writeFileSync(path.join(root, "yarn.lock"), "# yarn lockfile v1\n");
  fs.writeFileSync(path.join(root, ".yarnrc.yml"), "nodeLinker: node-modules\n");
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: initFetch,
    lookupBin: async (name) => (name === "yarn" || name === "opencode" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, args, scripts: options.env.YARN_ENABLE_SCRIPTS });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0);
  const yarn = spawned.find((call) => call.command === "yarn");
  assert.deepEqual(yarn.args, ["install", "--mode=skip-build"]);
  assert.equal(yarn.scripts, "false");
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
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, args });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /pnpm is not on PATH/);
  assert.match(io.out.join(""), /✗  Installing packages/);
  assert.doesNotMatch(io.out.join(""), /Adding a track call/);
  assert.doesNotMatch(io.out.join(""), /✓  Finishing/);
  assert.deepEqual(spawned.map((call) => call.command), ["rhumb", "opencode"]);
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /VITE_CAULDRON_KEY=hx_live_testkey/);
  assert.ok(initFetch.calls.some((href) => href.endsWith("/grow/gateway-token/run_1/expire")));
});

test("init keeps rival instrumentation and only saves funnels when migration is declined", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-keep-rival-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { "posthog-js": "1.200.0" } }),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/analytics.ts"),
    'posthog.capture("old_event");\nposthog.capture("old_aha");\n',
  );
  const calls = [];
  const spawned = [];
  const questions = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url) => {
      const href = String(url);
      calls.push(href);
      if (href.endsWith("/auth/me")) return json(mePayload());
      if (href.endsWith("/product-dna")) return json(dnaPayload());
      if (href.endsWith("/journeys")) return json({ id: "journey_1" }, 201);
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) return json(gatewayToken());
      if (href.endsWith("/cauldron/stream") || href.endsWith("/cauldron/keys")) {
        return new Response("should not mint a key", { status: 500 });
      }
      return new Response("nope", { status: 404 });
    },
    lookupBin: async (name) => (name === "opencode" || name === "rhumb" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args, options) => {
      spawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd, {
          summary: "Keep PostHog.",
          ahaEnds: ["/chat"],
          events: [
            { name: "old_event", route: "/", why: "Existing PostHog event." },
            { name: "old_aha", route: "/chat", why: "Existing PostHog aha." },
          ],
          funnels: [sampleFunnel("old_event", "old_aha")],
        });
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: async (question) => {
      questions.push(question);
      if (question.startsWith("Select")) return "1";
      if (question.startsWith("Answer")) return "yes";
      if (question.includes("Migrate this repository")) return "no";
      return "yes";
    },
  });
  assert.equal(code, 0);
  assert.ok(questions.some((question) => question.includes("Found PostHog")));
  assert.equal(questions.some((question) => question.startsWith("Approve")), false);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.mode, "funnels-only");
  assert.equal(saved.migration, undefined);
  assert.deepEqual(spawned, ["rhumb", "opencode"]);
  assert.equal(calls.some((href) => href.endsWith("/cauldron/stream")), false);
  assert.equal(calls.some((href) => href.endsWith("/cauldron/keys")), false);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
  assert.equal(body.mode, "funnels-only");
  assert.equal(body.migrated, false);
  assert.equal(body.ingestUrl, null);
});

test("init --yes --keep-existing keeps rival instrumentation without prompting", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-keep-existing-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { "posthog-js": "1.200.0" } }),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src/analytics.ts"),
    'posthog.capture("old_event");\nposthog.capture("old_aha");\n',
  );
  const spawned = [];
  const io = capture();
  const code = await run(
    ["init", "--install-dir", root, "--yes", "--keep-existing", "--json"],
    {
      io: io.io,
      configFile: file,
      env: {},
      fetchImpl: async (url) => {
        const href = String(url);
        if (href.endsWith("/auth/me")) return json(mePayload());
        if (href.endsWith("/product-dna")) return json(dnaPayload());
        if (href.endsWith("/journeys")) return json({ id: "journey_1" }, 201);
        if (href.endsWith("/grow/funnels")) return savedFunnels();
        if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) return json(gatewayToken());
        if (href.endsWith("/cauldron/stream") || href.endsWith("/cauldron/keys")) {
          return new Response("should not mint a key", { status: 500 });
        }
        return new Response("nope", { status: 404 });
      },
      lookupBin: async (name) => (name === "opencode" || name === "rhumb" ? `/usr/bin/${name}` : null),
      spawnCommand: async (command, args, options) => {
        spawned.push(command);
        if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
        if (command === "opencode" && planPrompt(args)) {
          writeDraft(options.cwd, {
            summary: "Keep PostHog.",
            ahaEnds: ["/chat"],
            events: [
              { name: "old_event", route: "/", why: "Existing PostHog event." },
              { name: "old_aha", route: "/chat", why: "Existing PostHog aha." },
            ],
            funnels: [sampleFunnel("old_event", "old_aha")],
          });
          return { code: 0 };
        }
        return { code: 0 };
      },
      prompt: async () => {
        throw new Error("should not prompt");
      },
    },
  );
  assert.equal(code, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.mode, "funnels-only");
  assert.deepEqual(spawned, ["rhumb", "opencode"]);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
  assert.equal(body.mode, "funnels-only");
  assert.equal(body.migrated, false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("init migrates rival instrumentation and fills gaps when migration is accepted", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-migrate-rival-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { "posthog-js": "1.200.0" } }),
  );
  const calls = [];
  const spawned = [];
  const questions = [];
  let planPromptText = "";
  let installPromptText = "";
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl: async (url) => {
      const href = String(url);
      calls.push(href);
      if (href.endsWith("/auth/me")) return json(mePayload());
      if (href.endsWith("/product-dna")) return json(dnaPayload());
      if (href.endsWith("/journeys")) return json({ id: "journey_1" }, 201);
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
      if (href.endsWith("/cauldron/keys")) {
        return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
      }
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) return json(gatewayToken());
      return new Response("nope", { status: 404 });
    },
    lookupBin: async (name) =>
      name === "opencode" || name === "rhumb" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      spawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        planPromptText = String(args.at(-1));
        writeDraft(options.cwd, {
          summary: "Migrate PostHog to Cauldron.",
          ahaEnds: ["/chat"],
          events: [
            { name: "opened_app", route: "/", why: "The existing app event." },
            { name: "saw_answer", route: "/chat", why: "The existing answer event." },
          ],
          funnels: [sampleFunnel("opened_app", "saw_answer")],
          migration: {
            providers: ["posthog"],
            notes: ["Replace posthog.capture with cauldron.track."],
            gaps: ["deploy has no event today"],
            eventMap: [{ from: "posthog.capture('opened_app')", to: "cauldron.track('opened_app')" }],
          },
        });
        return { code: 0 };
      }
      if (command === "opencode") {
        installPromptText = String(args.at(-1));
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: async (question) => {
      questions.push(question);
      if (question.startsWith("Select")) return "1";
      if (question.startsWith("Answer")) return "yes";
      if (question.includes("Migrate this repository")) return "yes";
      return "yes";
    },
  });
  assert.equal(code, 0);
  assert.ok(questions.some((question) => question.includes("Found PostHog")));
  assert.equal(questions.some((question) => question.startsWith("Approve")), false);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.mode, "migrate");
  assert.equal(saved.migration.providers[0], "posthog");
  assert.match(planPromptText, /This repository already has instrumentation: PostHog/);
  assert.match(planPromptText, /migration/);
  assert.match(installPromptText, /Providers to migrate: posthog/);
  assert.match(installPromptText, /Migration note: Replace posthog\.capture/);
  assert.match(installPromptText, /Gap to fill: deploy has no event today/);
  assert.match(installPromptText, /Replace: posthog\.capture\('opened_app'\) -> cauldron\.track\('opened_app'\)/);
  assert.ok(spawned.includes("npm"));
  assert.ok(calls.some((href) => href.endsWith("/cauldron/stream")));
  assert.ok(calls.some((href) => href.endsWith("/cauldron/keys")));
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /CAULDRON_KEY=hx_live_testkey/);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
  assert.equal(body.mode, "migrate");
  assert.equal(body.migrated, true);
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
  if (href.endsWith("/auth/me")) return json(mePayload());
  if (href.endsWith("/product-dna")) return json(dnaPayload());
  if (href.endsWith("/journeys")) {
    return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
  }
  if (href.endsWith("/grow/funnels")) return savedFunnels();
  if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1", ingest_url: "http://ingest.test" });
  if (href.endsWith("/cauldron/keys")) {
    return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
  }
  if (href.endsWith("/grow/gateway-token")) {
    return json(gatewayToken());
  }
  if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
  return new Response("nope", { status: 404 });
}
initFetch.calls = [];

test("init does not set up analytics when the journey map is refused", async () => {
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
      if (href.endsWith("/auth/me")) return json(mePayload());
      if (href.endsWith("/product-dna")) return json(dnaPayload());
      if (href.endsWith("/grow/plan-requirements")) {
        return new Response("nope", { status: 404 });
      }
      if (href.endsWith("/journeys")) {
        return new Response(JSON.stringify({ detail: "no" }), {
          status: 422,
          headers: { "content-type": "application/json" },
        });
      }
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) {
        return json(gatewayToken());
      }
      return new Response("nope", { status: 500 });
    },
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /The journey map was not saved/);
  assert.match(io.out.join(""), /✗  Saving the route map/);
  assert.equal(io.err.join(""), "");
  assert.ok(calls.some((href) => href.endsWith("/journeys")));
  assert.ok(calls.some((href) => href.endsWith("/grow/gateway-token")));
  assert.ok(calls.some((href) => href.endsWith("/expire")));
  assert.equal(calls.some((href) => href.endsWith("/cauldron/stream")), false);
  assert.equal(calls.some((href) => href.endsWith("/cauldron/keys")), false);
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
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        return { code: 0, stdout: "plan draft\n" };
      }
      if (command === "opencode") return { code: 4, stdout: `${log}\nhx_run_testtoken\n` };
      return { code: 0, stdout: "added 1 package\n" };
    },
    prompt: approve,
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

test("init asks for a repository path when the link is declined", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-decline-repo-"));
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
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: initFetch,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command) => {
      spawned.push(command);
      return { code: 0, stdout: journeyStdout() };
    },
    prompt: async (question) => {
      if (question.startsWith("Select")) return "1";
      if (question.startsWith("Answer")) return "no";
      return "";
    },
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /Give me the path to the repository, or run grow init from inside it/);
  assert.deepEqual(spawned, []);
});

test("init instruments without asking to approve the plan", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-no-approval-"));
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
  const spawned = [];
  const questions = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: initFetch,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command, args, options) => {
      spawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: async (question) => {
      questions.push(question);
      if (question.startsWith("Select")) return "1";
      return "yes";
    },
  });
  assert.equal(code, 0);
  assert.equal(questions.some((question) => question.startsWith("Approve")), false);
  assert.deepEqual(spawned, ["rhumb", "opencode", "opencode"]);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.approved, true);
  assert.equal(saved.mode, "instrument");
});

test("init on a paid organization plans every journey and then instruments", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-"));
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
  const spawned = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.endsWith("/auth/me")) return json(mePayload("pro"));
      if (href.endsWith("/product-dna")) return json(dnaPayload("pro"));
      if (href.endsWith("/journeys")) return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
      if (href.endsWith("/cauldron/keys")) {
        return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
      }
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) {
        return json(gatewayToken());
      }
      return new Response("nope", { status: 404 });
    },
    lookupBin: async (name) => (name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, plan: planPrompt(args) });
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd, {
          summary: "Every journey.",
          ahaEnds: ["/chat"],
          events: [
            { name: "saw_answer", route: "/chat", why: "The chat answer." },
            { name: "deployment_completed", route: "/deploy", why: "The user deploys the project." },
          ],
          funnels: [sampleFunnel("saw_answer", "deployment_completed", "activation", "Answer then deploy")],
        });
        return { code: 0 };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          projects: [
            {
              framework: "expo-router",
              root: ".",
              ends: { "/chat": [["/chat"]], "/deploy": [["/deploy"]] },
              gaps: [],
            },
          ],
        }),
      };
    },
    prompt: approve,
  });
  assert.equal(code, 0);
  assert.equal(spawned[0].command, "rhumb");
  assert.equal(spawned.filter((call) => call.command === "opencode" && call.plan).length, 1);
  assert.equal(spawned.filter((call) => call.command === "opencode" && !call.plan).length, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.approved, true);
  assert.equal(saved.scope, "full");
  assert.deepEqual(
    saved.events.map((event) => event.route),
    ["/chat", "/deploy"],
  );
});

test("init resumes after the plan when Cauldron was unavailable", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-resume-"));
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
  let streamCalls = 0;
  const journeyPosts = [];
  const funnelPosts = [];
  const fetchImpl = async (url, request) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/product-dna")) return json(dnaPayload());
    if (href.endsWith("/journeys")) {
      if (request?.body) {
        journeyPosts.push(request.body);
        return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
      }
      return json({ id: null, document: null });
    }
    if (href.endsWith("/grow/funnels")) {
      funnelPosts.push(request?.body);
      return savedFunnels();
    }
    if (href.endsWith("/cauldron/stream")) {
      streamCalls += 1;
      if (streamCalls === 1) {
        return new Response(JSON.stringify({ detail: "Cauldron unavailable" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return json({ stream_id: "stream_1" });
    }
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) {
      return json(gatewayToken());
    }
    return new Response("nope", { status: 404 });
  };
  const firstSpawned = [];
  const first = capture();
  const firstCode = await run(["init", "--install-dir", root, "--yes"], {
    io: first.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) => (name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args, options) => {
      firstSpawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(firstCode, 1);
  assert.match(first.out.join(""), /Cauldron unavailable/);
  assert.deepEqual(firstSpawned, ["rhumb", "opencode"]);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.deepEqual(checkpoint.runs[0].completed, ["plan", "journey", "funnels"]);
  assert.equal(journeyPosts.length, 1);
  assert.equal(funnelPosts.length, 1);

  const secondSpawned = [];
  const questions = [];
  const second = capture();
  const secondCode = await run(["init", "--install-dir", root], {
    io: second.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) => (name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args) => {
      secondSpawned.push({ command, plan: planPrompt(args) });
      return { code: 0, stdout: "added 1 package\n" };
    },
    prompt: async (question) => {
      questions.push(question);
      return approve(question);
    },
  });
  assert.equal(secondCode, 0);
  assert.deepEqual(questions, []);
  assert.doesNotMatch(second.out.join(""), /Select a project/);
  assert.doesNotMatch(second.out.join(""), /Answer yes or no/);
  assert.equal(journeyPosts.length, 1);
  assert.equal(funnelPosts.length, 1);
  assert.equal(streamCalls, 2);
  assert.deepEqual(
    secondSpawned.map((call) => call.command),
    ["npm"],
  );
  assert.equal(secondSpawned.some((call) => call.plan), false);
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /VITE_CAULDRON_HOST=http:\/\/ingest.test/);
  assert.match(second.out.join(""), /Resuming the approved plan/);
  assert.match(second.out.join(""), /Already saved/);
  const secondCheckpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"),
  );
  assert.equal(secondCheckpoint.runs[0].completed.includes("track"), true);
  assert.equal(secondCheckpoint.runs[0].trackedEvents.length, 2);
});

test("init resumes a saved plan when the journey is already stored", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-legacy-"));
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
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix/grow-plan.json"),
    JSON.stringify({
      approved: true,
      scope: "full",
      planTier: "pro_plus",
      projectId: "proj_1",
      projectName: "Outline",
      summary: "Saved earlier.",
      events: [
        { name: "home_viewed", route: "/home", journey: "/ -> /home", why: "A teammate lands on home." },
        { name: "invite_sent", route: "/invite", journey: "/home -> /invite", why: "A teammate sends an invite." },
      ],
      funnels: [sampleFunnel("home_viewed", "invite_sent", "acquisition", "Invite a teammate")],
    }),
  );
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "outline", dependencies: { vite: "6.0.0" } }));
  writeTrackingSource(root, [{ name: "home_viewed" }, { name: "invite_sent" }]);
  const calls = [];
  const spawned = [];
  const questions = [];
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url, request) => {
      const href = String(url);
      calls.push({ href, body: request?.body });
      if (href.endsWith("/auth/me")) return json(mePayload("pro_plus"));
      if (href.endsWith("/journeys") && !request?.body) {
        return json({ id: "journey_1", source: "init", document: JSON.parse(journeyStdout()) });
      }
      if (href.endsWith("/grow/funnels")) return savedFunnels();
      if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
      if (href.endsWith("/cauldron/keys")) {
        return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
      }
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) {
        return json(gatewayToken());
      }
      return new Response("nope", { status: 404 });
    },
    lookupBin: async (name) => (name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args) => {
      spawned.push({ command, plan: planPrompt(args) });
      return { code: 0 };
    },
    prompt: async (question) => {
      questions.push(question);
      return approve(question);
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(questions, []);
  assert.equal(spawned.some((call) => call.command === "rhumb"), false);
  assert.equal(spawned.some((call) => call.plan), false);
  assert.equal(calls.some((call) => call.href.endsWith("/journeys") && call.body), false);
  assert.equal(calls.some((call) => call.href.endsWith("/product-dna")), false);
  assert.ok(calls.some((call) => call.href.endsWith("/cauldron/stream")));
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.resumed, true);
  assert.equal(body.ok, true);
});

test("init prints catalog ids when funnel upload is ambiguous", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-funnels-"));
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
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.endsWith("/auth/me")) return json(mePayload());
      if (href.endsWith("/product-dna")) return json(dnaPayload());
      if (href.endsWith("/journeys")) return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
      if (href.endsWith("/grow/funnels")) {
        return savedFunnels(
          {
            error: "catalog_ambiguous",
            detail: "This project has more than one analytics catalog: cat_a, cat_b",
            catalog_ids: ["cat_a", "cat_b"],
          },
          409,
        );
      }
      if (href.endsWith("/grow/gateway-token") || href.endsWith("/expire")) return json(gatewayToken());
      return new Response("nope", { status: 404 });
    },
    lookupBin: async (name) => (name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null),
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) writeDraft(options.cwd);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  assert.match(io.out.join(""), /cat_a, cat_b/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.deepEqual(checkpoint.runs[0].completed, ["plan", "journey"]);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-doctor-"));
  const file = path.join(root, "grow.json");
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
    env: {
      HELIX_RHUMB_VENV: path.join(root, "rhumb-cache"),
      HELIX_RHUMB_BASE: path.join(root, "rhumb-base"),
    },
    lookupBin: async () => null,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.ok(body.checks.some((check) => check.name === "Session" && check.state === "missing"));
  assert.ok(body.checks.some((check) => check.name === "Rhumb" && check.state === "warn"));
  assert.ok(body.checks.some((check) => check.name === "Cauldron ingest" && check.state === "later"));
  assert.deepEqual(calls, ["http://engine.test/health"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("launch writes the engine model config unchanged", async () => {
  const providers = {
    acme: {
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://proxy.test/v1", apiKey: "{env:ACME_API_KEY}" },
      models: { "acme-1": { name: "acme-1" } },
    },
  };
  let seen;
  const result = await launchOpenCode({
    cwd: os.tmpdir(),
    env: { ANTHROPIC_API_KEY: "sk-ant-user", DEEPSEEK_API_KEY: "sk-ds-user", PATH: "/usr/bin" },
    model: "acme/acme-1",
    providers,
    apiKeyEnv: "ACME_API_KEY",
    clearEnv: ["ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY"],
    token: "hx_run_secret",
    prompt: "install",
    spawnCommand: async (_command, args, options) => {
      seen = {
        args,
        env: options.env,
        config: JSON.parse(fs.readFileSync(options.env.OPENCODE_CONFIG, "utf8")),
      };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(result.code, 0);
  assert.equal(seen.args[4], "acme/acme-1");
  assert.equal(seen.config.model, "acme/acme-1");
  assert.equal(seen.config.small_model, "acme/acme-1");
  assert.deepEqual(seen.config.providers, providers);
  assert.equal(seen.env.ACME_API_KEY, "hx_run_secret");
  assert.equal(seen.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(seen.env.DEEPSEEK_API_KEY, undefined);
});

test("the launch config denies actions a repository could ask for", () => {
  const config = opencodeConfig("acme/acme-1", {}, { stage: "plan", planFile: ".helix/grow-plan.json" });
  const rules = config.permissions;
  const denies = (action) =>
    rules.some((rule) => rule.action === action && rule.resource === "*" && rule.effect === "deny");
  for (const action of ["shell", "webfetch", "websearch", "skill", "subagent", "external_directory"]) {
    assert.ok(denies(action), `${action} should be denied`);
  }
  assert.deepEqual(rules.at(-1), {
    action: "edit",
    resource: ".helix/grow-plan.json",
    effect: "allow",
  });
  assert.ok(
    rules.some((rule) => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny"),
    "planning denies edits outside the plan file",
  );
});

test("the track config allows source edits but never env files", () => {
  const rules = opencodeConfig("acme/acme-1", {}, { stage: "track" }).permissions;
  const editFor = (resource) =>
    rules.filter((rule) => rule.action === "edit" && rule.resource === resource).at(-1)?.effect;
  assert.equal(editFor("*"), "allow");
  assert.equal(editFor(".env*"), "deny");
  assert.equal(editFor("*.env*"), "deny");
  assert.ok(rules.some((rule) => rule.action === "shell" && rule.effect === "deny"));
});

test("the launch isolates the run from repository config and instructions", async () => {
  let seen;
  await launchOpenCode({
    cwd: os.tmpdir(),
    env: { PATH: "/usr/bin", PWD: "/some/other/repo" },
    model: "acme/acme-1",
    providers: {},
    apiKeyEnv: "ACME_API_KEY",
    token: "hx_run_secret",
    prompt: "plan",
    stage: "plan",
    spawnCommand: async (_command, _args, options) => {
      seen = {
        cwd: options.cwd,
        env: options.env,
        configDir: options.env.OPENCODE_CONFIG_DIR,
        config: JSON.parse(fs.readFileSync(options.env.OPENCODE_CONFIG, "utf8")),
      };
      return { code: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(seen.cwd, os.tmpdir());
  assert.equal(seen.env.PWD, os.tmpdir());
  assert.notEqual(seen.env.PWD, "/some/other/repo");
  assert.equal(seen.env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
  assert.equal(seen.env.OPENCODE_DISABLE_CLAUDE_CODE, "1");
  assert.ok(seen.configDir);
  assert.notEqual(seen.configDir, process.env.OPENCODE_CONFIG_DIR);
  assert.ok(seen.config.permissions.length > 0);
});

test("captureSpawn points PWD at the child cwd", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-pwd-"));
  const result = await captureSpawn(
    process.execPath,
    ["-e", "process.stdout.write(process.env.PWD ?? '')"],
    { cwd: dir, env: { PWD: "/some/other/repo" } },
  );
  assert.equal(result.code, 0);
  assert.equal(result.stdout, dir);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("exp list and show resolve a letter code to its int id", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-"));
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
  const cards = {
    cards: [
      {
        int_id: 4,
        code: "A1",
        title: "Ask for a workspace name",
        status: "ready",
        bucket: "Activation",
        catalog_id: "cat_1",
        hypothesis: "A name before the tour finishes setup more often.",
        control: "The tour starts immediately.",
        variant: "One field, then the tour.",
        metric: "user_signed_up → workspace_created · expect up",
        readout: "About 2 weeks",
      },
      {
        int_id: 5,
        code: "I1",
        title: "Shorten the invite",
        status: "thin",
        bucket: "Acquisition",
        catalog_id: "cat_1",
        hypothesis: "A shorter invite is accepted more often.",
        control: "The current invite.",
        variant: "One line and a button.",
        metric: "teammate_invite_sent → teammate_invite_accepted · expect up",
        readout: "About 10 weeks",
        hold: "Waiting for more invites.",
      },
    ],
  };
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json(cards);
    return new Response("nope", { status: 404 });
  };
  const listed = capture();
  const listCode = await run(["exp", "list"], {
    io: listed.io,
    configFile: file,
    env: {},
    fetchImpl,
  });
  assert.equal(listCode, 0);
  assert.match(listed.out.join(""), /A1\s+Activation\s+ready\s+Ask for a workspace name/);
  assert.match(listed.out.join(""), /I1\s+Acquisition\s+thin\s+Shorten the invite/);

  const shown = capture();
  const showCode = await run(["exp", "show", "a1", "--json"], {
    io: shown.io,
    configFile: file,
    env: {},
    fetchImpl,
  });
  assert.equal(showCode, 0);
  const body = JSON.parse(shown.out.join(""));
  assert.equal(body.card.code, "A1");
  assert.equal(body.card.intId, 4);

  const missing = capture();
  const missingCode = await run(["exp", "show", "R1"], {
    io: missing.io,
    configFile: file,
    env: {},
    fetchImpl,
  });
  assert.equal(missingCode, 1);
  assert.match(missing.err.join(""), /No experiment R1/);
  fs.rmSync(root, { recursive: true, force: true });
});

function experimentCards(overrides = {}) {
  return [
    {
      id: "card_a1",
      int_id: 4,
      experiment_id: "4",
      code: "A1",
      title: "Fix the activation gate",
      status: "ready",
      bucket: "Activation",
      catalog_id: "cat_1",
      hypothesis: "A clearer first step activates more teams.",
      control: "The current first step.",
      variant: "One field, then the tour.",
      metric: "workspace_created · expect up",
      metric_event: "workspace_created",
      expect: "up",
      readout: "About 2 weeks",
      ...overrides,
    },
    {
      id: "card_i1",
      int_id: 5,
      experiment_id: "5",
      code: "I1",
      title: "Shorten the invite",
      status: "thin",
      bucket: "Acquisition",
      catalog_id: "cat_1",
      hypothesis: "A shorter invite is accepted more often.",
      control: "The current invite.",
      variant: "One line and a button.",
      metric: "teammate_invite_accepted · expect up",
      metric_event: "teammate_invite_accepted",
      expect: "up",
      readout: "About 10 weeks",
      hold: "Waiting for more invites.",
    },
  ];
}

function writeExperimentDraft(cwd, prompt = "") {
  const match = /Write only (\S+)/.exec(prompt);
  const relative = match ? match[1].replace(/[.,;:]+$/, "") : ".helix/grow-experiment-4-plan.json";
  const file = path.join(cwd, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      summary: "One field before the tour should lift workspace creation.",
      venue: "/onboarding",
      exposure: "app/onboarding/page.tsx",
      metric: "app/api/workspaces/route.ts",
      change: "Replace the multi-step intro with one workspace name field, then the tour.",
      files: ["app/onboarding/page.tsx", "app/api/workspaces/route.ts"],
    }),
  );
}

function experimentPrompt(args) {
  return String(args?.at(-1) ?? "");
}

function withGit(base, options = {}) {
  const calls = [];
  const sha = options.sha ?? "0123456789abcdef0123456789abcdef01234567";
  const currentBranch = options.currentBranch ?? "main";
  const spawn = async (command, args, env) => {
    if (command !== "git") {
      if (!base) throw new Error(`unexpected ${command}`);
      return base(command, args, env);
    }
    const line = args.join(" ");
    calls.push({ args, cwd: env.cwd });
    if (line === "rev-parse --is-inside-work-tree") return { code: 0, stdout: "true\n" };
    if (line.startsWith("check-ref-format --branch")) return { code: 0, stdout: `${args.at(-1)}\n` };
    if (line === "rev-parse --abbrev-ref HEAD") return { code: 0, stdout: `${currentBranch}\n` };
    if (line.startsWith("rev-parse --verify --quiet refs/heads/")) {
      return { code: options.branchExists ? 0 : 1, stdout: "" };
    }
    if (line.startsWith("ls-remote --heads origin refs/heads/")) {
      const ref = args.at(-1);
      return {
        code: 0,
        stdout: options.remoteBranch ? `${sha}\t${ref}\n` : "",
      };
    }
    if (line.startsWith("fetch --depth 1 origin refs/heads/")) {
      return { code: 0, stdout: "" };
    }
    if (line.startsWith("checkout --quiet -B")) return { code: 0, stdout: "" };
    if (line.startsWith("checkout -b")) return { code: 0, stdout: "" };
    if (line === "status --porcelain") {
      return { code: 0, stdout: options.clean ? "" : " M app/evaluate/new/page.tsx\n" };
    }
    if (line === "add -A") return { code: 0, stdout: "" };
    if (line.startsWith("commit -m")) return { code: 0, stdout: "" };
    if (line === "rev-parse HEAD") return { code: 0, stdout: `${sha}\n` };
    if (line === "show --pretty=format: --name-only HEAD") {
      return { code: 0, stdout: "app/evaluate/new/page.tsx\nlib/analytics.ts\n" };
    }
    return { code: 0, stdout: "" };
  };
  return { calls, spawn, sha };
}

function experimentRunResponse() {
  return json(
    {
      id: "11111111-1111-4111-8111-111111111111",
      status: "implemented",
      branch: "helix/experiment-a1",
      commit: "0123456789abcdef0123456789abcdef01234567",
      pr_number: null,
      pr_url: null,
      created_at: "2026-12-11T00:00:00Z",
      updated_at: "2026-12-11T00:00:00Z",
    },
    201,
  );
}

test("exp implement writes exposure and the metric call for a ready card", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-impl-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const seen = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    seen.push({ href, body: init?.body });
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    if (href.endsWith("/journeys")) {
      return json({ id: "journey_1", captured_at: "2026-12-04T12:30:00Z" }, 201);
    }
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/gateway-token")) return json(gatewayToken());
    if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
    if (href.endsWith("/projects/proj_1/experiments/4/runs")) return experimentRunResponse();
    return new Response("nope", { status: 404 });
  };
  const spawned = [];
  const spawnCommand = async (command, args, options) => {
    const record = { command, args, env: options.env };
    if (command === "opencode") {
      record.config = JSON.parse(fs.readFileSync(options.env.OPENCODE_CONFIG, "utf8"));
    }
    spawned.push(record);
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      const prompt = experimentPrompt(args);
      if (prompt.startsWith("Draft an experiment plan")) writeExperimentDraft(options.cwd, prompt);
      return { code: 0, stdout: "OPENCODE TRACE hx_live_testkey\n" };
    }
    return { code: 0, stdout: "npm http fetch log\n" };
  };
  const git = withGit(spawnCommand);

  const io = capture();
  const code = await run(["exp", "implement", "a1", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: { PATH: "/usr/bin" },
    fetchImpl,
    lookupBin: async (name) =>
      name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: git.spawn,
  });

  assert.equal(code, 0, `${io.out.join("")}\n${io.err.join("")}`);
  assert.match(
    fs.readFileSync(path.join(root, ".env.local"), "utf8"),
    /CAULDRON_KEY=hx_live_testkey/,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies[
      "helix-cauldron"
    ],
    "0.2.0",
  );
  const plan = JSON.parse(
    fs.readFileSync(path.join(root, ".helix", "grow-experiment-4-plan.json"), "utf8"),
  );
  assert.equal(plan.venue, "/onboarding");

  const uploaded = seen.find((call) => call.href.endsWith("/journeys"));
  assert.deepEqual(JSON.parse(uploaded.body), {
    source: "experiment",
    document: JSON.parse(journeyStdout()),
  });
  const gateways = seen.filter((call) => call.href.endsWith("/grow/gateway-token"));
  assert.equal(gateways.length, 2);
  for (const gateway of gateways) {
    const body = JSON.parse(gateway.body);
    assert.equal(body.purpose, "experiment");
    assert.equal(body.experiment_id, "4");
  }
  assert.equal(
    seen.filter((call) => call.href.endsWith("/grow/gateway-token/run_1/expire")).length,
    2,
  );
  assert.ok(seen.indexOf(uploaded) < seen.indexOf(gateways[0]));
  assert.ok(seen.indexOf(gateways[0]) < seen.indexOf(gateways[1]));

  const planCall = spawned.find(
    (call) =>
      call.command === "opencode" &&
      experimentPrompt(call.args).startsWith("Draft an experiment plan"),
  );
  const implementCall = spawned.find(
    (call) =>
      call.command === "opencode" &&
      experimentPrompt(call.args).startsWith("Implement experiment A1"),
  );
  assert.ok(planCall);
  assert.ok(implementCall);
  assert.ok(spawned.indexOf(planCall) < spawned.indexOf(implementCall));
  assert.match(experimentPrompt(implementCall.args), /Experiment id: "4"/);
  assert.match(experimentPrompt(implementCall.args), /client\.exposure\("4"/);
  assert.match(experimentPrompt(implementCall.args), /client\.track\("workspace_created"\)/);
  assert.match(experimentPrompt(implementCall.args), /"control" and "treatment"/);
  assert.match(experimentPrompt(implementCall.args), /FNV-1a/);
  assert.match(experimentPrompt(implementCall.args), /installed in node_modules/);
  assert.doesNotMatch(experimentPrompt(implementCall.args), /hx_live|hx_run/);
  assert.equal(implementCall.env.ANTHROPIC_API_KEY, "hx_run_testtoken");
  assert.doesNotMatch(JSON.stringify(implementCall.config), /hx_live|hx_run/);

  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix", "grow-checkpoint.json"), "utf8"),
  );
  const savedRun = checkpoint.runs.find((item) => item.implementation === "experiment");
  assert.equal(savedRun.id, "4");
  assert.equal(savedRun.projectId, "proj_1");
  assert.deepEqual(savedRun.completed, [
    "plan",
    "journey",
    "analytics",
    "sdk",
    "install",
    "track",
    "commit",
    "report",
  ]);
  assert.equal(savedRun.branch, "helix/experiment-a1");
  assert.equal(savedRun.commit, git.sha);
  assert.ok(
    git.calls.some((call) => call.args.join(" ") === "checkout -b helix/experiment-a1"),
  );
  assert.ok(git.calls.some((call) => call.args.join(" ").startsWith("commit -m")));
  const reported = seen.find(
    (call) => call.href.endsWith("/projects/proj_1/experiments/4/runs"),
  );
  assert.ok(reported);
  const reportBody = JSON.parse(reported.body);
  assert.equal(reportBody.status, "implemented");
  assert.equal(reportBody.gateway_run_id, "run_1");
  assert.equal(reportBody.branch, "helix/experiment-a1");
  assert.equal(reportBody.commit, git.sha);
  assert.deepEqual(reportBody.files, ["app/evaluate/new/page.tsx", "lib/analytics.ts"]);

  const output = JSON.parse(io.out.join(""));
  assert.equal(output.ok, true);
  assert.equal(output.experiment.code, "A1");
  assert.equal(output.experiment.experimentId, "4");
  assert.equal(output.plan.venue, "/onboarding");
  assert.equal(output.implementation.branch, "helix/experiment-a1");
  assert.equal(output.implementation.commit, git.sha);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp implement refuses a card that is not ready", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-thin-"));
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
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    return new Response("nope", { status: 404 });
  };
  const spawned = [];
  const io = capture();
  const code = await run(["exp", "implement", "I1", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command, args) => {
      spawned.push(command);
      return { code: 0 };
    },
  });
  assert.equal(code, 1);
  assert.match(io.err.join(""), /Experiment I1 is thin/);
  assert.deepEqual(spawned, []);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp implement refuses a branch that already exists", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-branch-"));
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
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    return new Response("nope", { status: 404 });
  };
  const git = withGit(null, { branchExists: true });
  const io = capture();
  const code = await run(
    ["exp", "implement", "A1", "--install-dir", root, "--branch", "helix/taken"],
    {
      io: io.io,
      configFile: file,
      env: {},
      fetchImpl,
      lookupBin: async () => "/usr/bin/opencode",
      spawnCommand: git.spawn,
    },
  );
  assert.equal(code, 1);
  assert.match(io.err.join(""), /Branch helix\/taken already exists/);
  assert.equal(git.calls.some((call) => call.args[0] === "checkout"), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp implement rejects an unknown card id", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-missing-"));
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
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    return new Response("nope", { status: 404 });
  };
  const io = capture();
  const code = await run(["exp", "implement", "R9", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
  });
  assert.equal(code, 1);
  assert.match(io.err.join(""), /No experiment R9/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp implement resumes after the finished step without touching the repo", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-resume-"));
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
  fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix", "grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "experiment",
          id: "4",
          projectId: "proj_1",
          completed: [
            "plan",
            "journey",
            "analytics",
            "sdk",
            "install",
            "track",
            "commit",
            "report",
          ],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "A saved map",
          branch: "helix/experiment-a1",
          commit: "abcdef0123456789abcdef0123456789abcdef01",
          gatewayRunId: "run_1",
        },
      ],
    }),
  );
  const seen = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    seen.push(href);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) {
      return json({ cards: experimentCards({ status: "thin", hold: "Waiting for more people." }) });
    }
    return new Response("nope", { status: 404 });
  };
  const spawned = [];
  const io = capture();
  const code = await run(["exp", "implement", "4", "--install-dir", root, "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command) => {
      spawned.push(command);
      return { code: 0 };
    },
  });
  assert.equal(code, 0);
  assert.deepEqual(spawned, []);
  assert.deepEqual(
    seen.filter((href) => !href.endsWith("/auth/me") && !href.endsWith("/experiments")),
    [],
  );
  const output = JSON.parse(io.out.join(""));
  assert.equal(output.resumed, true);
  assert.equal(output.experiment.code, "A1");
  assert.equal(output.implementation.status, "implemented");
  assert.equal(output.implementation.branch, "helix/experiment-a1");
  assert.equal(output.implementation.commit, "abcdef0123456789abcdef0123456789abcdef01");
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp implement asks for an id when several cards are stored", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-many-"));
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
  const fetchImpl = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    return new Response("nope", { status: 404 });
  };
  const io = capture();
  const code = await run(["exp", "implement", "--install-dir", root], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
  });
  assert.equal(code, 1);
  assert.match(io.err.join(""), /Pass an experiment id/);
  assert.match(io.err.join(""), /A1, I1/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp implement reuses a working Cauldron key instead of minting another", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-key-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0", "helix-cauldron": "0.2.0" } }),
  );
  fs.writeFileSync(
    path.join(root, ".env.local"),
    "CAULDRON_KEY=hx_live_existing\nCAULDRON_HOST=http://ingest.test\n",
  );
  fs.mkdirSync(path.join(root, ".helix", "cauldron"), { recursive: true });
  fs.writeFileSync(path.join(root, ".helix", "cauldron", "package.json"), "{}");
  fs.mkdirSync(path.join(root, "node_modules", "@helix", "cauldron"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix", "grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "experiment",
          id: "4",
          projectId: "proj_1",
          completed: ["journey", "sdk", "install"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "A saved map",
        },
      ],
    }),
  );

  const seen = [];
  const fetchImpl = async (url, init) => {
    const href = String(url);
    seen.push({ href, body: init?.body });
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    if (href.endsWith("/cauldron/stream") || href.endsWith("/cauldron/keys")) {
      return new Response("should not mint", { status: 500 });
    }
    if (href.endsWith("/grow/gateway-token")) return json(gatewayToken());
    if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
    if (href.endsWith("/projects/proj_1/experiments/4/runs")) return experimentRunResponse();
    return new Response("nope", { status: 404 });
  };
  const spawnCommand = async (command, args, options) => {
    if (command === "rhumb") throw new Error("the saved map should be reused");
    if (command === "opencode") {
      const prompt = experimentPrompt(args);
      if (prompt.startsWith("Draft an experiment plan")) writeExperimentDraft(options.cwd, prompt);
      return { code: 0, stdout: "" };
    }
    throw new Error(`unexpected ${command}`);
  };
  const git = withGit(spawnCommand);

  const io = capture();
  const code = await run(
    ["exp", "implement", "A1", "--install-dir", root, "--json", "--branch", "helix/custom-a1"],
    {
      io: io.io,
      configFile: file,
      env: {},
      fetchImpl,
      lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
      spawnCommand: git.spawn,
    },
  );
  assert.equal(code, 0, `${io.out.join("")}\n${io.err.join("")}`);
  assert.equal(
    seen.some((call) => call.href.endsWith("/cauldron/keys") || call.href.endsWith("/cauldron/stream")),
    false,
  );
  const checkpoint = JSON.parse(
    fs.readFileSync(path.join(root, ".helix", "grow-checkpoint.json"), "utf8"),
  );
  const saved = checkpoint.runs.find((item) => item.implementation === "experiment");
  assert.ok(saved.completed.includes("analytics"));
  assert.ok(saved.completed.includes("commit"));
  assert.ok(saved.completed.includes("report"));
  assert.equal(saved.branch, "helix/custom-a1");
  assert.equal(saved.commit, git.sha);
  assert.ok(git.calls.some((call) => call.args.join(" ") === "checkout -b helix/custom-a1"));
  assert.ok(seen.some((call) => call.href.endsWith("/projects/proj_1/experiments/4/runs")));
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /CAULDRON_KEY=hx_live_existing/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("exp cloud implements a card from the sandbox and writes result.json", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-cloud-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const cardFile = path.join(root, "card.json");
  fs.writeFileSync(cardFile, JSON.stringify(experimentCards()[0]));
  const resultFile = path.join(root, "result.json");
  const spawned = [];
  const spawnCommand = async (command, args, options) => {
    spawned.push({ command, args, env: options.env });
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      const prompt = experimentPrompt(args);
      if (prompt.startsWith("Draft an experiment plan")) {
        writeExperimentDraft(options.cwd, prompt);
      }
      return { code: 0, stdout: "OPENCODE TRACE hx_run_cloud\n" };
    }
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand);
  const io = capture();
  const code = await run(
    ["exp", "cloud", "--install-dir", root, "--json", "--branch", "helix/experiment-a1"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_CARD_FILE: cardFile,
        HELIX_GATEWAY_TOKEN: "hx_run_cloud",
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_cloud",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: ["DEEPSEEK_API_KEY"],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
    },
  );

  assert.equal(code, 0);
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "implemented");
  assert.equal(result.branch, "helix/experiment-a1");
  assert.equal(result.commit, git.sha);
  assert.ok(
    git.calls.some((call) =>
      call.args.join(" ").startsWith("push origin HEAD:refs/heads/helix/experiment-a1"),
    ),
  );
});

test("exp cloud reuses a stored plan and skips the plan stage", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-stored-plan-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const cardFile = path.join(root, "card.json");
  fs.writeFileSync(
    cardFile,
    JSON.stringify(
      experimentCards({
        plan: {
          summary: "Stored summary lifts workspace creation.",
          venue: "/onboarding",
          exposure: "app/onboarding/page.tsx",
          metric: "app/api/workspaces/route.ts",
          change: "Replace the intro with one field.",
          files: ["app/onboarding/page.tsx"],
        },
      })[0],
    ),
  );
  const resultFile = path.join(root, "result.json");
  const prompts = [];
  const spawnCommand = async (command, args, options) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      prompts.push(experimentPrompt(args));
      return { code: 0, stdout: "OPENCODE TRACE hx_run_stored\n" };
    }
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand);
  const io = capture();
  const code = await run(
    ["exp", "cloud", "--install-dir", root, "--json", "--branch", "helix/experiment-a1"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_CARD_FILE: cardFile,
        HELIX_GATEWAY_TOKEN: "hx_run_stored",
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_stored",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: ["DEEPSEEK_API_KEY"],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
    },
  );

  assert.equal(code, 0, `${io.out.join("")}\n${io.err.join("")}`);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /^Implement experiment A1/);
  assert.match(prompts[0], /Replace the intro with one field\./);
  assert.match(prompts[0], /Venue: \/onboarding/);
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "implemented");
  assert.equal(result.summary, "Stored summary lifts workspace creation.");
});

test("exp fix applies gaps on a stacked branch and writes result.json", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-fix-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const resultFile = path.join(root, "result.json");
  const spawned = [];
  const spawnCommand = async (command, args, options) => {
    spawned.push({ command, args, env: options.env });
    if (command === "opencode") return { code: 0, stdout: "OPENCODE TRACE hx_run_fix\n" };
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand);
  const io = capture();
  const code = await run(
    ["exp", "fix", "--install-dir", root, "--json", "--branch", "helix/fix-pr-7"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_GATEWAY_TOKEN: "hx_run_fix",
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_fix",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: ["DEEPSEEK_API_KEY"],
          opencode: gatewayToken().opencode,
        }),
        HELIX_FIX_GAPS: JSON.stringify({
          pr_number: 7,
          head_ref: "feature/x",
          missing_plan_events: ["checkout"],
          missing_card_events: ["workspace_created"],
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
    },
  );

  assert.equal(code, 0);
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "implemented");
  assert.equal(result.branch, "helix/fix-pr-7");
  assert.equal(result.commit, git.sha);
  assert.deepEqual(result.events_added, ["checkout", "workspace_created"]);
  assert.ok(
    git.calls.some((call) =>
      call.args.join(" ").startsWith("push origin HEAD:refs/heads/helix/fix-pr-7"),
    ),
  );
  const opencode = spawned.find((item) => item.command === "opencode");
  assert.ok(opencode);
  assert.ok(String(opencode.args.at(-1)).includes("checkout"));
});

test("init installs the pinned SDK spec", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-sdk-spec-"));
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
  const spawned = [];
  const spawnCommand = async (command, args, options) => {
    spawned.push(command);
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode" && planPrompt(args)) {
      writeDraft(options.cwd);
      return { code: 0, stdout: "" };
    }
    return { code: 0, stdout: "" };
  };

  const output = capture();
  const code = await run(["init", "--install-dir", root, "--json"], {
    io: output.io,
    configFile: file,
    env: { PATH: "/usr/bin", HELIX_CAULDRON_SDK_SPEC: "helix-cauldron@0.2.0" },
    fetchImpl: readyFetch(mePayload()),
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand,
    prompt: approve,
  });

  assert.equal(code, 0);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.dependencies["helix-cauldron"], "0.2.0");
  assert.equal(fs.existsSync(path.join(root, ".helix", "cauldron")), false);
  assert.ok(spawned.includes("npm"));
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /CAULDRON_KEY=hx_live_testkey/);
});

test("exp implement re-keys a repository that was instrumented against a local engine", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-exp-rekey-"));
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
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0", "helix-cauldron": "0.2.0" } }),
  );
  fs.writeFileSync(
    path.join(root, ".env.local"),
    "CAULDRON_KEY=hx_live_local\nCAULDRON_HOST=http://127.0.0.1:8091\n",
  );
  fs.mkdirSync(path.join(root, ".helix", "cauldron"), { recursive: true });
  fs.writeFileSync(path.join(root, ".helix", "cauldron", "package.json"), "{}");
  fs.mkdirSync(path.join(root, "node_modules", "@helix", "cauldron"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".helix", "grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "experiment",
          id: "4",
          projectId: "proj_1",
          completed: ["journey", "analytics", "sdk", "install"],
          journeyDocument: JSON.parse(journeyStdout()),
          journeyBrief: "A saved map",
        },
      ],
    }),
  );

  const seen = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    seen.push(href);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/projects/proj_1/experiments")) return json({ cards: experimentCards() });
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_cloud", prefix: "hx_live_cl", ingest_url: "http://127.0.0.1:8091" });
    }
    if (href.endsWith("/grow/gateway-token")) return json(gatewayToken());
    if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
    if (href.endsWith("/projects/proj_1/experiments/4/runs")) return experimentRunResponse();
    return new Response("nope", { status: 404 });
  };
  const spawnCommand = async (command, args, options) => {
    if (command === "rhumb") throw new Error("the saved map should be reused");
    if (command === "opencode") {
      const prompt = experimentPrompt(args);
      if (prompt.startsWith("Draft an experiment plan")) writeExperimentDraft(options.cwd, prompt);
      return { code: 0, stdout: "" };
    }
    throw new Error(`unexpected ${command}`);
  };
  const git = withGit(spawnCommand);

  const io = capture();
  const code = await run(
    ["exp", "implement", "A1", "--install-dir", root, "--json", "--branch", "helix/custom-a1"],
    {
      io: io.io,
      configFile: file,
      env: {},
      fetchImpl,
      lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
      spawnCommand: git.spawn,
    },
  );
  assert.equal(code, 0, `${io.out.join("")}\n${io.err.join("")}`);
  assert.ok(seen.some((href) => href.endsWith("/cauldron/keys")));
  const envText = fs.readFileSync(path.join(root, ".env.local"), "utf8");
  assert.match(envText, /CAULDRON_KEY=hx_live_cloud/);
  assert.match(envText, /CAULDRON_HOST=https:\/\/helix-cauldron-ingest\.wekan\.company/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("init --cloud plans and instruments from the sandbox plan", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-cloud-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const resultFile = path.join(root, "result.json");
  const spawnCommand = async (command, args, options) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      writeTrackingSource(options.cwd, ["signup", "workspace_created"]);
      return { code: 0, stdout: "OPENCODE TRACE hx_run_init\n" };
    }
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand);
  const io = capture();
  const code = await run(
    ["init", "--cloud", "--install-dir", root, "--json", "--branch", "helix/instrumentation-test"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "Nitro Stack",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({ complete: true, answers: { product_name: "Nitro" } }),
        HELIX_PLAN_JSON: JSON.stringify({
          events: ["signup", "workspace_created"],
          funnels: [
            {
              bucket: "activation",
              label: "Signup to workspace",
              steps: [
                { event: "signup", label: "Signup", role: "entry" },
                { event: "workspace_created", label: "Workspace", role: "aha" },
              ],
            },
          ],
        }),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: ["DEEPSEEK_API_KEY"],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) =>
        name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    },
  );

  assert.equal(code, 0, io.err.join(""));
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "implemented");
  assert.equal(result.branch, "helix/instrumentation-test");
  assert.equal(result.commit, git.sha);
  assert.deepEqual(
    result.plan.events.map((event) => event.name),
    ["signup", "workspace_created"],
  );
  assert.ok(
    git.calls.some((call) =>
      call.args.join(" ").startsWith("push origin HEAD:refs/heads/helix/instrumentation-test"),
    ),
  );
});

test("init --cloud reuses the existing branch when there is nothing new to commit", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-cloud-reuse-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const resultFile = path.join(root, "result.json");
  const spawnCommand = async (command, args, options) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      writeTrackingSource(options.cwd, ["signup", "workspace_created"]);
      return { code: 0, stdout: "OPENCODE TRACE hx_run_init\n" };
    }
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand, { clean: true, remoteBranch: true });
  const io = capture();
  const code = await run(
    ["init", "--cloud", "--install-dir", root, "--json", "--branch", "helix/instrumentation-test"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "Nitro Stack",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({ complete: true, answers: { product_name: "Nitro" } }),
        HELIX_PLAN_JSON: JSON.stringify({
          events: ["signup", "workspace_created"],
          funnels: [
            {
              bucket: "activation",
              label: "Signup to workspace",
              steps: [
                { event: "signup", label: "Signup", role: "entry" },
                { event: "workspace_created", label: "Workspace", role: "aha" },
              ],
            },
          ],
        }),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: [],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) =>
        name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    },
  );

  assert.equal(code, 0, io.err.join(""));
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "unchanged");
  assert.equal(result.branch, "helix/instrumentation-test");
  assert.equal(result.commit, git.sha);
  assert.ok(
    git.calls.some((call) =>
      call.args.join(" ").startsWith("ls-remote --heads origin refs/heads/helix/instrumentation-test"),
    ),
  );
  assert.equal(
    git.calls.some((call) =>
      call.args.join(" ").startsWith("push origin HEAD:refs/heads/helix/instrumentation-test"),
    ),
    false,
  );
});

function deterministicCloudPlan() {
  return {
    approved: true,
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "pro",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Instrument signup and workspace creation deterministically.",
    events: [
      {
        name: "signup",
        route: "/signup",
        journey: "/ -> /signup",
        why: "Sign up.",
        origin: "existing",
      },
      {
        name: "workspace_created",
        route: "/workspace",
        journey: "/ -> /workspace",
        why: "Workspace created.",
        origin: "existing",
      },
    ],
    funnels: [
      {
        funnel_id: "activation_main",
        bucket: "activation",
        label: "Signup to workspace",
        steps: [
          { event: "signup", label: "Signup", role: "entry" },
          { event: "workspace_created", label: "Workspace", role: "aha" },
        ],
      },
    ],
    funnelGaps: [
      { bucket: "acquisition", reason: "No acquisition funnel." },
      { bucket: "monetization", reason: "No revenue event." },
    ],
    planVersion: 3,
    implementation: {
      strategy: "insert_only",
      edits: [
        {
          id: "workspace-edit",
          event: "workspace_created",
          file: "src/auth.ts",
          lineHint: 2,
          anchor: "resetAuthRace();",
          op: "insert_after",
          text: "trackEvent('workspace_created', {});",
          kind: "migration",
        },
      ],
    },
    critic: { score: 9, passed: true, findings: [] },
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      ruleId: "instrument-new",
    },
  };
}

function seedDeterministicCloudRepo(root) {
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "auth.ts"),
    "export function login() {\n  trackEvent('signup', {});\n  resetAuthRace();\n}\n",
  );
}

test("init --cloud rejects an unsupported repository language before planning", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-cloud-unsupported-"));
  fs.mkdirSync(path.join(root, "app/src/main/kotlin/com/example"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "app/src/main/kotlin/com/example/MainActivity.kt"),
    "class MainActivity\n",
  );
  fs.writeFileSync(path.join(root, "build.gradle.kts"), "plugins {}\n");
  const resultFile = path.join(root, "result.json");
  let spawned = 0;
  const io = capture();
  const code = await run(
    ["init", "--cloud", "--plan-only", "--install-dir", root, "--json"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "ArchiveTune",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({
          complete: true,
          answers: { product_name: "ArchiveTune" },
        }),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: [],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: async () => {
        spawned += 1;
        return { code: 0, stdout: "" };
      },
      lookupBin: async (name) => (name === "opencode" ? "/usr/bin/opencode" : null),
    },
  );

  assert.equal(code, 1);
  assert.equal(spawned, 0);
  const stdout = JSON.parse(io.out.join(""));
  assert.equal(stdout.error_code, "unsupported_language");
  assert.equal(stdout.language, "Kotlin");
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "failed");
  assert.equal(result.error, "Kotlin is currently not supported. Support coming soon.");
  assert.equal(result.error_code, "unsupported_language");
  assert.equal(result.language, "Kotlin");
});

test("init --cloud --plan-only keeps the v3 deterministic execution contract in result.json", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-cloud-plan-contract-"));
  seedDeterministicCloudRepo(root);
  const resultFile = path.join(root, "result.json");
  const git = withGit(async (command) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      throw new Error("preloaded plan must not invoke opencode");
    }
    return { code: 0, stdout: "" };
  });
  const io = capture();
  const code = await run(
    ["init", "--cloud", "--plan-only", "--install-dir", root, "--json"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "Nitro Stack",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({
          complete: true,
          answers: { product_name: "Nitro" },
        }),
        HELIX_PLAN_JSON: JSON.stringify(deterministicCloudPlan()),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: [],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) =>
        name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    },
  );

  assert.equal(code, 0, io.err.join(""));
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.plan.planVersion, 3);
  assert.equal(result.plan.implementation.edits[0].id, "workspace-edit");
  assert.equal(result.plan.funnelGaps.length, 2);
  assert.deepEqual(result.plan.events.map((event) => event.name), [
    "signup",
    "workspace_created",
  ]);
});

test("init --cloud --apply runs deterministic v3 edits without OpenCode", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-cloud-apply-v3-"));
  seedDeterministicCloudRepo(root);
  const resultFile = path.join(root, "result.json");
  let opencodeCalls = 0;
  const git = withGit(async (command) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      opencodeCalls += 1;
      return { code: 0 };
    }
    return { code: 0, stdout: "" };
  });
  const io = capture();
  const code = await run(
    [
      "init",
      "--cloud",
      "--apply",
      "--install-dir",
      root,
      "--json",
      "--branch",
      "helix/instrumentation-test",
    ],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "Nitro Stack",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({
          complete: true,
          answers: { product_name: "Nitro" },
        }),
        HELIX_PLAN_JSON: JSON.stringify(deterministicCloudPlan()),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: [],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) =>
        name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    },
  );

  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "implemented");
  assert.equal(opencodeCalls, 0);
  assert.equal(result.track.ok, true);
  assert.equal(result.track.batches, 0);
  assert.equal(result.track.rounds, 0);
  assert.equal(result.plan.planVersion, 3);
  assert.equal(result.plan.implementation.edits[0].id, "workspace-edit");
  assert.match(
    fs.readFileSync(path.join(root, "src", "auth.ts"), "utf8"),
    /trackEvent\('workspace_created', \{\}\);/,
  );
});

test("init --cloud --plan-only reports the real plan error, not Unknown step track", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-cloud-plan-error-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const resultFile = path.join(root, "result.json");
  const spawnCommand = async (command) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      fs.mkdirSync(path.join(root, ".helix"), { recursive: true });
      fs.writeFileSync(
        path.join(root, ".helix/grow-plan.json"),
        JSON.stringify({
          summary: "ShopEasy demo.",
          ahaEnds: ["/payments"],
          events: [{ name: "signup", route: "/signup", why: "Sign up." }],
          funnels: [
            {
              bucket: "acquisition",
              label: "New User Signup",
              steps: [{ event: "signup", label: "Signup", role: "entry" }],
            },
          ],
        }),
      );
      return { code: 0, stdout: "" };
    }
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand);
  const io = capture();
  const code = await run(
    ["init", "--cloud", "--plan-only", "--install-dir", root, "--json"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "Nitro Stack",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({
          complete: true,
          answers: { product_name: "Nitro" },
        }),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: [],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) =>
        name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    },
  );

  assert.notEqual(code, 0);
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.match(result.error, /did not name any valid funnels/);
  assert.doesNotMatch(result.error, /Unknown step track/);
});


function writeDraftOnly(cwd, body) {
  const file = path.join(cwd, ".helix", "grow-plan.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body));
}

function strongPlanDraft() {
  return {
    summary:
      "Instrument onboarding, the chat aha moment, and upload outcomes with paired failure tracking.",
    ahaEnds: ["/chat"],
    events: [
      {
        name: "opened_app",
        route: "/",
        journey: "/ -> /chat",
        why: "The user opens the app to reach the chat answer.",
        outcome: "attempt",
        hints: [{ file: "src/app.ts", line: 1, surface: "app" }],
      },
      {
        name: "saw_answer",
        route: "/chat",
        journey: "/ -> /chat",
        why: "The user sees the chat answer.",
        outcome: "success",
        hints: [{ file: "src/app.ts", line: 4, surface: "chat" }],
      },
      {
        name: "upload_started",
        route: "/projects/:id",
        journey: "/ -> /chat",
        why: "The user starts uploading a file.",
        outcome: "attempt",
        hints: [{ file: "src/upload.ts", line: 2, surface: "upload" }],
      },
      {
        name: "upload_succeeded",
        route: "/projects/:id",
        journey: "/ -> /chat",
        why: "The upload succeeds.",
        outcome: "success",
        hints: [{ file: "src/upload.ts", line: 6, surface: "upload" }],
      },
      {
        name: "upload_failed",
        route: "/projects/:id",
        journey: "/ -> /chat",
        why: "The upload fails; paired with upload_started and upload_succeeded.",
        outcome: "failure",
        hints: [{ file: "src/upload.ts", line: 9, surface: "upload" }],
      },
    ],
    funnels: [
      {
        bucket: "activation",
        label: "Open app to chat answer",
        steps: [
          { event: "opened_app", label: "Open app", role: "entry" },
          { event: "saw_answer", label: "See answer", role: "aha" },
        ],
      },
      {
        bucket: "acquisition",
        label: "Open app to uploaded project",
        steps: [
          { event: "opened_app", label: "Open app", role: "entry" },
          { event: "upload_succeeded", label: "Upload succeeds", role: "aha" },
        ],
      },
    ],
  };
}

function planOnlyFetch() {
  const calls = [];
  const fetchImpl = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith("/auth/me")) return json(mePayload());
    if (href.endsWith("/product-dna")) return json(dnaPayload());
    if (href.endsWith("/grow/gateway-token/run_1/expire")) return json({ run_id: "run_1" });
    if (href.endsWith("/grow/gateway-token")) return json(gatewayToken());
    if (href.endsWith("/cauldron/stream")) return json({ stream_id: "stream_1" });
    if (href.endsWith("/cauldron/keys")) {
      return json({ secret: "hx_live_testkey", prefix: "hx_live_te", ingest_url: "http://ingest.test" });
    }
    if (href.endsWith("/grow/funnels")) return savedFunnels();
    if (href.endsWith("/journeys")) return json({ id: "journey_1", document: JSON.parse(journeyStdout()) }, 201);
    return new Response("nope", { status: 404 });
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

test("init passes repository evidence and selected playbook into the plan prompt and stores policy metadata", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-evidence-"));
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
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "src", "upload.ts"),
    'fetch("/api/upload");\ntrackEvent("upload_started");\n',
  );
  let planPromptText = "";
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        planPromptText = String(args.at(-1));
        writeDraft(options.cwd);
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.match(planPromptText, /Repository evidence \(deterministic scan\)/);
  assert.match(planPromptText, /Selected playbook: Instrumentation/);
  assert.match(planPromptText, /Complete deterministic evidence is saved at \.helix\/grow-evidence\.md/);
  assert.match(planPromptText, /Files scanned: 1/);
  assert.match(planPromptText, /Existing tracking calls: 1/);
  assert.doesNotMatch(planPromptText, /src\/upload\.ts:2 trackEvent upload_started/);
  const evidenceText = fs.readFileSync(
    path.join(root, ".helix/grow-evidence.md"),
    "utf8",
  );
  assert.match(evidenceText, /src\/upload\.ts:2 trackEvent upload_started/);
  assert.match(evidenceText, /Candidate surfaces/);
  assert.match(evidenceText, /Canonical semantic concept ids/);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.planVersion, 3);
  assert.deepEqual(saved.policy, { name: "default", version: 1 });
  assert.equal(saved.route.playbook, "instrumentation");
  assert.equal(saved.route.ruleId, "instrument-new");
  assert.equal(saved.route.signals.hasExistingInstrumentation, false);
  assert.equal(saved.route.signals.sourceReadable, true);
  assert.equal(saved.route.signals.journeyMapAvailable, true);
  assert.equal(saved.route.signals.wouldInventRequirements, false);
  assert.equal(typeof saved.critic.score, "number");
  assert.equal(typeof saved.critic.passed, "boolean");
  assert.ok(Array.isArray(saved.critic.findings));
  assert.match(saved.planHash, /^[0-9a-f]{64}$/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.equal(checkpoint.runs[0].planHash, saved.planHash);
});

test("init revises an invalid plan once and succeeds with the corrected JSON", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-revise-"));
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
  const prompts = [];
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        prompts.push(String(args.at(-1)));
        if (prompts.length === 1) {
          writeDraft(options.cwd, {
            summary: "",
            ahaEnds: ["/chat"],
            events: [
              { name: "opened_app", route: "/", why: "Starts the journey." },
              { name: "saw_answer", route: "/chat", why: "Sees the answer." },
            ],
            funnels: [sampleFunnel("opened_app", "saw_answer")],
          });
        } else {
          writeDraft(options.cwd, {
            summary: "Corrected plan summary that explains the chat aha moment.",
            ahaEnds: ["/chat"],
            events: [
              { name: "opened_app", route: "/", why: "Starts the journey." },
              { name: "saw_answer", route: "/chat", why: "Sees the answer." },
            ],
            funnels: [sampleFunnel("opened_app", "saw_answer")],
          });
        }
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Revision pass 1 of 1/);
  assert.match(prompts[1], /plan\.summary must be a non-empty string/);
  assert.match(prompts[1], /Write the full corrected JSON plan/);
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.summary, "Corrected plan summary that explains the chat aha moment.");
  assert.equal(saved.approved, true);
});

test("init --plan-only fails after one revision when the plan stays invalid", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-invalid-"));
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
  const prompts = [];
  const spawned = [];
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--plan-only"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      spawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        prompts.push(String(args.at(-1)));
        writeDraftOnly(options.cwd, {
          summary: "",
          ahaEnds: ["/chat"],
          events: [
            { name: "opened_app", route: "/", why: "Starts the journey." },
            { name: "saw_answer", route: "/chat", why: "Sees the answer." },
          ],
          funnels: [sampleFunnel("opened_app", "saw_answer")],
        });
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /Plan validation failed after 1 revision/);
  assert.match(body.error, /plan\.summary must be a non-empty string/);
  assert.equal(prompts.length, 2);
  assert.equal(spawned.includes("npm"), false);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/cauldron/keys")), false);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
});

test("init --plan-only passes a strong plan and writes only plan artifacts, keys, and source untouched", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-only-"));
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
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "app.ts"), "export const app = true;\n");
  fs.writeFileSync(path.join(root, "src", "upload.ts"), "export async function upload() {}\n");
  const spawned = [];
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--plan-only"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, plan: planPrompt(args) });
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraftOnly(options.cwd, strongPlanDraft());
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
  assert.equal(body.planOnly, true);
  assert.equal(body.mode, "instrument");
  assert.equal(body.projectId, "proj_1");
  assert.match(body.plan.summary, /upload outcomes/);
  assert.equal(body.plan.events.length, 5);
  assert.equal(body.plan.funnels.length, 2);
  assert.deepEqual(body.plan.recommended_ahas, ["saw_answer"]);
  assert.equal(body.plan.route.playbook, "instrumentation");
  assert.equal(body.plan.critic.passed, true);
  assert.ok(body.plan.critic.score >= 8);
  assert.match(body.planHash, /^[0-9a-f]{64}$/);
  assert.equal(body.route.playbook, "instrumentation");
  assert.equal(body.critic.passed, true);
  assert.equal(body.playbook, "instrumentation");
  assert.deepEqual(body.policy, { name: "default", version: 1 });
  assert.deepEqual(body.plan.policy, { name: "default", version: 1 });
  assert.equal(body.plan.planHash, body.planHash);
  assert.equal(body.plan.hash, body.planHash);

  assert.deepEqual(
    spawned.map((call) => `${call.command}${call.plan ? ":plan" : ""}`),
    ["rhumb", "opencode:plan"],
  );
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/cauldron/stream")), false);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/cauldron/keys")), false);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/grow/funnels")), false);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
    { name: "app" },
  );
  assert.equal(
    fs.readFileSync(path.join(root, "src", "app.ts"), "utf8"),
    "export const app = true;\n",
  );
  const saved = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.equal(saved.approved, true);
  assert.equal(saved.planHash, body.planHash);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.equal(checkpoint.runs[0].planHash, saved.planHash);
  assert.deepEqual(checkpoint.runs[0].completed, ["plan"]);
});

test("init --plan-only rejects a below-threshold plan with critic findings after revisions", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-plan-only-critic-"));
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
  const prompts = [];
  const spawned = [];
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--plan-only"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      spawned.push(command);
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        prompts.push(String(args.at(-1)));
        writeDraftOnly(options.cwd, {
          summary: "Seeing the chat answer is the aha moment for this app.",
          ahaEnds: ["/chat"],
          events: [
            { name: "opened_app", route: "/", why: "The path to the answer starts here." },
            { name: "saw_answer", route: "/chat", why: "The user sees the chat answer." },
          ],
          funnels: [sampleFunnel("opened_app", "saw_answer")],
        });
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /critic gate/);
  assert.match(body.error, /No events include source evidence hints/);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Revision pass 1 of 1/);
  assert.match(prompts[1], /Critic: -3: No events include source evidence hints\./);
  assert.equal(spawned.includes("npm"), false);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/cauldron/stream")), false);
  assert.equal(fetchImpl.calls.some((href) => href.endsWith("/cauldron/keys")), false);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
  const raw = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-plan.json"), "utf8"));
  assert.notEqual(raw.approved, true);
  assert.equal(raw.planHash, undefined);
});

test("init --apply refuses a missing approved plan before any planning or edits", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-apply-missing-"));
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
  const spawned = [];
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--apply"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async () => "/usr/bin/opencode",
    spawnCommand: async (command) => {
      spawned.push(command);
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 1);
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, false);
  assert.match(body.error, /No approved plan found/);
  assert.deepEqual(spawned, []);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(fs.existsSync(path.join(root, ".env.local")), false);
});

test("init --apply refuses a tampered plan hash, failing critic, and mismatched checkpoint hash", async () => {
  const planBody = () => ({
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Saved reviewed instrumentation plan for Nitro Stack.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/ -> /chat", why: "The path starts here." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "The user sees the answer." },
    ],
    funnels: [sampleFunnel("opened_app", "saw_answer")],
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      ruleId: "instrument-new",
    },
    critic: { score: 9, passed: true, findings: [] },
  });

  const runApply = async (root) => {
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
    const spawned = [];
    const fetchImpl = planOnlyFetch();
    const io = capture();
    const code = await run(["init", "--install-dir", root, "--yes", "--json", "--apply"], {
      io: io.io,
      configFile: file,
      env: {},
      fetchImpl,
      lookupBin: async (name) =>
        name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
      spawnCommand: async (command) => {
        spawned.push(command);
        return { code: 0 };
      },
      prompt: approve,
    });
    return { code, spawned, fetchImpl, io, body: JSON.parse(io.out.join("")) };
  };

  const tamperedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grow-apply-tamper-"));
  writePlan(tamperedRoot, planBody());
  const tamperedFile = path.join(tamperedRoot, ".helix/grow-plan.json");
  const tamperedRaw = JSON.parse(fs.readFileSync(tamperedFile, "utf8"));
  tamperedRaw.events[0].why = "Tampered after approval.";
  fs.writeFileSync(tamperedFile, JSON.stringify(tamperedRaw));
  const tampered = await runApply(tamperedRoot);
  assert.equal(tampered.code, 1);
  assert.match(tampered.body.error, /plan hash does not match|modified/i);
  assert.deepEqual(tampered.spawned, []);
  assert.equal(tampered.fetchImpl.calls.some((href) => href.endsWith("/product-dna")), false);

  const criticRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grow-apply-critic-"));
  const criticPlan = planBody();
  criticPlan.critic = { score: 5, passed: false, findings: ["No failure outcome events are planned."] };
  writePlan(criticRoot, criticPlan);
  const failed = await runApply(criticRoot);
  assert.equal(failed.code, 1);
  assert.match(failed.body.error, /critic/i);
  assert.deepEqual(failed.spawned, []);
  assert.equal(failed.fetchImpl.calls.some((href) => href.endsWith("/product-dna")), false);

  const checkpointRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grow-apply-checkpoint-"));
  writePlan(checkpointRoot, planBody());
  fs.mkdirSync(path.join(checkpointRoot, ".helix"), { recursive: true });
  fs.writeFileSync(
    path.join(checkpointRoot, ".helix/grow-checkpoint.json"),
    JSON.stringify({
      runs: [
        {
          implementation: "instrumentation",
          id: "instrumentation",
          projectId: "proj_1",
          completed: ["plan"],
          planHash: "different-hash",
        },
      ],
    }),
  );
  const mismatch = await runApply(checkpointRoot);
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.body.error, /checkpoint planHash/i);
  assert.deepEqual(mismatch.spawned, []);
  assert.equal(mismatch.fetchImpl.calls.some((href) => href.endsWith("/product-dna")), false);
});

test("init --apply continues from a valid approved plan without running the plan prompt", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-apply-valid-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const written = writePlan(root, {
    mode: "instrument",
    scope: "full",
    scopeLabel: "Full instrumentation",
    planTier: "free",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Saved reviewed instrumentation plan for Nitro Stack.",
    answers: {},
    events: [
      { name: "opened_app", route: "/", journey: "/ -> /chat", why: "The path starts here." },
      { name: "saw_answer", route: "/chat", journey: "/ -> /chat", why: "The user sees the answer." },
    ],
    funnels: [sampleFunnel("opened_app", "saw_answer")],
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      ruleId: "instrument-new",
    },
    critic: { score: 9, passed: true, findings: [] },
  });
  assert.equal(path.basename(written), "grow-plan.json");
  const saved = JSON.parse(fs.readFileSync(written, "utf8"));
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
  const spawned = [];
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json", "--apply"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      spawned.push({ command, plan: planPrompt(args) });
      if (command === "opencode" && !planPrompt(args)) {
        writeTrackingSource(options.cwd, ["opened_app", "saw_answer"]);
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const body = JSON.parse(io.out.join(""));
  assert.equal(body.ok, true);
  assert.equal(body.resumed, true);
  assert.equal(spawned.some((call) => call.plan), false);
  assert.equal(spawned.some((call) => call.command === "rhumb"), false);
  assert.ok(spawned.some((call) => call.command === "opencode" && !call.plan));
  assert.ok(spawned.some((call) => call.command === "npm"));
  assert.ok(fetchImpl.calls.some((href) => href.endsWith("/grow/funnels")));
  assert.ok(fetchImpl.calls.some((href) => href.endsWith("/cauldron/stream")));
  assert.ok(fetchImpl.calls.some((href) => href.endsWith("/cauldron/keys")));
  assert.match(fs.readFileSync(path.join(root, ".env.local"), "utf8"), /CAULDRON_KEY=hx_live_testkey/);
  const checkpoint = JSON.parse(fs.readFileSync(path.join(root, ".helix/grow-checkpoint.json"), "utf8"));
  assert.equal(checkpoint.runs[0].planHash, saved.planHash);
  const stillSaved = JSON.parse(fs.readFileSync(written, "utf8"));
  assert.equal(stillSaved.planHash, saved.planHash);
});

test("init --json reports structured plan metadata and track summary", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-summary-"));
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
  const fetchImpl = planOnlyFetch();
  const io = capture();
  const code = await run(["init", "--install-dir", root, "--yes", "--json"], {
    io: io.io,
    configFile: file,
    env: {},
    fetchImpl,
    lookupBin: async (name) =>
      name === "rhumb" || name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    spawnCommand: async (command, args, options) => {
      if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
      if (command === "opencode" && planPrompt(args)) {
        writeDraft(options.cwd);
        return { code: 0 };
      }
      if (command === "opencode") {
        writeTrackingSource(options.cwd, ["opened_app", "saw_answer"]);
        return { code: 0 };
      }
      return { code: 0 };
    },
    prompt: approve,
  });
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const text = io.out.join("");
  assert.doesNotMatch(text, /hx_live_testkey|hx_run_testtoken/);
  const body = JSON.parse(text);
  assert.equal(body.ok, true);
  assert.match(body.planHash, /^[0-9a-f]{64}$/);
  assert.equal(body.route.playbook, "instrumentation");
  assert.equal(typeof body.critic.passed, "boolean");
  assert.ok(Array.isArray(body.critic.findings));
  assert.equal(body.plan.hash, body.planHash);
  assert.equal(body.plan.planHash, body.planHash);
  assert.equal(body.plan.playbook, "instrumentation");
  assert.equal(body.plan.route.playbook, "instrumentation");
  assert.equal(typeof body.plan.critic.score, "number");
  assert.equal(body.track.ok, true);
  assert.equal(body.track.outcome, "completed");
  assert.equal(body.track.rounds, 1);
  assert.equal(body.track.batches, 1);
  assert.equal(body.track.planned, 2);
  assert.equal(body.track.verified, 2);
  assert.deepEqual(body.track.missing, []);
  assert.equal(body.track.attempts.opened_app, 1);
  assert.equal(body.track.attempts.saw_answer, 1);
});

test("init --cloud result includes plan metadata and track summary", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-init-cloud-summary-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { next: "15.0.0" } }),
  );
  const resultFile = path.join(root, "result.json");
  const rawPlan = {
    approved: true,
    mode: "instrument",
    scope: "full",
    planTier: "pro",
    projectId: "proj_1",
    projectName: "Nitro Stack",
    summary: "Instrument signup and workspace creation.",
    events: [
      {
        name: "signup",
        route: "/signup",
        journey: "/ -> /signup",
        why: "Sign up.",
      },
      {
        name: "workspace_created",
        route: "/workspace",
        journey: "/ -> /workspace",
        why: "Workspace created.",
      },
    ],
    funnels: [
      {
        bucket: "activation",
        label: "Signup to workspace",
        steps: [
          { event: "signup", label: "Signup", role: "entry" },
          { event: "workspace_created", label: "Workspace", role: "aha" },
        ],
      },
    ],
    planVersion: 2,
    policy: { name: "default", version: 1 },
    route: {
      signals: { sourceReadable: true, hasExistingInstrumentation: false },
      playbook: "instrumentation",
      ruleId: "instrument-new",
    },
    critic: { score: 9, passed: true, findings: [] },
  };
  const preloaded = { ...rawPlan, planHash: planHashForBody(rawPlan) };
  const spawnCommand = async (command, args, options) => {
    if (command === "rhumb") return { code: 0, stdout: journeyStdout() };
    if (command === "opencode") {
      writeTrackingSource(options.cwd, ["signup", "workspace_created"]);
      return { code: 0, stdout: "OPENCODE TRACE hx_run_init\n" };
    }
    return { code: 0, stdout: "" };
  };
  const git = withGit(spawnCommand);
  const io = capture();
  const code = await run(
    ["init", "--cloud", "--install-dir", root, "--json", "--branch", "helix/instrumentation-test"],
    {
      io: io.io,
      env: {
        PATH: "/usr/bin",
        HELIX_PROJECT_ID: "proj_1",
        HELIX_PROJECT_NAME: "Nitro Stack",
        HELIX_PLAN_TIER: "pro",
        HELIX_GATEWAY_TOKEN: "hx_run_init",
        HELIX_CAULDRON_KEY: "hx_live_testkey",
        HELIX_CAULDRON_INGEST_URL: "http://ingest.test",
        HELIX_PRODUCT_DNA: JSON.stringify({ complete: true, answers: { product_name: "Nitro" } }),
        HELIX_PLAN_JSON: JSON.stringify(preloaded),
        HELIX_OPENCODE_LAUNCH: JSON.stringify({
          token: "hx_run_init",
          model: "anthropic/claude-sonnet-4-6",
          api_key_env: "ANTHROPIC_API_KEY",
          clear_env: [],
          opencode: gatewayToken().opencode,
        }),
        HELIX_RESULT_FILE: resultFile,
      },
      spawnCommand: git.spawn,
      lookupBin: async (name) =>
        name === "opencode" || name === "npm" ? `/usr/bin/${name}` : null,
    },
  );
  assert.equal(code, 0, io.out.join("") + io.err.join(""));
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  assert.equal(result.status, "implemented");
  assert.equal(result.planHash, preloaded.planHash);
  assert.equal(result.route.playbook, "instrumentation");
  assert.equal(result.critic.passed, true);
  assert.equal(result.plan.planHash, preloaded.planHash);
  assert.equal(result.plan.route.playbook, "instrumentation");
  assert.equal(result.plan.critic.score, 9);
  assert.equal(result.track.ok, true);
  assert.equal(result.track.rounds, 1);
  assert.equal(result.track.batches, 1);
  assert.equal(result.track.planned, 2);
  assert.equal(result.track.verified, 2);
  assert.deepEqual(result.track.missing, []);
  assert.equal(result.track.attempts.signup, 1);
  assert.equal(result.track.attempts.workspace_created, 1);
  const emitted = JSON.parse(io.out.join(""));
  assert.equal(emitted.ok, true);
  assert.equal(emitted.implementation.planHash, preloaded.planHash);
  assert.equal(emitted.implementation.track.ok, true);
  const combined = `${io.out.join("")}\n${fs.readFileSync(resultFile, "utf8")}`;
  assert.doesNotMatch(combined, /hx_live_testkey|hx_run_init/);
});


test("cloud lockfile-only installers do not download or link dependency trees", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-lockfile-only-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", packageManager: "yarn@4.12.0" }),
  );
  fs.writeFileSync(path.join(root, "yarn.lock"), "# yarn lockfile v1\n");
  fs.writeFileSync(path.join(root, ".yarnrc.yml"), "nodeLinker: node-modules\n");
  assert.deepEqual(installerCandidates(root, { lockfileOnly: true })[0], {
    command: "yarn",
    args: ["install", "--mode=update-lockfile"],
    env: {
      YARN_ENABLE_SCRIPTS: "false",
      YARN_ENABLE_CONSTRAINTS_CHECKS: "false",
    },
  });

  const npmRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grow-lockfile-only-npm-"));
  fs.writeFileSync(path.join(npmRoot, "package.json"), JSON.stringify({ name: "app" }));
  assert.deepEqual(installerCandidates(npmRoot, { lockfileOnly: true })[0].args, [
    "install",
    "--package-lock-only",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
  ]);

  const pnpmRoot = fs.mkdtempSync(path.join(os.tmpdir(), "grow-lockfile-only-pnpm-"));
  fs.writeFileSync(path.join(pnpmRoot, "package.json"), JSON.stringify({ name: "app" }));
  fs.writeFileSync(path.join(pnpmRoot, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  assert.deepEqual(installerCandidates(pnpmRoot, { lockfileOnly: true })[0].args, [
    "install",
    "--ignore-scripts",
    "--lockfile-only",
  ]);
});

test("windows spawn runs npm.cmd through cmd.exe instead of failing ENOENT", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-win-npm-"));
  const shim = path.join(dir, "npm.CMD");
  fs.writeFileSync(shim, "@echo off\r\n");
  const env = {
    PATH: dir,
    PATHEXT: ".CMD",
    ComSpec: "C:\\Windows\\System32\\cmd.exe",
  };
  const plan = windowsSpawnInvocation(
    "npm",
    ["install", "--no-audit", "--no-fund", "--ignore-scripts"],
    env,
    "win32",
  );
  assert.equal(plan.command, "C:\\Windows\\System32\\cmd.exe");
  assert.equal(plan.windowsVerbatimArguments, true);
  assert.deepEqual(plan.args, [
    "/d",
    "/s",
    "/c",
    `"${shim} install --no-audit --no-fund --ignore-scripts"`,
  ]);
});

test("windows spawn keeps real executables direct and leaves other platforms alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-win-exe-"));
  const exe = path.join(dir, "git.EXE");
  fs.writeFileSync(exe, "");
  const env = { PATH: dir, PATHEXT: ".EXE;.CMD" };
  const direct = windowsSpawnInvocation("git", ["status"], env, "win32");
  assert.deepEqual(direct, { command: exe, args: ["status"] });

  const posix = windowsSpawnInvocation("npm", ["install"], env, "linux");
  assert.deepEqual(posix, { command: "npm", args: ["install"] });
});

test("windows spawn escapes batch arguments with spaces and quotes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-win-args-"));
  const shim = path.join(dir, "task.CMD");
  fs.writeFileSync(shim, "");
  const env = { PATH: dir, PATHEXT: ".CMD" };
  const plan = windowsSpawnInvocation("task", ["hello world", "say \"hi\""], env, "win32");
  assert.equal(plan.args[0], "/d");
  assert.equal(plan.args[1], "/s");
  assert.equal(plan.args[2], "/c");
  assert.match(plan.args[3], /hello\^ world/);
  assert.match(plan.args[3], /\\\^"/);
});
