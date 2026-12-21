import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULT_POLICY } from "./policy/default.js";

export type PolicyRule = {
  id: string;
  playbook: string;
  vagueness?: string;
  why?: string;
  all?: string[];
  any?: string[];
  none?: string[];
};

export type PolicyPlaybook = {
  label: string;
  prompt?: string;
};

export type PolicyGates = {
  critic: { enabled: boolean; minScore: number; maxRevisions: number };
  planMode: {
    enabled: boolean;
    requireApproval: boolean;
    implementOnlyAfterExplicitBuild?: boolean;
  };
  askOnlyBlockingQuestions: boolean;
  doNotInventRequirements: boolean;
  requireOutcomeTracking: boolean;
  track: {
    batchSize: number;
    maxRounds: number;
    maxStalledRounds: number;
    maxEventAttempts: number;
    maxOpenCodeFailures: number;
    maxDurationMs: number;
    /** Package scripts run after every intermediate batch (default: none). */
    batchValidationScripts: string[];
    /** Package scripts run once before declaring track complete. */
    finalValidationScripts: string[];
  };
};

export type Policy = {
  version: number;
  signals?: Record<string, string>;
  routing: {
    rules: PolicyRule[];
    fallback: string;
  };
  playbooks: Record<string, PolicyPlaybook>;
  gates: PolicyGates;
};

export type PolicyLayer = {
  source: "packaged" | "user" | "project";
  file?: string;
};

export type PolicyMetadata = {
  layers: PolicyLayer[];
  files: string[];
};

export type ResolvedPolicy = Policy & { metadata: PolicyMetadata };

export type PolicyRoute = {
  playbook: string;
  vagueness?: string;
  why?: string;
  ruleId: string;
};

export type PolicySignals = Record<string, boolean>;

export function defaultPolicy(): Policy {
  return clone(DEFAULT_POLICY);
}

/** Layer packaged -> user -> project. Objects merge recursively; arrays replace. */
export function resolvePolicy(
  dir: string,
  options: { homeDir?: string } = {},
): ResolvedPolicy {
  const homeDir = options.homeDir ?? os.homedir();
  const projectRoot = path.resolve(dir);
  const userFile = path.join(homeDir, ".helix", "grow-policy.json");
  const projectFile = path.join(projectRoot, ".helix", "grow-policy.json");

  const layers: PolicyLayer[] = [{ source: "packaged" }];
  const files: string[] = [];
  let merged: unknown = clone(DEFAULT_POLICY);

  const overlays: { source: "user" | "project"; file: string }[] = [
    { source: "user", file: userFile },
    { source: "project", file: projectFile },
  ];
  for (const overlay of overlays) {
    if (!fs.existsSync(overlay.file)) continue;
    const parsed = readOverlay(overlay.file);
    validateOverlay(parsed, overlay.file);
    merged = deepMerge(merged, parsed);
    layers.push({ source: overlay.source, file: overlay.file });
    files.push(overlay.file);
  }

  validatePolicy(merged, files.length > 0 ? files.join(", ") : "packaged policy");
  return {
    ...(merged as Policy),
    metadata: { layers, files },
  };
}

/**
 * Evaluate routing rules in order. A missing signal is false:
 * - `all`: every listed signal is true
 * - `any`: at least one listed signal is true
 * - `none`: every listed signal is false
 */
export function routePolicy(signals: PolicySignals, policy: Policy): PolicyRoute {
  for (const rule of policy.routing.rules) {
    if (!matchesRule(rule, signals)) continue;
    return {
      playbook: rule.playbook,
      ...(rule.vagueness !== undefined ? { vagueness: rule.vagueness } : {}),
      ...(rule.why !== undefined ? { why: rule.why } : {}),
      ruleId: rule.id,
    };
  }
  return {
    playbook: policy.routing.fallback,
    ruleId: "fallback",
  };
}

function matchesRule(rule: PolicyRule, signals: PolicySignals): boolean {
  const isTrue = (name: string): boolean => signals[name] === true;
  if (rule.all && !rule.all.every(isTrue)) return false;
  if (rule.any && !rule.any.some(isTrue)) return false;
  if (rule.none && !rule.none.every((name) => !isTrue(name))) return false;
  return true;
}

function readOverlay(file: string): Record<string, unknown> {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `Failed to read policy overlay ${file}: ${errorMessage(error)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `Malformed policy overlay ${file}: invalid JSON (${errorMessage(error)})`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Malformed policy overlay ${file}: expected a JSON object.`);
  }
  return parsed;
}

