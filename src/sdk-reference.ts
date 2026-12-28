import type { EnvReads } from "./init.js";

/**
 * Authoritative Helix Cauldron SDK surface used by the planner and bounded
 * fallback workers. Keep this in sync with cauldron/sdk/cauldron.ts.
 */
export const CAULDRON_SDK_IMPORT = 'import { createClient } from "helix-cauldron";';

export function cauldronSdkApiLines(env?: EnvReads): string[] {
  return [
    "Helix Cauldron SDK API (authoritative; use only this surface):",
    CAULDRON_SDK_IMPORT,
    "const client = createClient({ key, host }); // create once at startup",
    "client.track(eventName, properties);",
    "client.identify(userId, personProperties); // userId stays opaque; personProperties may carry profile fields like email, name, phone",
    "client.exposure(experimentId, variant);",
    "client.reset(); // log out or account switch: rotates the anonymous id and clears the identified user",
    "await client.flush(); // optional explicit flush for shutdown/tests; track/identify batch automatically on a timer",
    "There is NO default export and NO init, capture, group, register, alias, or get_distinct_id method.",
    ...(env
      ? [
          `The CLI writes the SDK key and ingest host into .env.local; this app's code must read them as ${env.key} and ${env.host}. Do not keep the old provider env vars as the source of truth.`,
        ]
      : []),
    "Migration equivalents: posthog.init(...) -> createClient({ key, host }); posthog.capture(name, props) -> client.track(name, props); posthog.identify(userId, props) -> client.identify(userId, props); posthog.reset() -> client.reset(); posthog.register(...) super properties are already merged into every event by the wrapper, so remove the register calls or merge them into the wrapper; posthog.group/alias have no SDK method, so preserve org_id in shared event properties or a small module-level org context merged by the wrapper instead of inventing client.group/alias or silently dropping it.",
    "Identify personProperties may include email, name, and phone (PostHog-style profile fields); track and exposure properties still drop personal-data keys, and userId must stay opaque (never an email or phone number).",
    "Never write posthog-shaped calls (default import, init, capture, group, register, alias, get_distinct_id) against helix-cauldron. Never remove behavior with a comment-only replacement unless the plan records it as an approved change.",
  ];
}

export const CAULDRON_SDK_API_LINES = cauldronSdkApiLines();
