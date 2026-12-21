import type { EnvNames } from "./init.js";

/**
 * Authoritative Helix Cauldron SDK surface used by the planner and bounded
 * fallback workers. Keep this in sync with cauldron/sdk/cauldron.ts.
 */
export const CAULDRON_SDK_IMPORT = 'import { createClient } from "helix-cauldron";';

export function cauldronSdkApiLines(env?: EnvNames): string[] {
  return [
    "Helix Cauldron SDK API (authoritative; use only this surface):",
    CAULDRON_SDK_IMPORT,
    "const client = createClient({ key, host }); // create once at startup",
    "client.track(eventName, properties);",
    "client.identify(userId, personProperties);",
    "client.exposure(experimentId, variant);",
    "await client.flush(); // optional explicit flush for shutdown/tests; track/identify batch automatically on a timer",
    "There is NO default export and NO init, capture, group, register, reset, alias, or get_distinct_id method.",
    ...(env
      ? [
          `The CLI writes .env.local keys ${env.key} and ${env.host}; migrated code and capture-disabled checks must read process.env.${env.key} and process.env.${env.host}. Do not keep the old provider env vars as the source of truth.`,
        ]
      : []),
    "Migration equivalents: posthog.init(...) -> createClient({ key, host }); posthog.capture(name, props) -> client.track(name, props); posthog.identify(userId, props) -> client.identify(userId, props); posthog.reset() -> emit real code clearing localStorage key 'cauldron_anonymous_id' in a try/catch (never a comment-only no-op); posthog.register(...) super properties are already merged into every event by the wrapper, so remove the register calls or merge them into the wrapper; posthog.group/alias have no SDK method, so preserve org_id in shared event properties or a small module-level org context merged by the wrapper instead of inventing client.group/alias or silently dropping it.",
    "Never write posthog-shaped calls (default import, init, capture, group, register, reset, alias, get_distinct_id) against helix-cauldron. Never remove behavior with a comment-only replacement unless the plan records it as an approved change.",
  ];
}

export const CAULDRON_SDK_API_LINES = cauldronSdkApiLines();
