import assert from "node:assert/strict";
import test from "node:test";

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

test("OpenCode JSON stream ignores plain non-JSON output", () => {
  const events = [];
  const stream = createOpenCodeStream((event) => events.push(event));
  stream.feed("plain text output\nnot json\n");
  stream.flush();
  assert.deepEqual(events, []);
  assert.equal(stream.summary().sessionId, null);
});
