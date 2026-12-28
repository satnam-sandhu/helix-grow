import fs from "node:fs";
import path from "node:path";

import { eventActionBase } from "./event-batches.js";
import { isSafeEditPath, validateEditAgainstDir } from "./edit-apply.js";
import type { InstrumentationPlan, PlanEvent } from "./plan.js";
import {
  canonicalSemanticConcept,
  isSemanticConcept,
  isSemanticEntityType,
  isSemanticConceptSynonym,
} from "./semantic-ontology.js";
export { planRevisionBrief } from "./plan.js";
import type { Policy } from "./policy.js";

const PLAN_MODES = ["instrument", "migrate", "funnels-only"] as const;
const OUTCOMES = ["attempt", "success", "failure", "neutral"] as const;
const FUNNEL_BUCKETS = ["activation", "acquisition", "monetization"] as const;
const STEP_ROLES = ["entry", "connecting", "aha"] as const;
const SNAKE_CASE = /^\$?[a-z][a-z0-9_]*$/;
const MAX_PROPERTY_CONCEPTS = 500;
const MAX_IDENTITY_LINKS = 100;

export type PlanValidation = {
  ok: boolean;
  errors: string[];
  warnings: string[];
};

export type CriticScore = {
  score: number;
  passed: boolean;
  findings: string[];
};