function validateOverlay(overlay: Record<string, unknown>, file: string): void {
  const fail = (message: string): never => {
    throw new Error(`Malformed policy overlay ${file}: ${message}`);
  };
  if (overlay.version !== undefined) {
    if (typeof overlay.version !== "number" || !Number.isFinite(overlay.version)) {
      fail("version must be a number.");
    }
  }
  if (overlay.signals !== undefined) {
    if (!isPlainObject(overlay.signals)) fail("signals must be an object.");
    for (const [key, value] of Object.entries(overlay.signals as Record<string, unknown>)) {
      if (typeof value !== "string") fail(`signals.${key} must be a string.`);
    }
  }
  if (overlay.routing !== undefined) {
    if (!isPlainObject(overlay.routing)) fail("routing must be an object.");
    const routing = overlay.routing as Record<string, unknown>;
    if (routing.fallback !== undefined && typeof routing.fallback !== "string") {
      fail("routing.fallback must be a string.");
    }
    if (routing.rules !== undefined) {
      if (!Array.isArray(routing.rules)) fail("routing.rules must be an array.");
      (routing.rules as unknown[]).forEach((rule, index) => {
        validateRuleShape(rule, `routing.rules[${index}]`, fail);
      });
    }
  }
  if (overlay.playbooks !== undefined) {
    if (!isPlainObject(overlay.playbooks)) fail("playbooks must be an object.");
    for (const [id, value] of Object.entries(overlay.playbooks as Record<string, unknown>)) {
      if (!isPlainObject(value)) fail(`playbooks.${id} must be an object.`);
      const playbook = value as Record<string, unknown>;
      if (playbook.label !== undefined && typeof playbook.label !== "string") {
        fail(`playbooks.${id}.label must be a string.`);
      }
      if (playbook.prompt !== undefined && typeof playbook.prompt !== "string") {
        fail(`playbooks.${id}.prompt must be a string.`);
      }
    }
  }
  if (overlay.gates !== undefined) {
    if (!isPlainObject(overlay.gates)) fail("gates must be an object.");
    validateGatesShape(overlay.gates as Record<string, unknown>, fail);
  }
}

function validateRuleShape(
  value: unknown,
  where: string,
  fail: (message: string) => never,
): void {
  if (!isPlainObject(value)) fail(`${where} must be an object.`);
  const rule = value as Record<string, unknown>;
  if (rule.id !== undefined && typeof rule.id !== "string") fail(`${where}.id must be a string.`);
  if (rule.playbook !== undefined && typeof rule.playbook !== "string") {
    fail(`${where}.playbook must be a string.`);
  }
  for (const key of ["vagueness", "why"] as const) {
    if (rule[key] !== undefined && typeof rule[key] !== "string") {
      fail(`${where}.${key} must be a string.`);
    }
  }
  for (const key of ["all", "any", "none"] as const) {
    if (rule[key] !== undefined) {
      if (!Array.isArray(rule[key])) fail(`${where}.${key} must be an array.`);
      for (const name of rule[key] as unknown[]) {
        if (typeof name !== "string") fail(`${where}.${key} must contain strings.`);
      }
    }
  }
}

