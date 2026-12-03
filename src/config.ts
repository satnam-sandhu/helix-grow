import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_API_URL = "http://localhost:8000";

export type GrowConfig = {
  apiUrl: string;
  accessToken?: string;
  projectId?: string;
  orgId?: string;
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
  const apiUrl = typeof body.apiUrl === "string" && body.apiUrl.trim()
    ? body.apiUrl.trim().replace(/\/$/, "")
    : DEFAULT_API_URL;
  return {
    apiUrl,
    accessToken: stringField(body.accessToken),
    projectId: stringField(body.projectId),
    orgId: stringField(body.orgId),
  };
}

export function writeConfig(file: string, config: GrowConfig): void {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body: GrowConfig = {
    apiUrl: config.apiUrl.replace(/\/$/, ""),
  };
  if (config.accessToken) body.accessToken = config.accessToken;
  if (config.projectId) body.projectId = config.projectId;
  if (config.orgId) body.orgId = config.orgId;
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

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

function stringField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
