import { refreshAccessToken } from "./browser-login.js";
import { writeConfig, type GrowConfig } from "./config.js";

/**
 * Refresh a bearer session's access token. With `force`, refresh even when the
 * stored expiry still looks valid (used after a 401 or before a long operation).
 */
export async function refreshSession(
  config: GrowConfig,
  file: string,
  apiUrl: string,
  fetchImpl: typeof fetch | undefined,
  options: { force?: boolean } = {},
): Promise<GrowConfig> {
  if (config.tokenType !== "bearer" || !config.refreshToken || !config.clientId) return config;
  const now = Math.floor(Date.now() / 1000);
  if (
    !options.force &&
    config.accessToken &&
    config.expiresAt &&
    config.expiresAt > now + 60
  ) {
    return config;
  }
  const next = await refreshAccessToken({
    apiUrl,
    clientId: config.clientId,
    refreshToken: config.refreshToken,
    fetchImpl,
  });
  const updated: GrowConfig = {
    ...config,
    apiUrl,
    accessToken: next.accessToken,
    refreshToken: next.refreshToken,
    expiresAt: next.expiresAt,
    clientId: next.clientId,
    tokenType: "bearer",
  };
  writeConfig(file, updated);
  return updated;
}