function validateGatesShape(
  gates: Record<string, unknown>,
  fail: (message: string) => never,
): void {
  if (gates.critic !== undefined) {
    if (!isPlainObject(gates.critic)) fail("gates.critic must be an object.");
    const critic = gates.critic as Record<string, unknown>;
    if (critic.enabled !== undefined && typeof critic.enabled !== "boolean") {
      fail("gates.critic.enabled must be a boolean.");
    }
    for (const key of ["minScore", "maxRevisions"] as const) {
      if (critic[key] !== undefined) {
        if (typeof critic[key] !== "number" || !Number.isFinite(critic[key])) {
          fail(`gates.critic.${key} must be a number.`);
        }
      }
    }
  }
  if (gates.planMode !== undefined) {
    if (!isPlainObject(gates.planMode)) fail("gates.planMode must be an object.");
    const planMode = gates.planMode as Record<string, unknown>;
    for (const key of ["enabled", "requireApproval", "implementOnlyAfterExplicitBuild"] as const) {
      if (planMode[key] !== undefined && typeof planMode[key] !== "boolean") {
        fail(`gates.planMode.${key} must be a boolean.`);
      }
    }
  }
  for (const key of [
    "askOnlyBlockingQuestions",
    "doNotInventRequirements",
    "requireOutcomeTracking",
  ] as const) {
    if (gates[key] !== undefined && typeof gates[key] !== "boolean") {
      fail(`gates.${key} must be a boolean.`);
    }
  }
  if (gates.track !== undefined) {
    if (!isPlainObject(gates.track)) fail("gates.track must be an object.");
    const track = gates.track as Record<string, unknown>;
    for (const key of [
      "batchSize",
      "maxRounds",
      "maxStalledRounds",
      "maxEventAttempts",
      "maxOpenCodeFailures",
      "maxDurationMs",
    ] as const) {
      if (track[key] !== undefined) {
        if (typeof track[key] !== "number" || !Number.isFinite(track[key])) {
          fail(`gates.track.${key} must be a number.`);
        }
      }
    }
    for (const key of ["batchValidationScripts", "finalValidationScripts"] as const) {
      if (track[key] !== undefined) {
        if (!Array.isArray(track[key])) {
          fail(`gates.track.${key} must be an array.`);
        }
        for (const name of track[key] as unknown[]) {
          if (typeof name !== "string" || name.trim().length === 0) {
            fail(`gates.track.${key} must contain non-empty strings.`);
          }
        }
      }
    }
  }
}

function validatePolicy(value: unknown, origin: string): void {
  const fail = (message: string): never => {
    throw new Error(`Invalid policy (${origin}): ${message}`);
  };
  if (!isPlainObject(value)) fail("expected an object.");
  const policy = value as Record<string, unknown>;
  if (typeof policy.version !== "number" || !Number.isFinite(policy.version)) {
    fail("version must be a number.");
  }
  if (!isPlainObject(policy.routing)) fail("routing must be an object.");
  const routing = policy.routing as Record<string, unknown>;
  if (typeof routing.fallback !== "string" || routing.fallback.trim().length === 0) {
    fail("routing.fallback must be a non-empty string.");
  }
  if (!Array.isArray(routing.rules)) fail("routing.rules must be an array.");
  const rules = routing.rules as unknown[];
  rules.forEach((rule, index) => {
    validateRuleShape(rule, `routing.rules[${index}]`, fail);
    if (!isPlainObject(rule)) return;
    const row = rule as Record<string, unknown>;
    if (typeof row.id !== "string" || row.id.trim().length === 0) {
      fail(`routing.rules[${index}].id must be a non-empty string.`);
    }
    if (typeof row.playbook !== "string" || row.playbook.trim().length === 0) {
      fail(`routing.rules[${index}].playbook must be a non-empty string.`);
    }
  });
  if (!isPlainObject(policy.playbooks)) fail("playbooks must be an object.");
  const playbooks = policy.playbooks as Record<string, unknown>;
  for (const [id, playbook] of Object.entries(playbooks)) {
    if (!isPlainObject(playbook)) fail(`playbooks.${id} must be an object.`);
    const row = playbook as Record<string, unknown>;
    if (typeof row.label !== "string" || row.label.trim().length === 0) {
      fail(`playbooks.${id}.label must be a non-empty string.`);
    }
  }
  const knownPlaybook = (id: unknown, where: string): void => {
    if (typeof id !== "string" || !(id in playbooks)) {
      fail(`${where} refers to unknown playbook "${String(id)}".`);
    }
  };
  knownPlaybook(routing.fallback, "routing.fallback");
  rules.forEach((rule, index) => {
    if (isPlainObject(rule)) {
      knownPlaybook((rule as Record<string, unknown>).playbook, `routing.rules[${index}].playbook`);
    }
  });
  if (!isPlainObject(policy.gates)) fail("gates must be an object.");
  validateGatesShape(policy.gates as Record<string, unknown>, fail);
  const gates = policy.gates as Record<string, unknown>;
  if (!isPlainObject(gates.critic)) fail("gates.critic must be an object.");
  if (!isPlainObject(gates.planMode)) fail("gates.planMode must be an object.");
  if (!isPlainObject(gates.track)) fail("gates.track must be an object.");
}

function deepMerge(base: unknown, overlay: unknown): unknown {
  if (Array.isArray(overlay)) return [...overlay];
  if (isPlainObject(base) && isPlainObject(overlay)) {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(overlay)) {
      out[key] = key in out ? deepMerge(out[key], value) : value;
    }
    return out;
  }
  return overlay;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
