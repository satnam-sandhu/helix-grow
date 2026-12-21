import assert from "node:assert/strict";
import test from "node:test";

import { parseModelPricing } from "../dist/model-cost.js";
import { createOpenCodeStream } from "../dist/opencode-json.js";

test("OpenCode JSON stream captures session, tools, text, usage and transport errors", () => {
  const events = [];
  const stream = createOpenCodeStream((event) => events.push(event));
  const lines = [
    {
      type: "step_start",
      sessionID: "ses_plan_123",
      part: { type: "step-start" },
    },
    {
      type: "tool_use",
      sessionID: "ses_plan_123",
      part: {
        id: "call_1",
        type: "tool",
        tool: "read",
        state: {
          status: "completed",
          input: { path: "components/ChatOnboarding.tsx", offset: 1, limit: 40 },
          output: "read output",
          time: { start: 1000, end: 1250 },
        },
      },
    },
    {
      type: "tool_use",
      sessionID: "ses_plan_123",
      part: {
        id: "call_2",
        type: "tool",
        tool: "read",
        state: {
          status: "completed",
          input: { path: "components/ChatOnboarding.tsx", offset: 41, limit: 40 },
          time: { start: 1300, end: 1320 },
        },
      },
    },
    {
      type: "text",
      sessionID: "ses_plan_123",
      part: { type: "text", text: "Plan ready." },
    },
    {
      type: "step_finish",
      sessionID: "ses_plan_123",
      part: {
        type: "step-finish",
        reason: "stop",
        cost: 0.01,
        tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 80, write: 2 } },
      },
    },
    {
      type: "error",
      sessionID: "ses_plan_123",
      error: {
        type: "provider.transport",
        message: "Connection lost while reading the response: ECONNRESET",
        status: 200,
      },
    },
  ];
  const payload = `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
  // Feed in small chunks to test partial-line buffering.
  for (let index = 0; index < payload.length; index += 37) {
    stream.feed(payload.slice(index, index + 37));
  }
  stream.flush();

  assert.equal(events[0].kind, "session");
  assert.equal(events[0].sessionId, "ses_plan_123");
  const tool = events.find((event) => event.kind === "tool");
  assert.equal(tool.tool, "read");
  assert.equal(tool.callId, "call_1");
  assert.equal(tool.path, "components/ChatOnboarding.tsx");
  assert.equal(tool.durationMs, 250);
  assert.equal(tool.outputBytes > 0, true);
  assert.match(tool.inputPreview, /ChatOnboarding/);
  assert.equal(events.some((event) => event.kind === "text" && event.text === "Plan ready."), true);
  const step = events.find((event) => event.kind === "step");
  assert.equal(step.reason, "stop");
  assert.equal(step.cost, 0.01);
  const errors = events.filter((event) => event.kind === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].transport, true);
  assert.equal(errors[0].errorType, "provider.transport");

  const summary = stream.summary();
  assert.equal(summary.sessionId, "ses_plan_123");
  assert.equal(summary.steps, 1);
  assert.equal(summary.toolCalls, 2);
  assert.equal(summary.toolCounts.read, 2);
  assert.deepEqual(summary.usage, {
    input: 100,
    output: 20,
    reasoning: 5,
    cacheRead: 80,
    cacheWrite: 2,
    cost: 0.01,
    costStatus: "provider_reported",
    costSource: "opencode_reported",
    currency: "USD",
    reportedCost: 0.01,
  });
  assert.deepEqual(summary.transportErrors.patterns.sort(), [
    "connection lost while reading",
    "econnreset",
    "provider.transport",
  ]);
  assert.deepEqual(summary.repeatedReads, [
    { path: "components/ChatOnboarding.tsx", count: 2 },
  ]);
});

test("OpenCode JSON stream prices DeepSeek steps from gateway pricing including peak windows", () => {
  const pricing = parseModelPricing({
    provider: "deepseek",
    model: "deepseek-v4-pro",
    currency: "USD",
    unit: "per_million_tokens",
    input_per_million: 0.66,
    output_per_million: 1.98,
    cache_read_per_million: 0.022,
    cache_write_per_million: 0,
    peak_multiplier: 2,
    peak_windows_utc: [
      [1, 4],
      [6, 10],
    ],
  });
  assert.ok(pricing);
  const step = {
    type: "step_finish",
    sessionID: "ses_1",
    part: {
      type: "step-finish",
      reason: "stop",
      cost: 0,
      // 1000 miss input, 500 cache-hit input, 100 visible output, 50 reasoning.
      tokens: { input: 1000, output: 100, reasoning: 50, cache: { read: 500, write: 0 } },
    },
  };
  const offPeak = [];
  const offStream = createOpenCodeStream((event) => offPeak.push(event), {
    pricing,
    now: () => new Date("2026-12-21T12:00:00Z"),
  });
  offStream.feed(`${JSON.stringify(step)}\n`);
  offStream.flush();
  const offStep = offPeak.find((event) => event.kind === "step");
  // (1000 * 0.66 + 500 * 0.022 + 150 * 1.98) / 1e6 = 0.000968
  assert.equal(offStep.cost, 0.000968);
  assert.equal(offStep.reportedCost, 0);
  assert.equal(offStep.costStatus, "estimated");
  assert.equal(offStep.costSource, "pricing_table:deepseek-v4-pro");
  assert.deepEqual(offStream.summary().usage, {
    input: 1000,
    output: 100,
    reasoning: 50,
    cacheRead: 500,
    cacheWrite: 0,
    cost: 0.000968,
    costStatus: "estimated",
    costSource: "pricing_table:deepseek-v4-pro",
    currency: "USD",
    reportedCost: 0,
  });

  const peak = [];
  const peakStream = createOpenCodeStream((event) => peak.push(event), {
    pricing,
    now: () => new Date("2026-12-21T02:00:00Z"),
  });
  peakStream.feed(`${JSON.stringify(step)}\n`);
  peakStream.flush();
  const peakStep = peak.find((event) => event.kind === "step");
  assert.equal(peakStep.cost, 0.001936);
});

test("OpenCode JSON stream reports missing pricing explicitly instead of silent zero", () => {
  const events = [];
  const stream = createOpenCodeStream((event) => events.push(event));
  stream.feed(
    `${JSON.stringify({
      type: "step_finish",
      sessionID: "ses_1",
      part: {
        type: "step-finish",
        reason: "stop",
        cost: 0,
        tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      },
    })}\n`,
  );
  stream.flush();
  const step = events.find((event) => event.kind === "step");
  assert.equal(step.cost, null);
  assert.equal(step.reportedCost, 0);
  assert.equal(step.costStatus, "pricing_missing");
  const summary = stream.summary();
  assert.equal(summary.usage.cost, null);
  assert.equal(summary.usage.costStatus, "pricing_missing");
  assert.equal(summary.usage.costSource, "pricing_missing");
});

test("OpenCode JSON stream marks mixed priced and unpriced steps as partial", () => {
  const events = [];
  const pricing = parseModelPricing({
    model: "claude-haiku-5-5",
    input_per_million: 0.1,
    output_per_million: 0.5,
    cache_read_per_million: 0.01,
    cache_write_per_million: 0.125,
    peak_multiplier: 1,
    peak_windows_utc: [],
  });
  const stream = createOpenCodeStream((event) => events.push(event), { pricing });
  const lines = [
    JSON.stringify({
      type: "step_finish",
      part: { type: "step-finish", cost: 0, tokens: { input: 10, output: 2, cache: { read: 5, write: 1 } } },
    }),
    // A step with no tokens cannot be priced.
    JSON.stringify({ type: "step_finish", part: { type: "step-finish", cost: 0 } }),
  ];
  stream.feed(`${lines.join("\n")}\n`);
  stream.flush();
  const summary = stream.summary();
  assert.equal(summary.steps, 2);
  assert.equal(summary.usage.costStatus, "partial");
  assert.equal(summary.usage.costSource, "mixed");
  assert.equal(summary.usage.cost, 0.00000218);
});

test("OpenCode JSON stream ignores plain non-JSON output", () => {
  const events = [];
  const stream = createOpenCodeStream((event) => events.push(event));
  stream.feed("plain text output\nnot json\n");
  stream.flush();
  assert.deepEqual(events, []);
  assert.equal(stream.summary().sessionId, null);
});
