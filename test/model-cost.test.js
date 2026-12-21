import assert from "node:assert/strict";
import test from "node:test";

import {
  computeUsageCost,
  isPeakPricing,
  parseModelPricing,
  resolveUsageCost,
  usageTokens,
} from "../dist/model-cost.js";

test("parseModelPricing accepts engine gateway pricing and applies cache defaults", () => {
  const pricing = parseModelPricing({
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    currency: "USD",
    unit: "per_million_tokens",
    input_per_million: 3,
    output_per_million: 15,
    peak_multiplier: 1,
    peak_windows_utc: [],
  });
  assert.ok(pricing);
  assert.equal(pricing.cache_read_per_million, 3);
  assert.equal(pricing.cache_write_per_million, 3.75);
  assert.equal(parseModelPricing(null), undefined);
  assert.equal(parseModelPricing({ input_per_million: 1 }), undefined);
});

test("DeepSeek pricing doubles during weekday UTC peak windows", () => {
  const pricing = parseModelPricing({
    model: "deepseek-v4-pro",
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
  assert.equal(isPeakPricing(pricing, new Date("2026-12-21T02:30:00Z")), true);
  assert.equal(isPeakPricing(pricing, new Date("2026-12-21T04:00:00Z")), false);
  assert.equal(isPeakPricing(pricing, new Date("2026-12-21T12:00:00Z")), false);
  // Saturday is outside weekday peak windows.
  assert.equal(isPeakPricing(pricing, new Date("2026-12-26T02:30:00Z")), false);

  const usage = usageTokens({
    input: 1_000_000,
    output: 1_000_000,
    reasoning: 1_000_000,
    cache: { read: 1_000_000, write: 1_000_000 },
  });
  // Output and reasoning are both billed at the output rate.
  const offPeak = computeUsageCost(pricing, usage, new Date("2026-12-21T12:00:00Z"));
  const peak = computeUsageCost(pricing, usage, new Date("2026-12-21T02:30:00Z"));
  assert.ok(Math.abs(offPeak - (0.66 + 0.022 + 1.98 * 2)) < 1e-9);
  assert.ok(Math.abs(peak - (0.66 + 0.022 + 1.98 * 2) * 2) < 1e-9);
});

test("resolveUsageCost falls back to positive provider-reported cost and flags missing pricing", () => {
  const usage = { input: 100, output: 20, reasoning: 0, cacheRead: 0, cacheWrite: 0 };
  assert.deepEqual(
    resolveUsageCost({ usage, reportedCost: 0.0123 }),
    {
      cost: 0.0123,
      costStatus: "provider_reported",
      costSource: "opencode_reported",
      currency: "USD",
    },
  );
  assert.deepEqual(resolveUsageCost({ usage, reportedCost: 0 }), {
    cost: null,
    costStatus: "pricing_missing",
    costSource: "pricing_missing",
    currency: "USD",
  });
  const pricing = parseModelPricing({
    provider: "deepseek",
    model: "deepseek-flash",
    input_per_million: 0.15,
    output_per_million: 0.6,
    cache_read_per_million: 0.003,
    cache_write_per_million: 0,
    peak_multiplier: 1,
    peak_windows_utc: [],
  });
  const priced = resolveUsageCost({ pricing, usage, reportedCost: 0 });
  assert.equal(priced.costStatus, "estimated");
  assert.equal(priced.costSource, "pricing_table:deepseek-flash");
  assert.equal(priced.cost, 0.000027);
});
