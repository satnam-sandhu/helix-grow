import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The deployed Helix engine. Every command targets it unless something overrides. */
export const CLOUD_API_URL = "https://helix-engine.wekan.company";

/** Hosted Cauldron ingest. What a cloud engine hands the installed SDK. */
export const CLOUD_INGEST_URL = "https://helix-cauldron-ingest.wekan.company";

export const DEFAULT_API_URL = CLOUD_API_URL;

export type TokenType = "bearer" | "cookie";

export type TuiSettings = {
  sound?: boolean;
  animations?: boolean;
};

export type GrowConfig = {
  apiUrl: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  clientId?: string;
  tokenType?: TokenType;
  projectId?: string;
  orgId?: string;
  tui?: TuiSettings;
};

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.HELIX_GROW_CONFIG?.trim();
  if (override) return override;
  return path.join(os.homedir(), ".helix", "grow.json");
}

export function readConfig(file: string): GrowConfig {
  if (!fs.existsSync(file)) {
    return { apiUrl: DEFAULT_API_URL };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`Grow config at ${file} is not valid JSON`);
  }
  if (!raw || typeof raw !== "object") {
    throw new Error(`Grow config at ${file} is not an object`);
  }
  const body = raw as Record<string, unknown>;
  const stored = typeof body.apiUrl === "string" && body.apiUrl.trim()
    ? body.apiUrl.trim().replace(/\/$/, "")
    : "";
  // A host installed by an older CLI pinned localhost for good. Treat a loopback
  // host as unpinned so the cloud default applies; local dev passes --api-url or
  // HELIX_API_URL, and a non-loopback host (self-hosted) still wins.
  const apiUrl = stored.length > 0 && !isLoopbackUrl(stored) ? stored : DEFAULT_API_URL;
  return {
    apiUrl,
    accessToken: stringField(body.accessToken),
    refreshToken: stringField(body.refreshToken),
    expiresAt: numberField(body.expiresAt),
    clientId: stringField(body.clientId),
    tokenType: body.tokenType === "bearer" || body.tokenType === "cookie" ? body.tokenType : undefined,
    projectId: stringField(body.projectId),
    orgId: stringField(body.orgId),
    tui: tuiField(body.tui),
  };
}

export function writeConfig(file: string, config: GrowConfig): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const apiUrl = config.apiUrl.trim().replace(/\/$/, "");
  // A loopback target is a per-run override (--api-url / HELIX_API_URL), not a
  // pin: leave it out so the next run returns to the cloud default.
  const body: Omit<GrowConfig, "apiUrl"> & { apiUrl?: string } = apiUrl.length > 0 && !isLoopbackUrl(apiUrl)
    ? { apiUrl }
    : {};
  if (config.accessToken) body.accessToken = config.accessToken;
  if (config.refreshToken) body.refreshToken = config.refreshToken;
  if (typeof config.expiresAt === "number") body.expiresAt = config.expiresAt;
  if (config.clientId) body.clientId = config.clientId;
  if (config.tokenType) body.tokenType = config.tokenType;
  if (config.projectId) body.projectId = config.projectId;
  if (config.orgId) body.orgId = config.orgId;
  if (config.tui && (typeof config.tui.sound === "boolean" || typeof config.tui.animations === "boolean")) {
    body.tui = {
      sound: config.tui.sound === true,
      animations: config.tui.animations !== false,
    };
  }
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

/**
 * Which engine this run talks to, in order: --api-url, HELIX_API_URL, the host
 * pinned in ~/.helix/grow.json, then the cloud deployment.
 */
export function resolveApiUrl(
  flagsApiUrl: string | undefined,
  env: NodeJS.ProcessEnv,
  config: GrowConfig,
): string {
  const fromFlag = flagsApiUrl?.trim();
  if (fromFlag) return fromFlag.replace(/\/$/, "");
  const fromEnv = env.HELIX_API_URL?.trim();
  if (fromEnv) return fromEnv.replace(/\/$/, "");
  return config.apiUrl.replace(/\/$/, "");
}

/** localhost, 127.x, ::1, and *.localhost. These are dev targets, never pins. */
export function isLoopbackUrl(value: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(value).hostname;
  } catch {
    return false;
  }
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}

function stringField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function tuiField(value: unknown): TuiSettings | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const tui: TuiSettings = {};
  if (typeof raw.sound === "boolean") tui.sound = raw.sound;
  if (typeof raw.animations === "boolean") tui.animations = raw.animations;
  return Object.keys(tui).length > 0 ? tui : undefined;
}
