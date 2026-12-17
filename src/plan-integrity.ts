import fs from "node:fs";
import path from "node:path";

import {
  PLAN_FILE,
  planHashForBody,
  planHashForPlan,
  planHashMatches,
  type InstrumentationPlan,
} from "./plan.js";
import { LoggedError } from "./tui.js";

export type PlanGuard = {
  file: string;
  assert(): void;
};

function tamper(detail: string): LoggedError {
  return new LoggedError(`Plan file changed after approval: ${detail}`);
}

function readPlanFile(file: string): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw tamper("the plan file is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw tamper("the plan file is not a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Guard the approved plan against edits during implementation. The approved
 * plan may hash live in memory and in `.helix/grow-plan.json`; cloud runs that
 * have no approved plan file on disk skip the file check.
 */
export function createPlanGuard(dir: string, plan: InstrumentationPlan): PlanGuard {
  if (plan.planHash && !planHashMatches(plan)) {
    throw tamper("the approved plan hash does not match its contents.");
  }
  const file = path.join(dir, PLAN_FILE);
  let required = false;
  let expectedFileHash: string | null = null;

  const initial = readPlanFile(file);
  if (initial) {
    const approved =
      initial.approved === true ||
      typeof initial.planHash === "string" ||
      Boolean(plan.planHash);
    if (approved) {
      required = true;
      if (plan.planHash) {
        if (initial.planHash !== plan.planHash) {
          throw tamper("the plan file hash does not match the approved plan hash.");
        }
        const computed = planHashForBody(initial);
        if (computed !== plan.planHash) {
          throw tamper("the plan file contents do not match the approved plan hash.");
        }
        expectedFileHash = computed;
      } else {
        const computed = planHashForBody(initial);
        const expected = planHashForPlan(plan);
        // Older approved plans did not carry a planHash and may omit defaulted
        // fields recovered by readApprovedPlan. The exact body hash is still a
        // stable baseline for detecting edits during this run.
        expectedFileHash = computed === expected ? expected : computed;
      }
    }
  }

  return {
    file,
    assert(): void {
      if (plan.planHash && !planHashMatches(plan)) {
        throw tamper("the approved plan hash does not match its contents.");
      }
      const raw = readPlanFile(file);
      if (!raw) {
        if (required) throw tamper("the plan file was removed.");
        return;
      }
      if (!required) return;
      if (raw.approved !== true) {
        throw tamper("the plan file is no longer marked approved.");
      }
      const computed = planHashForBody(raw);
      if (plan.planHash) {
        if (typeof raw.planHash !== "string" || raw.planHash !== plan.planHash) {
          throw tamper("the plan file hash is missing or changed.");
        }
        if (computed !== plan.planHash) {
          throw tamper("the plan file contents do not match the approved plan hash.");
        }
        return;
      }
      if (expectedFileHash && computed !== expectedFileHash) {
        throw tamper("the plan file contents changed after approval.");
      }
    },
  };
}
