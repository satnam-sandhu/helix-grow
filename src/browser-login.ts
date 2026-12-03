import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";

const execFileAsync = promisify(execFile);

const REGISTERED_REDIRECT = "http://127.0.0.1/callback";
const CALLBACK_PATH = "/callback";
const DEFAULT_TIMEOUT_MS = 3 * 60 * 1000;

export type BrowserSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  clientId: string;
};

export async function browserLogin(options: {
  apiUrl: string;
  fetchImpl?: typeof fetch;
  openBrowser?: (url: string) => Promise<void>;
  onUrl?: (url: string) => void;
  timeoutMs?: number;
}): Promise<BrowserSession> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiUrl = options.apiUrl.replace(/\/$/, "");
  const { server, port } = await listenOnLoopback();
  const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
  const { verifier, challenge } = createPkce();
  const state = randomBytes(16).toString("base64url");
  try {
    const clientId = await registerClient(apiUrl, fetchImpl);
    const authorizeUrl = authorizeRequest({ apiUrl, clientId, redirectUri, state, challenge });
    options.onUrl?.(authorizeUrl);
    const pending = waitForCode(server, state, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const open = options.openBrowser ?? openSystemBrowser;
    try {
      await open(authorizeUrl);
    } catch {
      // The URL was already printed. The callback server keeps waiting.
    }
    const code = await pending;
    return await exchangeCode({ apiUrl, fetchImpl, clientId, redirectUri, code, verifier });
  } finally {
    await closeServer(server);
  }
}

export async function refreshAccessToken(options: {
  apiUrl: string;
  clientId: string;
  refreshToken: string;
  fetchImpl?: typeof fetch;
}): Promise<BrowserSession> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const body = await postForm(fetchImpl, options.apiUrl, "/oauth/token", {
    grant_type: "refresh_token",
    refresh_token: options.refreshToken,
    client_id: options.clientId,
  });
  return sessionFromToken(body, options.clientId);
}

export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export async function openSystemBrowser(url: string): Promise<void> {
  if (process.platform === "darwin") {
    await execFileAsync("open", [url]);
    return;
  }
  if (process.platform === "win32") {
    await execFileAsync("cmd", ["/c", "start", "", url]);
    return;
  }
  await execFileAsync("xdg-open", [url]);
}

async function registerClient(apiUrl: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(endpoint(apiUrl, "/oauth/register"), {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Helix Grow",
      redirect_uris: [REGISTERED_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "onboarding",
    }),
  });
  const body = await readJson(response);
  if (!response.ok) {
    throw new Error(`Could not start Helix sign-in (${response.status}): ${errorText(body)}`);
  }
  const clientId = stringField(body, "client_id");
  if (!clientId) throw new Error("Helix did not return a login client id.");
  return clientId;
}

function authorizeRequest(input: {
  apiUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
}): string {
  const url = endpoint(input.apiUrl, "/oauth/authorize");
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("scope", "onboarding");
  return url.toString();
}

async function exchangeCode(input: {
  apiUrl: string;
  fetchImpl: typeof fetch;
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): Promise<BrowserSession> {
  const body = await postForm(input.fetchImpl, input.apiUrl, "/oauth/token", {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
    code_verifier: input.verifier,
  });
  return sessionFromToken(body, input.clientId);
}

function sessionFromToken(body: unknown, clientId: string): BrowserSession {
  const accessToken = stringField(body, "access_token");
  const refreshToken = stringField(body, "refresh_token");
  const expiresIn = numberField(body, "expires_in");
  if (!accessToken || !refreshToken || expiresIn === undefined) {
    throw new Error("Helix sign-in did not return a session.");
  }
  return {
    accessToken,
    refreshToken,
    clientId,
    expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
  };
}

async function postForm(
  fetchImpl: typeof fetch,
  apiUrl: string,
  path: string,
  fields: Record<string, string>,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(endpoint(apiUrl, path), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot reach Helix API at ${apiUrl} (${detail})`);
  }
  const body = await readJson(response);
  if (!response.ok) {
    throw new Error(`Helix sign-in failed (${response.status}): ${errorText(body)}`);
  }
  return body;
}

function waitForCode(server: http.Server, expectedState: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error: Error | null, code?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(code ?? "");
    };
    const timer = setTimeout(() => {
      finish(new Error("Timed out waiting for browser sign-in. Run grow login again."));
    }, timeoutMs);

    server.on("request", (req, res) => {
      void handleCallback(req, res);
    });

    async function handleCallback(req: http.IncomingMessage, res: http.ServerResponse) {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== CALLBACK_PATH) {
        await sendHtml(res, 404, "Not found", "<p>Not found.</p>");
        return;
      }
      const oauthError = url.searchParams.get("error");
      if (oauthError) {
        const description = url.searchParams.get("error_description") || oauthError;
        await sendHtml(res, 400, "Sign-in cancelled", `<p>${escapeHtml(description)}</p>`);
        finish(new Error(oauthError === "access_denied" ? "Sign-in was cancelled." : description));
        return;
      }
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      if (state !== expectedState || !code) {
        await sendHtml(res, 400, "Sign-in failed", "<p>This sign-in redirect was not valid.</p>");
        finish(new Error("Browser redirect did not match this login attempt."));
        return;
      }
      await sendHtml(
        res,
        200,
        "Signed in to Helix",
        "<p>Signed in. You can close this tab and return to the terminal.</p>",
      );
      finish(null, code);
    }
  });
}

function listenOnLoopback(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Could not listen for the sign-in redirect."));
        return;
      }
      resolve({ server, port: address.port });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

function sendHtml(res: http.ServerResponse, status: number, title: string, body: string): Promise<void> {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  return new Promise((resolve) => {
    res.end(html, () => resolve());
  });
}

function endpoint(apiUrl: string, path: string): URL {
  return new URL(path, `${apiUrl.replace(/\/$/, "")}/`);
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorText(body: unknown): string {
  if (!body || typeof body !== "object") return "request failed";
  const record = body as { error_description?: unknown; error?: unknown; detail?: unknown };
  for (const value of [record.error_description, record.detail, record.error]) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "request failed";
}

function stringField(body: unknown, key: string): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberField(body: unknown, key: string): number | undefined {
  if (!body || typeof body !== "object") return undefined;
  const value = (body as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