export function validatePlan(
  plan: unknown,
  options: {
    dir?: string;
    existingEventNames?: string[];
    requiredConcepts?: string[];
    requirementsHash?: string;
    /** Edit ids already applied by the checkpoint; their anchors are gone from source. */
    appliedEditIds?: readonly string[];
  } = {},
): PlanValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!isRecord(plan)) {
    return { ok: false, errors: ["Plan must be a JSON object."], warnings };
  }

  const mode = plan.mode;
  const v3 = plan.planVersion === 3;
  if (typeof mode !== "string" || !PLAN_MODES.includes(mode as (typeof PLAN_MODES)[number])) {
    errors.push("plan.mode must be instrument, migrate, or funnels-only.");
  }
  if (typeof plan.summary !== "string" || plan.summary.trim().length === 0) {
    errors.push("plan.summary must be a non-empty string.");
  }

  const eventNames = new Set<string>();
  const eventConcepts = new Map<string, string>();
  const eventsRaw = plan.events;
  if (!Array.isArray(eventsRaw) || eventsRaw.length === 0) {
    errors.push("plan.events must be a non-empty array.");
  } else {
    const seen = new Set<string>();
    eventsRaw.forEach((raw, index) => {
      const where = `events[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${where} must be an object.`);
        return;
      }
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      if (!name) {
        errors.push(`${where}.name must be a non-empty string.`);
      } else if (!SNAKE_CASE.test(name)) {
        errors.push(`${where}.name "${name}" must be snake_case (^[a-z][a-z0-9_]*$).`);
      } else if (seen.has(name)) {
        errors.push(`Duplicate event name: ${name}.`);
      } else {
        seen.add(name);
        eventNames.add(name);
      }
      requireNonEmptyString(raw.route, `${where}.route`, errors);
      requireNonEmptyString(raw.journey, `${where}.journey`, errors);
      requireNonEmptyString(raw.why, `${where}.why`, errors);

      if (raw.outcome !== undefined) {
        if (typeof raw.outcome !== "string" || !OUTCOMES.includes(raw.outcome as (typeof OUTCOMES)[number])) {
          errors.push(`${where}.outcome must be one of attempt, success, failure, neutral.`);
        }
      }
      if (raw.action !== undefined) {
        if (typeof raw.action !== "string" || raw.action.trim().length === 0) {
          errors.push(`${where}.action must be a non-empty string when present.`);
        }
      }
      if (raw.concept !== undefined) {
        const concept = validateConceptField(raw.concept, `${where}.concept`, errors);
        if (concept && name) eventConcepts.set(name, concept);
      }
      if (raw.entityType !== undefined) {
        if (typeof raw.entityType !== "string" || raw.entityType.trim().length === 0) {
          errors.push(`${where}.entityType must be a non-empty string when present.`);
        } else if (!isSemanticEntityType(raw.entityType.trim())) {
          errors.push(`${where}.entityType "${raw.entityType.trim()}" is not a canonical entity type.`);
        }
      }
      if (raw.evidence !== undefined && typeof raw.evidence !== "string") {
        errors.push(`${where}.evidence must be a string when present.`);
      }
      if (v3) {
        if (raw.origin !== "existing" && raw.origin !== "new") {
          errors.push(`${where}.origin must be "existing" or "new" in a v3 plan.`);
        }
        if (raw.origin === "new") {
          const why = typeof raw.why === "string" ? raw.why.trim() : "";
          const route = typeof raw.route === "string" ? raw.route.trim() : "";
          if (routeSlugs([route]).has(name)) {
            errors.push(`${where}.name "${name}" looks like a route placeholder, not an event.`);
          }
          if (/^A step on a journey/i.test(why)) {
            errors.push(`${where}.name "${name}" uses placeholder journey wording; name the real user action.`);
          }
          if (
            Array.isArray(options.existingEventNames) &&
            options.existingEventNames.map((item) => String(item).trim()).includes(name)
          ) {
            errors.push(`${where} is marked new but "${name}" already exists in the repository instrumentation.`);
          }
        }
        if (
          raw.origin === "existing" &&
          Array.isArray(options.existingEventNames) &&
          !options.existingEventNames.map((item) => String(item).trim()).includes(name)
        ) {
          const builtinPageview =
            name === "$pageview" &&
            hasPageviewHintEvidence(raw.hints, options.dir);
          if (!builtinPageview) {
            errors.push(`${where} is marked existing but "${name}" is not in the repository instrumentation inventory.`);
          }
        }
      }
      if (raw.hints !== undefined) {
        validateHints(raw.hints, where, name, options.dir, errors, warnings);
      }
    });
  }

  const funnelsRaw = plan.funnels;
  if (!Array.isArray(funnelsRaw) || funnelsRaw.length === 0) {
    errors.push("plan.funnels must be a non-empty array.");
  } else {
    funnelsRaw.forEach((raw, index) => {
      const where = `funnels[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${where} must be an object.`);
        return;
      }
      if (
        typeof raw.bucket !== "string" ||
        !FUNNEL_BUCKETS.includes(raw.bucket as (typeof FUNNEL_BUCKETS)[number])
      ) {
        errors.push(`${where}.bucket must be activation, acquisition, or monetization.`);
      }
      requireNonEmptyString(raw.label, `${where}.label`, errors);
      const steps = raw.steps;
      if (!Array.isArray(steps)) {
        errors.push(`${where}.steps must be an array.`);
        return;
      }
      if (steps.length === 1) {
        errors.push(`${where} is a one-step funnel; funnels need at least two steps.`);
      } else if (steps.length < 2 || steps.length > 12) {
        errors.push(`${where}.steps must have 2 to 12 steps (got ${steps.length}).`);
      }
      const seenInFunnel = new Set<string>();
      const roles: string[] = [];
      steps.forEach((step, stepIndex) => {
        const sw = `${where}.steps[${stepIndex}]`;
        if (!isRecord(step)) {
          errors.push(`${sw} must be an object.`);
          roles.push("");
          return;
        }
        const event = typeof step.event === "string" ? step.event.trim() : "";
        if (!event) {
          errors.push(`${sw}.event must be a non-empty string.`);
        } else if (!eventNames.has(event)) {
          errors.push(`${sw}.event "${event}" is not in plan.events.`);
        }
        if (event) {
          if (seenInFunnel.has(event)) errors.push(`${where} repeats event "${event}".`);
          seenInFunnel.add(event);
        }
        requireNonEmptyString(step.label, `${sw}.label`, errors);
        const role = typeof step.role === "string" ? step.role : "";
        if (!STEP_ROLES.includes(role as (typeof STEP_ROLES)[number])) {
          errors.push(`${sw}.role must be entry, connecting, or aha.`);
        }
        if (step.concept !== undefined) {
          const concept = validateConceptField(step.concept, `${sw}.concept`, errors);
          const eventConcept = event ? eventConcepts.get(event) : undefined;
          if (concept && eventConcept && concept !== eventConcept) {
            errors.push(
              `${sw}.concept "${concept}" conflicts with event "${event}" concept "${eventConcept}".`,
            );
          }
        }
        roles.push(role);
      });
      if (roles.length > 0) {
        if (roles[0] !== "entry") errors.push(`${where} must start with an entry step.`);
        const last = roles[roles.length - 1];
        if (last !== "aha") errors.push(`${where} must end with an aha step.`);
        const entryCount = roles.filter((role) => role === "entry").length;
        const ahaCount = roles.filter((role) => role === "aha").length;
        if (entryCount !== 1) {
          errors.push(`${where} must have exactly one entry step (got ${entryCount}).`);
        }
        if (ahaCount !== 1) {
          errors.push(`${where} must have exactly one aha step (got ${ahaCount}).`);
        }
      }
    });
  }

  if (v3) {
    const funnelRows = Array.isArray(funnelsRaw) ? funnelsRaw : [];
    const buckets = funnelRows
      .filter(isRecord)
      .map((funnel) => (typeof funnel.bucket === "string" ? funnel.bucket.trim() : ""))
      .filter((bucket) => FUNNEL_BUCKETS.includes(bucket as (typeof FUNNEL_BUCKETS)[number]));
    for (const bucket of FUNNEL_BUCKETS) {
      const count = buckets.filter((item) => item === bucket).length;
      if (count > 1) {
        errors.push(`plan.funnels may contain at most one ${bucket} funnel (got ${count}).`);
      }
    }
    const gaps = Array.isArray(plan.funnelGaps) ? plan.funnelGaps : [];
    if (plan.funnelGaps !== undefined && !Array.isArray(plan.funnelGaps)) {
      errors.push("plan.funnelGaps must be an array when present.");
    }
    const gapBuckets = new Set<string>();
    gaps.forEach((raw, index) => {
      const where = `plan.funnelGaps[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${where} must be an object.`);
        return;
      }
      const bucket = typeof raw.bucket === "string" ? raw.bucket.trim() : "";
      if (!FUNNEL_BUCKETS.includes(bucket as (typeof FUNNEL_BUCKETS)[number])) {
        errors.push(`${where}.bucket must be activation, acquisition, or monetization.`);
      } else if (gapBuckets.has(bucket)) {
        errors.push(`plan.funnelGaps repeats bucket "${bucket}".`);
      } else if (buckets.includes(bucket as (typeof FUNNEL_BUCKETS)[number])) {
        errors.push(`plan.funnelGaps includes "${bucket}" but a funnel for that bucket is planned.`);
      } else {
        gapBuckets.add(bucket);
      }
      requireNonEmptyString(raw.reason, `${where}.reason`, errors);
    });
    for (const bucket of FUNNEL_BUCKETS) {
      if (!buckets.includes(bucket) && !gapBuckets.has(bucket)) {
        errors.push(
          `A v3 plan needs one ${bucket} funnel or a funnelGaps entry explaining why that bucket is unavailable.`,
        );
      }
    }
    const newEventNames = Array.isArray(eventsRaw)
      ? eventsRaw
          .filter((event): event is Record<string, unknown> => isRecord(event))
          .filter((event) => event.origin === "new")
          .map((event) => (typeof event.name === "string" ? event.name.trim() : ""))
          .filter((name) => name.length > 0)
      : [];
    const implementationEventNames = new Set(eventNames);
    if (isRecord(plan.migration) && Array.isArray(plan.migration.eventMap)) {
      for (const item of plan.migration.eventMap) {
        if (!isRecord(item)) continue;
        for (const key of ["from", "to"] as const) {
          const name = typeof item[key] === "string" ? item[key].trim() : "";
          if (name) implementationEventNames.add(name);
        }
      }
    }
    validateImplementation(
      plan.implementation,
      implementationEventNames,
      newEventNames,
      options.dir,
      errors,
      options.appliedEditIds,
    );
  }

  validatePropertyConcepts(plan.propertyConcepts, errors);
  validateIdentityMap(plan.identityMap, errors);
  validateRequiredConceptDecisions(plan, eventConcepts, options, errors);

  if (mode === "migrate") {
    const migration = plan.migration;
    if (!isRecord(migration)) {
      errors.push("A migrate plan requires a migration block with providers, gaps, and eventMap.");
    } else {
      const providers = migration.providers;
      if (!Array.isArray(providers) || providers.length === 0) {
        errors.push("plan.migration.providers must be a non-empty array.");
      } else if (!providers.every((item) => typeof item === "string" && item.trim().length > 0)) {
        errors.push("plan.migration.providers must contain non-empty strings.");
      }
      if (!Array.isArray(migration.gaps)) {
        errors.push("plan.migration.gaps must be an array.");
      } else if (!migration.gaps.every((item) => typeof item === "string")) {
        errors.push("plan.migration.gaps must contain strings.");
      }
      if (!Array.isArray(migration.eventMap)) {
        errors.push("plan.migration.eventMap must be an array.");
      } else {
        migration.eventMap.forEach((item, index) => {
          if (!isRecord(item)) {
            errors.push(`plan.migration.eventMap[${index}] must be an object.`);
            return;
          }
          requireNonEmptyString(item.from, `plan.migration.eventMap[${index}].from`, errors);
          requireNonEmptyString(item.to, `plan.migration.eventMap[${index}].to`, errors);
        });
      }
      if (migration.notes !== undefined) {
        if (!Array.isArray(migration.notes)) {
          errors.push("plan.migration.notes must be an array when present.");
        } else if (!migration.notes.every((item) => typeof item === "string")) {
          errors.push("plan.migration.notes must contain strings.");
        }
      }
      if (v3) {
        const inventory = migration.inventory;
        if (!Array.isArray(inventory)) {
          errors.push("A v3 migrate plan requires plan.migration.inventory from the deterministic scan.");
        } else {
          const invNames = new Set<string>();
          inventory.forEach((item, index) => {
            if (!isRecord(item)) {
              errors.push(`plan.migration.inventory[${index}] must be an object.`);
              return;
            }
            const name = typeof item.name === "string" ? item.name.trim() : "";
            if (!name) {
              errors.push(`plan.migration.inventory[${index}].name must be non-empty.`);
              return;
            }
            if (invNames.has(name)) {
              errors.push(`plan.migration.inventory repeats event "${name}".`);
            }
            invNames.add(name);
            if (item.callSites !== undefined && !Array.isArray(item.callSites)) {
              errors.push(`plan.migration.inventory[${index}].callSites must be an array when present.`);
            }
          });
          const waived = new Set(
            Array.isArray(migration.waivers)
              ? migration.waivers
                  .filter(isRecord)
                  .map((item) => (typeof item.event === "string" ? item.event.trim() : ""))
                  .filter((item) => item.length > 0)
              : [],
          );
          const fromSet = new Set(
            Array.isArray(migration.eventMap)
              ? migration.eventMap
                  .filter(isRecord)
                  .map((item) => (typeof item.from === "string" ? item.from.trim() : ""))
                  .filter((item) => item.length > 0)
              : [],
          );
          const uncovered = [...invNames].filter(
            (name) => !fromSet.has(name) && !waived.has(name),
          );
          for (const name of uncovered) {
            errors.push(
              `Existing event "${name}" has no migration.eventMap mapping or approved waiver.`,
            );
          }
          const coverage = migration.coverage;
          if (!isRecord(coverage)) {
            errors.push("A v3 migrate plan requires plan.migration.coverage.");
          } else {
            if (coverage.existingEvents !== invNames.size) {
              errors.push(
                `plan.migration.coverage.existingEvents must equal the inventory count (${invNames.size}).`,
              );
            }
            if (!Array.isArray(coverage.missing)) {
              errors.push("plan.migration.coverage.missing must be an array.");
            } else if (coverage.missing.length > 0) {
              for (const name of coverage.missing) {
                if (!waived.has(String(name))) {
                  errors.push(`Migration coverage is missing existing event "${name}" with no waiver.`);
                }
              }
            }
          }
          const waivers = migration.waivers;
          if (waivers !== undefined) {
            if (!Array.isArray(waivers)) {
              errors.push("plan.migration.waivers must be an array when present.");
            } else {
              waivers.forEach((raw, index) => {
                if (!isRecord(raw)) {
                  errors.push(`plan.migration.waivers[${index}] must be an object.`);
                  return;
                }
                requireNonEmptyString(raw.event, `plan.migration.waivers[${index}].event`, errors);
                requireNonEmptyString(raw.reason, `plan.migration.waivers[${index}].reason`, errors);
              });
            }
          }
        }
      }
    }
  }

  if (mode === "funnels-only" && Array.isArray(options.existingEventNames)) {
    const allowed = new Set(options.existingEventNames.map((name) => String(name).trim()));
    for (const name of eventNames) {
      if (!allowed.has(name)) {
        errors.push(
          `funnels-only plan invented event "${name}" that is not in existingEventNames.`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

function validateRequiredConceptDecisions(
  plan: Record<string, unknown>,
  eventConcepts: Map<string, string>,
  options: {
    requiredConcepts?: string[];
    requirementsHash?: string;
  },
  errors: string[],
): void {
  const unmappedRaw = plan.unmappedConcepts;
  const unmapped = new Map<string, string>();
  if (unmappedRaw !== undefined) {
    if (!Array.isArray(unmappedRaw)) {
      errors.push("plan.unmappedConcepts must be an array when present.");
    } else {
      unmappedRaw.forEach((raw, index) => {
        const where = `unmappedConcepts[${index}]`;
        if (!isRecord(raw)) {
          errors.push(`${where} must be an object.`);
          return;
        }
        const concept = validateConceptField(raw.concept, `${where}.concept`, errors);
        const reasonText = typeof raw.reason === "string" ? raw.reason.trim() : "";
        if (!reasonText) {
          errors.push(`${where}.reason must be a non-empty string.`);
        }
        if (!concept) return;
        if (unmapped.has(concept)) {
          errors.push(`Duplicate unmapped concept: ${concept}.`);
          return;
        }
        unmapped.set(concept, reasonText || "no_supporting_event");
      });
    }
  }
  const mapped = new Set(eventConcepts.values());
  const required = options.requiredConcepts
    ? [...new Set(options.requiredConcepts.map((item) => item.trim()).filter(Boolean))]
    : undefined;
  if (required) {
    const requiredSet = new Set(required);
    for (const concept of required) {
      const isMapped = mapped.has(concept);
      const isUnmapped = unmapped.has(concept);
      if (isMapped && isUnmapped) {
        errors.push(
          `Concept "${concept}" is both mapped to an event and listed in unmappedConcepts.`,
        );
      } else if (!isMapped && !isUnmapped) {
        errors.push(
          `Required KPI concept "${concept}" is neither mapped to an event nor listed in unmappedConcepts.`,
        );
      }
    }
    for (const concept of unmapped.keys()) {
      if (!requiredSet.has(concept)) {
        errors.push(
          `unmappedConcepts entry "${concept}" is not an event-mappable required KPI concept.`,
        );
      }
    }
  }
  if (options.requirementsHash !== undefined) {
    const planHashValue =
      typeof plan.requirementsHash === "string" ? plan.requirementsHash.trim() : "";
    if (!planHashValue) {
      errors.push("plan.requirementsHash is required when KPI requirements are available.");
    } else if (planHashValue !== options.requirementsHash) {
      errors.push(
        "KPI requirements changed since the plan was drafted; re-run planning.",
      );
    }
  }
}

function validateConceptField(
  value: unknown,
  where: string,
  errors: string[],
): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${where} must be a non-empty canonical concept id.`);
    return undefined;
  }
  const concept = value.trim();
  if (!isSemanticConcept(concept)) {
    if (isSemanticConceptSynonym(concept)) {
      const canonical = canonicalSemanticConcept(concept);
      errors.push(
        `${where} "${concept}" is a synonym of canonical concept "${canonical}"; use "${canonical}".`,
      );
    } else {
      errors.push(`${where} "${concept}" is not a canonical concept id.`);
    }
    return undefined;
  }
  return concept;
}

function validatePropertyConcepts(value: unknown, errors: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push("plan.propertyConcepts must be an array when present.");
    return;
  }
  if (value.length > MAX_PROPERTY_CONCEPTS) {
    errors.push(`plan.propertyConcepts must have at most ${MAX_PROPERTY_CONCEPTS} entries.`);
  }
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const where = `propertyConcepts[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${where} must be an object.`);
      return;
    }
    if (raw.event !== undefined) {
      if (typeof raw.event !== "string" || raw.event.trim().length === 0) {
        errors.push(`${where}.event must be a non-empty string when present.`);
      } else if (raw.event.trim().length > 256) {
        errors.push(`${where}.event must be at most 256 characters.`);
      }
    }
    const property = typeof raw.property === "string" ? raw.property.trim() : "";
    if (!property) {
      errors.push(`${where}.property must be a non-empty string.`);
    } else if (property.length > 128) {
      errors.push(`${where}.property must be at most 128 characters.`);
    }
    if (raw.concept === undefined) {
      errors.push(`${where}.concept must be a non-empty canonical concept id.`);
    } else {
      validateConceptField(raw.concept, `${where}.concept`, errors);
    }
    if (raw.unit !== undefined) {
      if (typeof raw.unit !== "string" || raw.unit.trim().length === 0) {
        errors.push(`${where}.unit must be a non-empty string when present.`);
      } else if (raw.unit.trim().length > 64) {
        errors.push(`${where}.unit must be at most 64 characters.`);
      }
    }
    if (property) {
      const event = typeof raw.event === "string" ? raw.event.trim() : "";
      const key = `${event}\u0000${property}`;
      if (seen.has(key)) {
        errors.push(`Duplicate property concept for "${property}"${event ? ` on ${event}` : ""}.`);
      }
      seen.add(key);
    }
  });
}

function validateIdentityMap(value: unknown, errors: string[]): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    errors.push("plan.identityMap must be an array when present.");
    return;
  }
  if (value.length > MAX_IDENTITY_LINKS) {
    errors.push(`plan.identityMap must have at most ${MAX_IDENTITY_LINKS} entries.`);
  }
  const seen = new Set<string>();
  value.forEach((raw, index) => {
    const where = `identityMap[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${where} must be an object.`);
      return;
    }
    const entityType =
      typeof raw.entityType === "string" ? raw.entityType.trim() : "";
    if (!entityType) {
      errors.push(`${where}.entityType must be a non-empty string.`);
    } else if (!isSemanticEntityType(entityType)) {
      errors.push(`${where}.entityType "${entityType}" is not a canonical entity type.`);
    }
    const sourceField =
      typeof raw.sourceField === "string" ? raw.sourceField.trim() : "";
    if (!sourceField) {
      errors.push(`${where}.sourceField must be a non-empty string.`);
    } else if (sourceField.length > 64) {
      errors.push(`${where}.sourceField must be at most 64 characters.`);
    }
    if (raw.targetField !== undefined) {
      if (typeof raw.targetField !== "string" || raw.targetField.trim().length === 0) {
        errors.push(`${where}.targetField must be a non-empty string when present.`);
      } else if (raw.targetField.trim().length > 64) {
        errors.push(`${where}.targetField must be at most 64 characters.`);
      }
    }
    if (raw.notes !== undefined) {
      if (typeof raw.notes !== "string") {
        errors.push(`${where}.notes must be a string when present.`);
      } else if (raw.notes.trim().length > 500) {
        errors.push(`${where}.notes must be at most 500 characters.`);
      }
    }
    if (entityType && sourceField) {
      const key = `${entityType}\u0000${sourceField}`;
      if (seen.has(key)) {
        errors.push(`Duplicate identity link for "${entityType}:${sourceField}".`);
      }
      seen.add(key);
    }
  });
}

const PAGEVIEW_HINT_RE = /trackPageView\s*\(|['"]PAGEVIEW['"]|\bPAGEVIEW\b|\$pageview/i;

/** A custom pageview tracker justifies `$pageview` even when the scan missed it. */
function hasPageviewHintEvidence(hints: unknown, dir: string | undefined): boolean {
  if (!dir || !Array.isArray(hints)) return false;
  for (const hint of hints) {
    if (!isRecord(hint) || typeof hint.file !== "string" || !hint.file.trim()) continue;
    const target = path.resolve(dir, hint.file);
    try {
      if (!fs.existsSync(target)) continue;
      const text = fs.readFileSync(target, "utf8").slice(0, 400_000);
      if (PAGEVIEW_HINT_RE.test(text)) return true;
    } catch {
      // Unreadable hint files simply provide no evidence.
    }
  }
  return false;
}

function validateHints(
  value: unknown,
  where: string,
  eventName: string,
  dir: string | undefined,
  errors: string[],
  warnings: string[],
): void {
  if (!Array.isArray(value)) {
    errors.push(`${where}.hints must be an array.`);
    return;
  }
  value.forEach((hint, index) => {
    const hw = `${where}.hints[${index}]`;
    if (!isRecord(hint)) {
      errors.push(`${hw} must be an object.`);
      return;
    }
    if (typeof hint.file !== "string" || hint.file.trim().length === 0) {
      errors.push(`${hw}.file must be a non-empty string.`);
    } else if (dir) {
      const target = path.resolve(dir, hint.file);
      if (!fs.existsSync(target)) {
        warnings.push(
          `${eventName ? `Event ${eventName}: ` : ""}hint file not found: ${hint.file}`,
        );
      }
    }
    if (
      hint.line !== undefined &&
      !(typeof hint.line === "number" && Number.isInteger(hint.line) && hint.line >= 1)
    ) {
      errors.push(`${hw}.line must be a positive integer when present.`);
    }
    if (
      hint.surface !== undefined &&
      (typeof hint.surface !== "string" || hint.surface.trim().length === 0)
    ) {
      errors.push(`${hw}.surface must be a non-empty string when present.`);
    }
  });
}

function routeSlugs(routes: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const route of routes) {
    const clean = String(route ?? "")
      .split("?")[0]
      .split("#")[0]
      .trim();
    const parts = clean.split("/").filter((part) => part.length > 0 && !part.startsWith(":"));
    const last = parts[parts.length - 1];
    if (!last) continue;
    out.add(last.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""));
  }
  return out;
}

const EDIT_OPS = ["insert_before", "insert_after", "replace", "remove"] as const;
const EDIT_KINDS = ["migration", "new_event", "sdk_wire", "config"] as const;

function validateImplementation(
  value: unknown,
  eventNames: Set<string>,
  newEventNames: readonly string[],
  dir: string | undefined,
  errors: string[],
  appliedEditIds?: readonly string[],
): void {
  const appliedEdits = new Set(appliedEditIds ?? []);
  if (value === undefined) return;
  if (!isRecord(value)) {
    errors.push("plan.implementation must be an object when present.");
    return;
  }
  if (
    value.strategy !== "migrate_only" &&
    value.strategy !== "migrate_and_insert" &&
    value.strategy !== "insert_only"
  ) {
    errors.push("plan.implementation.strategy must be migrate_only, migrate_and_insert, or insert_only.");
  }
  const editsRaw = value.edits;
  if (!Array.isArray(editsRaw)) {
    errors.push("plan.implementation.edits must be an array.");
    return;
  }
  const ids = new Set<string>();
  const editedEvents = new Set<string>();
  editsRaw.forEach((raw, index) => {
    const where = `plan.implementation.edits[${index}]`;
    if (!isRecord(raw)) {
      errors.push(`${where} must be an object.`);
      return;
    }
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id) errors.push(`${where}.id must be a non-empty string.`);
    else if (ids.has(id)) errors.push(`${where}.id repeats "${id}".`);
    else ids.add(id);
    const file = typeof raw.file === "string" ? raw.file.trim() : "";
    if (!file) errors.push(`${where}.file must be a non-empty string.`);
    else if (!isSafeEditPath(file)) errors.push(`${where}.file is not an allowed edit path: ${file}`);
    if (raw.lineHint !== undefined && !(typeof raw.lineHint === "number" && Number.isInteger(raw.lineHint) && raw.lineHint >= 1)) {
      errors.push(`${where}.lineHint must be a positive integer.`);
    }
    const anchor = typeof raw.anchor === "string" ? raw.anchor : "";
    if (!anchor.trim()) errors.push(`${where}.anchor must be a non-empty string.`);
    if (raw.occurrence !== undefined && !(typeof raw.occurrence === "number" && Number.isInteger(raw.occurrence) && raw.occurrence >= 1)) {
      errors.push(`${where}.occurrence must be a positive integer when present.`);
    }
    if (!EDIT_OPS.includes(raw.op as (typeof EDIT_OPS)[number])) {
      errors.push(`${where}.op must be insert_before, insert_after, replace, or remove.`);
    }
    if (raw.op === "remove") {
      if (raw.text !== undefined && typeof raw.text !== "string") {
        errors.push(`${where}.text must be a string when present.`);
      }
    } else if (typeof raw.text !== "string" || raw.text.trim().length === 0) {
      errors.push(`${where}.text must be a non-empty string.`);
    } else if (typeof raw.text === "string") {
      validateSdkEditText(raw.text, `${where}.text`, errors);
      validateBehaviorReplacement(raw.text, raw.anchor, where, errors);
    }
    if (!EDIT_KINDS.includes(raw.kind as (typeof EDIT_KINDS)[number])) {
      errors.push(`${where}.kind must be migration, new_event, sdk_wire, or config.`);
    }
    if (raw.baseSha256 !== undefined) {
      if (typeof raw.baseSha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.baseSha256)) {
        errors.push(`${where}.baseSha256 must be a 64-character lowercase hex string.`);
      }
    }
    if (raw.event !== undefined) {
      if (typeof raw.event !== "string" || raw.event.trim().length === 0) {
        errors.push(`${where}.event must be a non-empty string when present.`);
      } else {
        const eventName = raw.event.trim();
        if (!eventNames.has(eventName)) {
          errors.push(`${where}.event "${eventName}" is not in plan.events or migration.eventMap.`);
        } else {
          editedEvents.add(eventName);
        }
      }
    }
    if (dir && file && isSafeEditPath(file) && anchor.trim() && !appliedEdits.has(id)) {
      const issue = validateEditAgainstDir(dir, raw as never);
      if (issue) errors.push(`${where}: ${issue}`);
    }
  });
  const fallbackEvents = new Set<string>();
  if (value.fallbackTasks !== undefined) {
    if (!Array.isArray(value.fallbackTasks)) {
      errors.push("plan.implementation.fallbackTasks must be an array when present.");
    } else {
      value.fallbackTasks.forEach((raw, index) => {
        const where = `plan.implementation.fallbackTasks[${index}]`;
        if (!isRecord(raw)) {
          errors.push(`${where} must be an object.`);
          return;
        }
        const id = typeof raw.id === "string" ? raw.id.trim() : "";
        if (!id) errors.push(`${where}.id must be a non-empty string.`);
        else if (ids.has(id)) errors.push(`${where}.id repeats "${id}".`);
        else ids.add(id);
        if (typeof raw.prompt !== "string" || raw.prompt.trim().length === 0) {
          errors.push(`${where}.prompt must be a non-empty string.`);
        }
        if (raw.files !== undefined) {
          if (!Array.isArray(raw.files)) {
            errors.push(`${where}.files must be an array when present.`);
          } else {
            raw.files.forEach((file, fileIndex) => {
              if (typeof file !== "string" || !file.trim()) {
                errors.push(`${where}.files[${fileIndex}] must be a non-empty string.`);
              } else if (!isSafeEditPath(file.trim())) {
                errors.push(`${where}.files[${fileIndex}] is not an allowed edit path: ${file}`);
              }
            });
          }
        }
        if (raw.event !== undefined) {
          if (typeof raw.event !== "string" || raw.event.trim().length === 0) {
            errors.push(`${where}.event must be a non-empty string when present.`);
          } else {
            const eventName = raw.event.trim();
            if (!eventNames.has(eventName)) {
              errors.push(`${where}.event "${eventName}" is not in plan.events or migration.eventMap.`);
            } else {
              fallbackEvents.add(eventName);
            }
          }
        }
        if (raw.maxAttempts !== undefined) {
          if (
            typeof raw.maxAttempts !== "number" ||
            !Number.isInteger(raw.maxAttempts) ||
            raw.maxAttempts < 1 ||
            raw.maxAttempts > 3
          ) {
            errors.push(`${where}.maxAttempts must be an integer from 1 to 3 when present.`);
          }
        }
      });
    }
  }
  for (const name of newEventNames) {
    if (!editedEvents.has(name) && !fallbackEvents.has(name)) {
      errors.push(
        `plan.implementation has no edit or fallback task for new event "${name}"; every new event needs a deterministic edit or explicit fallback task.`,
      );
    }
  }
}

function commentOnlyText(text: string): boolean {
  const stripped = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\n)\s*\/\/[^\n]*/g, "")
    .replace(/^\s*\/\/[^\n]*$/gm, "")
    .trim();
  return stripped.length === 0;
}

function validateBehaviorReplacement(
  text: string,
  anchor: unknown,
  where: string,
  errors: string[],
): void {
  if (typeof anchor !== "string") return;
  const anchorText = anchor.trim();
  if (!commentOnlyText(text)) return;
  if (/\b(?:posthog|cauldron|client|sdk|analytics)\s*\.\s*(init|capture|identify|group|reset|alias|get_distinct_id)\s*\(/.test(anchorText)) {
    errors.push(
      `${where}: comment-only replacement removes behavior from ${anchorText}. Preserve the behavior in code or record an approved change.`,
    );
  }
  if (/\.reset\s*\(/.test(anchorText)) {
    errors.push(
      `${where}: reset must emit real client.reset() code instead of a comment.`,
    );
  }
}

function validateSdkEditText(
  text: string,
  where: string,
  errors: string[],
): void {
  if (
    /import\s+[A-Za-z_$][\w$]*\s*(?:,\s*\{[^}]*\})?\s*from\s*['"]helix-cauldron['"]/.test(
      text,
    )
  ) {
    errors.push(
      `${where}: helix-cauldron has no default export; use import { createClient } from "helix-cauldron".`,
    );
  }
  const wrongSdkImport =
    /import\s+(?:type\s+)?(?:\{[^}]*\bcreateClient\b[^}]*\}|createClient)\s*from\s*['"]([^'"]+)['"]/.exec(
      text,
    );
  if (wrongSdkImport && wrongSdkImport[1] !== "helix-cauldron") {
    errors.push(
      `${where}: createClient must be imported from "helix-cauldron", not "${wrongSdkImport[1]}".`,
    );
  }
  const badMethod = /\b(?:cauldron|client|sdk|analytics)\s*\.\s*(init|capture|group|register|alias|get_distinct_id)\s*\(/.exec(
    text,
  );
  if (badMethod) {
    errors.push(
      `${where}: unsupported helix-cauldron API ".${badMethod[1]}(...)"; createClient supports only track, identify, exposure, reset, and flush.`,
    );
  }
}

function requireNonEmptyString(value: unknown, where: string, errors: string[]): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    errors.push(`${where} must be a non-empty string.`);
  }
}

/**
 * Deterministic structural critic (0-10, default passing score 8).
 *
 * Scoring when validation has no hard errors:
 * - Evidence/journey coverage: events should carry source hints (+route/why/journey
 *   are already hard requirements). No hints costs 3; fewer than half costs 2.
 *   All events on one route with multiple events costs 1.
 * - Funnel quality: at least two funnels (-1 if fewer), at least one activation
 *   funnel (-1 if none), duplicate funnel definitions cost up to 2.
 * - Outcome coverage: no failure events costs 2; each failure action base missing
 *   an attempt or success pair costs 1 (capped at 2 deductions so a few existing
 *   unpaired source events do not block an otherwise complete plan).
 * - Completeness: fewer than three events costs 1; a very short summary costs 1.
 *
 * Hard validation errors put the score at 0-2 and fail immediately.
 */
export function criticScorePlan(
  plan: unknown,
  options: { minScore?: number } = {},
): CriticScore {
  const minScore = options.minScore ?? 8;
  const validation = validatePlan(plan);
  if (!validation.ok) {
    const score = Math.max(0, 2 - Math.max(0, validation.errors.length - 1));
    return {
      score,
      passed: false,
      findings: validation.errors.map((error) => `Validation error: ${error}`),
    };
  }

  const typed = plan as InstrumentationPlan;
  const v3 = typed.planVersion === 3;
  let score = 10;
  const findings: string[] = [];
  const deduct = (points: number, finding: string): void => {
    score -= points;
    findings.push(`-${points}: ${finding}`);
  };

  const events = typed.events;
  const funnels = typed.funnels;

  const withHints = events.filter(
    (event) => Array.isArray(event.hints) && event.hints.length > 0,
  ).length;
  if (withHints === 0) {
    deduct(3, "No events include source evidence hints.");
  } else if (withHints < Math.ceil(events.length / 2)) {
    deduct(2, `Only ${withHints} of ${events.length} events include source evidence hints.`);
  }
  const routes = new Set(events.map((event) => event.route));
  if (events.length >= 2 && routes.size === 1) {
    deduct(1, "All events share a single route; journey coverage is incomplete.");
  }

  if (!v3) {
    if (funnels.length < 2) {
      deduct(1, "Plan has fewer than two funnels.");
    }
    if (!funnels.some((funnel) => funnel.bucket === "activation")) {
      deduct(1, "Plan has no activation funnel.");
    }
  } else if (
    !funnels.some((funnel) => funnel.bucket === "activation") &&
    !(typed.funnelGaps ?? []).some((gap) => gap.bucket === "activation")
  ) {
    deduct(1, "Plan has no activation funnel or activation gap explanation.");
  }
  const seenFunnels = new Set<string>();
  let duplicateFunnels = 0;
  for (const funnel of funnels) {
    const key = `${funnel.bucket}|${funnel.steps.map((step) => step.event).join(">")}`;
    if (seenFunnels.has(key)) duplicateFunnels += 1;
    else seenFunnels.add(key);
  }
  if (duplicateFunnels > 0) {
    deduct(Math.min(2, duplicateFunnels), `Plan has ${duplicateFunnels} duplicate funnel(s).`);
  }

  if (!v3) {
    const outcomes = collectOutcomeCoverage(events);
    const failureBases = [...outcomes.entries()].filter(([, value]) => value.failure);
    if (failureBases.length === 0) {
      deduct(2, "No failure outcome events are planned.");
    } else {
      const unpaired = failureBases
        .filter(([, value]) => !value.attempt || !value.success)
        .map(([base, value]) => {
          const missing = [!value.attempt ? "attempt" : "", !value.success ? "success" : ""]
            .filter(Boolean)
            .join(" and ");
          return { base, missing };
        });
      for (const item of unpaired.slice(0, 2)) {
        deduct(
          1,
          `Failure events for "${item.base}" are missing paired ${item.missing} event(s).`,
        );
      }
    }
  }

  if (events.length < 3) {
    deduct(1, "Plan has fewer than three events.");
  }
  if (typeof typed.summary === "string" && typed.summary.trim().length < 20) {
    deduct(1, "Plan summary is too short to explain the strategy.");
  }

  const clamped = Math.max(0, Math.min(10, Math.round(score)));
  return {
    score: clamped,
    passed: clamped >= minScore,
    findings,
  };
}

export type CriticPolicyInput = {
  gates?: {
    critic?: {
      minScore?: number;
      maxRevisions?: number;
    };
  };
};

/** Prompt for a fresh critic model. This function never calls a model. */
export function criticBrief(plan: unknown, policy?: CriticPolicyInput | Policy): string {
  const critic = policy?.gates?.critic;
  const minScore = typeof critic?.minScore === "number" ? critic.minScore : 8;
  const maxRevisions = typeof critic?.maxRevisions === "number" ? critic.maxRevisions : 1;
  const serialized = JSON.stringify(plan, null, 2);
  return [
    "You are a fresh critic reviewing an instrumentation plan before implementation.",
    `Score this plan from 1 to 10. A passing score is at least ${minScore}.`,
    "Judge it on clarity, executability, journey/event coverage, outcome tracking (attempt, success, and failure pairs), and architecture risk.",
    "For v3 core plans, reject compressing a multi-stage onboarding or activation journey into a few coarse events when the plan evidence exposes real sequential milestones, and reject completion/success/opened events placed before the state actually becomes true (for example on an early button click or an intermediate step).",
    "Be strict but fair. Findings must be concrete and actionable. Do not rewrite the plan here.",
    "Return STRICT JSON only, with no prose and no Markdown fences, in exactly this shape:",
    '{"score":8,"passed":true,"findings":["..."],"revision_instructions":["..."]}',
    `If the score is below ${minScore}, set "passed" to false and put concrete revision_instructions in the JSON. Maximum revision passes: ${maxRevisions}.`,
    "",
    "Plan:",
    serialized,
  ].join("\n");
}

export function parseCriticResult(text: string): CriticScore {
  const trimmed = String(text ?? "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const raw = (fenced ? fenced[1] : trimmed).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(raw.slice(start, end + 1));
      } catch {
        throw new Error("Critic did not return valid JSON.");
      }
    } else {
      throw new Error("Critic did not return valid JSON.");
    }
  }
  if (!isRecord(parsed)) {
    throw new Error("Critic result must be a JSON object.");
  }
  const rawScore = parsed.score;
  const score =
    typeof rawScore === "number"
      ? rawScore
      : typeof rawScore === "string" && rawScore.trim().length > 0
        ? Number(rawScore)
        : Number.NaN;
  if (!Number.isFinite(score)) {
    throw new Error("Critic result is missing a numeric score.");
  }
  const clamped = Math.max(0, Math.min(10, score));
  const passed = typeof parsed.passed === "boolean" ? parsed.passed : clamped >= 8;
  let findings: string[] = [];
  if (Array.isArray(parsed.findings)) {
    findings = parsed.findings
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (isRecord(item) && typeof item.message === "string") return item.message.trim();
        return JSON.stringify(item);
      })
      .filter((item) => item.length > 0);
  } else if (typeof parsed.findings === "string" && parsed.findings.trim().length > 0) {
    findings = [parsed.findings.trim()];
  }
  return { score: clamped, passed, findings };
}

function collectOutcomeCoverage(events: PlanEvent[]): Map<
  string,
  { attempt: boolean; success: boolean; failure: boolean }
> {
  const out = new Map<string, { attempt: boolean; success: boolean; failure: boolean }>();
  for (const event of events) {
    const outcome = inferOutcome(event);
    if (outcome !== "attempt" && outcome !== "success" && outcome !== "failure") continue;
    const explicit = typeof event.action === "string" ? event.action.trim().toLowerCase() : "";
    const base = explicit || eventActionBase(event.name);
    const bucket = out.get(base) ?? { attempt: false, success: false, failure: false };
    bucket[outcome] = true;
    out.set(base, bucket);
  }
  return out;
}

function inferOutcome(event: PlanEvent): PlanEvent["outcome"] | undefined {
  if (event.outcome) return event.outcome;
  const lower = event.name.toLowerCase();
  if (/_(?:started|attempted|attempt)$/.test(lower)) return "attempt";
  if (/_(?:succeeded|success|completed|complete|finished|registered|created|configured|connected|saved|copied|accepted|uploaded|passed)$/.test(lower)) return "success";
  if (
    /_(?:failed|failure|abandoned|cancelled|canceled|exceeded|timeout|errored|error|rejected|denied|stopped)$/.test(
      lower,
    )
  ) {
    return "failure";
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
