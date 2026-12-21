/** Model pricing metadata returned by the engine gateway and CLI cost math. */

export type ModelPricing = {
  provider?: string;
  model?: string;
  currency: string;
  unit: string;
  input_per_million: number;
  output_per_million: number;
  cache_read_per_million: number;
  cache_write_per_million: number;
  peak_multiplier: number;
  peak_windows_utc: number[][];
};

export type UsageTokens = {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
};

export type CostStatus =
  | "estimated"
  | "provider_reported"
  | "partial"
  | "pricing_missing";

export type ResolvedCost = {
  cost: number | null;
  costStatus: CostStatus;
  costSource: string;
  currency: string;
};

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function roundUsd(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}

export function parseModelPricing(value: unknown): ModelPricing | undefined {
  const row = record(value);
  if (!row) return undefined;
  const input = finiteNumber(row.input_per_million);
  const output = finiteNumber(row.output_per_million);
  if (input === undefined || output === undefined) return undefined;
  const cacheRead = finiteNumber(row.cache_read_per_million) ?? input;
  const cacheWrite = finiteNumber(row.cache_write_per_million) ?? input * 1.25;
  const peakMultiplier = finiteNumber(row.peak_multiplier) ?? 1;
  const windows = Array.isArray(row.peak_windows_utc)
    ? row.peak_windows_utc.flatMap((item) => {
        if (!Array.isArray(item) || item.length !== 2) return [];
        const start = finiteNumber(item[0]);
        const end = finiteNumber(item[1]);
        return start !== undefined && end !== undefined ? [[start, end]] : [];
      })
    : [];
  return {
    ...(typeof row.provider === "string" ? { provider: row.provider } : {}),
    ...(typeof row.model === "string" ? { model: row.model } : {}),
    currency: typeof row.currency === "string" ? row.currency : "USD",
    unit: typeof row.unit === "string" ? row.unit : "per_million_tokens",
    input_per_million: input,
    output_per_million: output,
    cache_read_per_million: cacheRead,
    cache_write_per_million: cacheWrite,
    peak_multiplier: peakMultiplier,
    peak_windows_utc: windows,
  };
}

export function isPeakPricing(pricing: ModelPricing, at: Date = new Date()): boolean {
  if (pricing.peak_multiplier <= 1 || pricing.peak_windows_utc.length === 0) {
    return false;
  }
  const day = at.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = at.getUTCHours() + at.getUTCMinutes() / 60;
  return pricing.peak_windows_utc.some(
    ([start, end]) => hour >= start && hour < end,
  );
}

export function usageTokens(value: unknown): UsageTokens {
  const row = record(value) ?? {};
  const cache = record(row.cache) ?? {};
  const n = (input: unknown) => finiteNumber(input) ?? 0;
  return {
    input: n(row.input),
    output: n(row.output),
    reasoning: n(row.reasoning),
    cacheRead: n(row.cacheRead ?? cache.read),
    cacheWrite: n(row.cacheWrite ?? cache.write),
  };
}

export function computeUsageCost(
  pricing: ModelPricing | undefined,
  usage: UsageTokens,
  at: Date = new Date(),
): number | null {
  if (!pricing) return null;
  const multiplier = isPeakPricing(pricing, at) ? pricing.peak_multiplier : 1;
  const inputCost = usage.input * pricing.input_per_million * multiplier;
  const cacheReadCost =
    usage.cacheRead * pricing.cache_read_per_million * multiplier;
  const cacheWriteCost =
    usage.cacheWrite * pricing.cache_write_per_million * multiplier;
  // OpenCode exposes reasoning separately from visible output for reasoning
  // models; both are billed at the output-token rate.
  const outputCost =
    (usage.output + usage.reasoning) * pricing.output_per_million * multiplier;
  return roundUsd(
    (inputCost + cacheReadCost + cacheWriteCost + outputCost) / 1_000_000,
  );
}

export function pricingSource(pricing: ModelPricing | undefined): string {
  if (!pricing) return "pricing_missing";
  const model = pricing.model || pricing.provider;
  return model ? `pricing_table:${model}` : "pricing_table";
}

export function pricingLabel(pricing: ModelPricing | undefined): string {
  if (!pricing) return "unpriced";
  return pricing.model || pricing.provider || "priced";
}

/**
 * Resolve one step's cost from gateway pricing when present, falling back to
 * a positive provider-reported cost (for example LiteLLM/OpenCode), and never
 * silently reporting $0 when neither source is available.
 */
export function resolveUsageCost(input: {
  pricing?: ModelPricing;
  usage: UsageTokens;
  reportedCost?: number;
  at?: Date;
}): ResolvedCost {
  const usage = input.usage;
  const hasTokens =
    usage.input + usage.output + usage.reasoning + usage.cacheRead + usage.cacheWrite >
    0;
  const estimated =
    input.pricing && hasTokens
      ? computeUsageCost(input.pricing, usage, input.at ?? new Date())
      : null;
  const reported =
    typeof input.reportedCost === "number" &&
    Number.isFinite(input.reportedCost) &&
    input.reportedCost > 0
      ? roundUsd(input.reportedCost)
      : null;
  if (estimated !== null) {
    return {
      cost: estimated,
      costStatus: "estimated",
      costSource: pricingSource(input.pricing),
      currency: input.pricing?.currency ?? "USD",
    };
  }
  if (reported !== null) {
    return {
      cost: reported,
      costStatus: "provider_reported",
      costSource: "opencode_reported",
      currency: "USD",
    };
  }
  return {
    cost: null,
    costStatus: "pricing_missing",
    costSource: "pricing_missing",
    currency: "USD",
  };
}
