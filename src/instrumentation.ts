import fs from "node:fs";
import path from "node:path";

export type ProviderKind = "analytics" | "experiments" | "both";

export type InstrumentationProvider = {
  id: string;
  name: string;
  kind: ProviderKind;
  evidence: string[];
};

export type InstrumentationDetection = {
  providers: InstrumentationProvider[];
  cauldron: boolean;
};

type Marker = { label: string; pattern: RegExp };

type ProviderDefinition = {
  id: string;
  name: string;
  kind: ProviderKind;
  packages?: string[];
  /** Only checked when one of this provider's packages is installed. */
  patterns?: Marker[];
  /** Checked even when no package is installed, for script tags and snippets. */
  standalonePatterns?: Marker[];
};

const PROVIDERS: ProviderDefinition[] = [
  {
    id: "posthog",
    name: "PostHog",
    kind: "analytics",
    packages: ["posthog-js", "posthog-node", "posthog-react-native", "posthog"],
    patterns: [{ label: "posthog init/capture", pattern: /\bposthog\.(?:init|capture|identify)\s*\(/ }],
  },
  {
    id: "amplitude",
    name: "Amplitude",
    kind: "analytics",
    packages: [
      "@amplitude/analytics-browser",
      "@amplitude/analytics-react-native",
      "@amplitude/analytics-node",
      "amplitude-js",
    ],
    patterns: [{ label: "amplitude init/track", pattern: /\bamplitude\.(?:init|track|identify)\s*\(/ }],
  },
  {
    id: "mixpanel",
    name: "Mixpanel",
    kind: "analytics",
    packages: ["mixpanel", "mixpanel-browser", "mixpanel-react-native", "react-native-mixpanel"],
    patterns: [{ label: "mixpanel init/track", pattern: /\bmixpanel\.(?:init|track|identify)\s*\(/ }],
  },
  {
    id: "segment",
    name: "Segment",
    kind: "analytics",
    packages: [
      "@segment/analytics-next",
      "@segment/analytics-node",
      "@segment/analytics-react-native",
      "analytics-node",
    ],
    patterns: [{ label: "analytics track", pattern: /\banalytics\.(?:load|track|identify|page)\s*\(/ }],
  },
  {
    id: "heap",
    name: "Heap",
    kind: "analytics",
    standalonePatterns: [{ label: "heap snippet", pattern: /\bheap\.(?:load|track|identify)\s*\(/ }],
  },
  {
    id: "google_analytics",
    name: "Google Analytics",
    kind: "analytics",
    packages: ["react-ga", "react-ga4", "ga-4-react", "@analytics/google-analytics"],
    standalonePatterns: [
      { label: "gtag", pattern: /\bgtag\s*\(/ },
      { label: "gtag script", pattern: /googletagmanager\.com\/gtag\/js/ },
      { label: "GTM dataLayer", pattern: /\bdataLayer\.push\s*\(/ },
    ],
  },
  {
    id: "plausible",
    name: "Plausible",
    kind: "analytics",
    packages: ["plausible-tracker", "@plausible-analytics/tracker"],
    patterns: [{ label: "plausible event", pattern: /\bplausible\s*\(/ }],
    standalonePatterns: [{ label: "plausible script", pattern: /plausible\.io\/js/ }],
  },
  {
    id: "matomo",
    name: "Matomo",
    kind: "analytics",
    packages: ["matomo-tracker", "@datapunt/matomo-tracker-js", "matomo-tracker-react"],
    standalonePatterns: [{ label: "matomo queue", pattern: /\b_paq\.push\s*\(/ }],
  },
  {
    id: "umami",
    name: "Umami",
    kind: "analytics",
    packages: ["umami", "@umami/node"],
    patterns: [{ label: "umami track", pattern: /\bumami\.(?:track|identify)\s*\(/ }],
  },
  {
    id: "fathom",
    name: "Fathom",
    kind: "analytics",
    packages: ["fathom-client", "fathom-client-react"],
    patterns: [{ label: "fathom track", pattern: /\bfathom\.(?:trackGoal|trackPageview)\s*\(/ }],
  },
  {
    id: "snowplow",
    name: "Snowplow",
    kind: "analytics",
    packages: ["@snowplow/browser-tracker", "@snowplow/node-tracker", "snowplow-tracker"],
    patterns: [{ label: "snowplow track", pattern: /\bsnowplow\s*\(/ }],
  },
  {
    id: "rudderstack",
    name: "RudderStack",
    kind: "analytics",
    packages: ["rudder-sdk-js", "@rudderstack/analytics-js"],
    patterns: [{ label: "rudderanalytics track", pattern: /\brudderanalytics\.(?:load|track)\s*\(/ }],
  },
  {
    id: "statsig",
    name: "Statsig",
    kind: "experiments",
    packages: ["statsig-js", "@statsig/js-client", "@statsig/react-bindings"],
    patterns: [{ label: "statsig event", pattern: /\bstatsig\.(?:initialize|logEvent)\s*\(/ }],
  },
  {
    id: "growthbook",
    name: "GrowthBook",
    kind: "experiments",
    packages: ["@growthbook/growthbook", "@growthbook/growthbook-react", "growthbook"],
    patterns: [{ label: "growthbook usage", pattern: /\bgrowthbook\b/ }],
  },
  {
    id: "launchdarkly",
    name: "LaunchDarkly",
    kind: "experiments",
    packages: ["launchdarkly-js-client-sdk", "launchdarkly-react-client-sdk", "ldclient-js"],
    patterns: [{ label: "LDClient usage", pattern: /\bLDClient\b/ }],
  },
  {
    id: "optimizely",
    name: "Optimizely",
    kind: "experiments",
    packages: ["@optimizely/optimizely-sdk", "optimizely-sdk", "react-optimizely"],
    patterns: [{ label: "optimizely usage", pattern: /\boptimizely\b/ }],
  },
  {
    id: "vercel_analytics",
    name: "Vercel Analytics",
    kind: "analytics",
    packages: ["@vercel/analytics"],
  },
  {
    id: "firebase_analytics",
    name: "Firebase Analytics",
    kind: "analytics",
    packages: ["@react-native-firebase/analytics"],
    patterns: [{ label: "firebase analytics", pattern: /\bfirebase\.analytics\s*\(/ }],
  },
  {
    id: "fullstory",
    name: "FullStory",
    kind: "analytics",
    packages: ["@fullstory/browser", "fullstory"],
    patterns: [{ label: "FullStory usage", pattern: /\bFullStory\b/ }],
  },
];

const SCAN_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".html",
  ".vue",
  ".svelte",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".vercel",
  "coverage",
  ".helix",
  "vendor",
  "test",
  "tests",
  "__tests__",
  "e2e",
  "cypress",
  "playwright",
]);

const MAX_FILES = 2000;
const MAX_BYTES = 200_000;

export function detectInstrumentation(dir: string): InstrumentationDetection {
  const deps = readDependencies(dir);
  const cauldron =
    deps.has("@helix/cauldron") || fs.existsSync(path.join(dir, ".helix", "cauldron"));
  const files = sourceFiles(dir);
  const found: InstrumentationProvider[] = [];

  for (const definition of PROVIDERS) {
    const evidence: string[] = [];
    let packageMatched = false;
    for (const name of definition.packages ?? []) {
      if (deps.has(name)) {
        packageMatched = true;
        evidence.push(`package.json: ${name}`);
      }
    }

    const markers = [
      ...(packageMatched ? definition.patterns ?? [] : []),
      ...(definition.standalonePatterns ?? []),
    ];
    if (markers.length > 0) {
      for (const file of files) {
        if (evidence.length >= 5) break;
        const text = readText(file);
        if (!text) continue;
        const marker = markers.find((item) => item.pattern.test(text));
        if (marker) evidence.push(`${relative(dir, file)}: ${marker.label}`);
      }
    }

    if (evidence.length > 0) {
      found.push({
        id: definition.id,
        name: definition.name,
        kind: definition.kind,
        evidence: unique(evidence).slice(0, 5),
      });
    }
  }

  return { providers: found, cauldron };
}

export function describeInstrumentation(detection: InstrumentationDetection): string {
  if (detection.providers.length === 0) return "No existing analytics instrumentation was detected.";
  return detection.providers
    .map((provider) => `${provider.name}: ${provider.evidence.slice(0, 3).join("; ")}`)
    .join("\n");
}

function readDependencies(dir: string): Set<string> {
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return new Set();
  try {
    const body = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    const deps = new Set<string>();
    for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
      const value = body[field];
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      for (const name of Object.keys(value as Record<string, unknown>)) deps.add(name);
    }
    return deps;
  } catch {
    return new Set();
  }
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  walk(dir, files);
  return files.slice(0, MAX_FILES);
}

function walk(dir: string, files: string[]): void {
  if (files.length >= MAX_FILES) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (files.length >= MAX_FILES) return;
    if (entry.name.startsWith(".") && entry.name !== ".env.example") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SCAN_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    if (/\.(?:test|spec)\.[^.]+$/i.test(entry.name)) continue;
    files.push(full);
  }
}

function readText(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    if (stat.size > MAX_BYTES) return null;
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function relative(dir: string, file: string): string {
  return path.relative(dir, file) || path.basename(file);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
