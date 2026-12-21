import type { Policy } from "../policy.js";

/**
 * Packaged default policy. Kept as a plain TypeScript object so the build does
 * not need to copy JSON assets into dist.
 */
export const DEFAULT_POLICY: Policy = {
  version: 1,
  signals: {
    wouldInventRequirements:
      "True when the request is too vague and planning would have to invent product requirements.",
    sourceReadable: "True when repository source can be read enough to plan from evidence.",
    hasExistingInstrumentation: "True when the repository already tracks analytics events.",
    userKeepsExistingInstrumentation:
      "True when the user wants to keep existing instrumentation and only plan funnels.",
    userMigratesExisting:
      "True when the user wants to replace existing instrumentation with Helix Cauldron.",
  },
  routing: {
    rules: [
      {
        id: "discovery-invented-requirements",
        playbook: "discovery",
        vagueness: "high",
        why: "The request would invent product requirements instead of deriving them from source.",
        any: ["wouldInventRequirements"],
      },
      {
        id: "discovery-unreadable-source",
        playbook: "discovery",
        vagueness: "high",
        why: "The repository source is not readable enough to plan from evidence.",
        none: ["sourceReadable"],
      },
      {
        id: "keep-existing-funnels",
        playbook: "funnels-only",
        why: "The repository already has instrumentation and the user wants to keep it.",
        all: ["hasExistingInstrumentation", "userKeepsExistingInstrumentation"],
      },
      {
        id: "migrate-existing",
        playbook: "migration",
        why: "The repository already has instrumentation and the user wants to migrate it.",
        all: ["hasExistingInstrumentation", "userMigratesExisting"],
      },
      {
        id: "instrument-new",
        playbook: "instrumentation",
        why: "The repository has no existing instrumentation to preserve or migrate.",
        none: ["hasExistingInstrumentation"],
      },
    ],
    fallback: "discovery",
  },
  playbooks: {
    discovery: {
      label: "Discovery",
      prompt:
        "Ask only blocking questions. Do not draft an instrumentation plan until the product requirements are clear.",
    },
    "funnels-only": {
      label: "Funnels only",
      prompt:
        "Use only event names the existing instrumentation already sends. Do not plan new instrumentation or a migration.",
    },
    migration: {
      label: "Migration",
      prompt:
        "Plan a migration that replaces existing tracking calls with Helix Cauldron and fills journey gaps.",
    },
    instrumentation: {
      label: "Instrumentation",
      prompt:
        "Plan full instrumentation with funnels, outcomes, and source-backed event hints.",
    },
  },
  gates: {
    critic: { enabled: true, minScore: 8, maxRevisions: 1 },
    planMode: {
      enabled: true,
      requireApproval: true,
      implementOnlyAfterExplicitBuild: true,
    },
    askOnlyBlockingQuestions: true,
    doNotInventRequirements: true,
    requireOutcomeTracking: true,
    track: {
      batchSize: 25,
      maxRounds: 3,
      maxStalledRounds: 2,
      maxEventAttempts: 3,
      maxOpenCodeFailures: 2,
      maxDurationMs: 2700000,
      batchValidationScripts: [],
      finalValidationScripts: ["typecheck", "lint", "build", "test"],
    },
  },
};
