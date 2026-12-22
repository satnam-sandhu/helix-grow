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
        await sendHtml(res, 404, "Not found", "Not found.", "error");
        return;
      }
      const oauthError = url.searchParams.get("error");
      if (oauthError) {
        const description = url.searchParams.get("error_description") || oauthError;
        await sendHtml(res, 400, "Sign-in cancelled", description, "error");
        finish(new Error(oauthError === "access_denied" ? "Sign-in was cancelled." : description));
        return;
      }
      const state = url.searchParams.get("state") ?? "";
      const code = url.searchParams.get("code") ?? "";
      if (state !== expectedState || !code) {
        await sendHtml(res, 400, "Sign-in failed", "This sign-in redirect was not valid.", "error");
        finish(new Error("Browser redirect did not match this login attempt."));
        return;
      }
      await sendHtml(
        res,
        200,
        "Signed in to Helix",
        "You can close this tab and return to the terminal.",
        "success",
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

const LOGO_SVG =
  '<svg class="logo" viewBox="0 0 23 23" fill="none" aria-hidden="true">' +
  '<path d="M1.30568 0H6.35841C7.07885 0 7.66409 0.58504 7.66409 1.30524V7.66345H1.30568C0.585237 7.66345 0 7.07841 0 6.35821V1.30524C0 0.58504 0.585237 0 1.30568 0Z" fill="currentColor"/>' +
  '<path d="M16.7188 0H21.6132C22.3781 0 22.9981 0.619795 22.9981 1.3844V6.27712C22.9981 7.04172 22.3761 7.66345 21.6113 7.66345H16.7169C15.952 7.66345 15.3301 7.04172 15.3301 6.27712V1.38633C15.3301 0.621726 15.952 0 16.7169 0H16.7188Z" fill="currentColor"/>' +
  '<path d="M1.3868 15.3366H6.28116C7.04602 15.3366 7.66795 15.9583 7.66795 16.7229V21.6156C7.66795 22.3802 7.04602 23.0019 6.28116 23.0019H1.38487C0.620003 23.0019 0 22.3821 0 21.6175V16.7248C0 15.9602 0.621935 15.3385 1.3868 15.3385V15.3366Z" fill="currentColor"/>' +
  '<path d="M7.66602 7.66345H13.6555C14.5807 7.66345 15.334 8.41454 15.334 9.34134V15.3288H9.34447C8.4193 15.3288 7.66602 14.5777 7.66602 13.6509V7.66345Z" fill="currentColor"/>' +
  '<path d="M15.334 15.3365H21.6943C22.4148 15.3365 23 15.9216 23 16.6418V21.6928C23 22.413 22.4148 22.9981 21.6943 22.9981H16.6416C15.9211 22.9981 15.3359 22.413 15.3359 21.6928V15.3346L15.334 15.3365Z" fill="currentColor"/>' +
  "</svg>";

const SUCCESS_ICON =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<path d="m5 12.5 4.5 4.5L19 7.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

const ERROR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7"/>' +
  '<path d="M12 7.5v5.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
  '<circle cx="12" cy="16.3" r="1" fill="currentColor"/>' +
  "</svg>";

const CALLBACK_STYLE = `
:root {
  color-scheme: light dark;
  --bg-base: #faf9f9;
  --sea-ink: #2e2b28;
  --sea-ink-soft: #8e8a84;
  --lagoon: #932857;
  --line: #e5e5e5;
  --surface: rgba(255, 255, 255, 0.82);
  --success: #1f7a4d;
  --success-soft: #e3f4ea;
  --danger: #b42318;
  --danger-soft: #fde8e7;
  --card-shadow: 0 20px 50px rgba(0, 0, 0, 0.14);
  --mesh-blue: rgba(176, 224, 230, 0.55);
  --mesh-lavender: rgba(230, 230, 250, 0.55);
  --mesh-pink: rgba(251, 207, 232, 0.55);
  --mesh-peach: rgba(255, 218, 185, 0.55);
  --mesh-teal: transparent;
  --mesh-berry: transparent;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg-base: #0a1418;
    --sea-ink: #d7ece8;
    --sea-ink-soft: #afcdc8;
    --lagoon: #60d7cf;
    --line: rgba(141, 229, 219, 0.18);
    --surface: rgba(16, 30, 34, 0.82);
    --success: #7fd6a4;
    --success-soft: rgba(127, 214, 164, 0.14);
    --danger: #f4877f;
    --danger-soft: rgba(244, 135, 127, 0.14);
    --card-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    --mesh-blue: rgba(50, 143, 151, 0.35);
    --mesh-lavender: rgba(100, 149, 237, 0.24);
    --mesh-pink: rgba(147, 112, 219, 0.2);
    --mesh-peach: rgba(60, 179, 113, 0.2);
    --mesh-teal: rgba(96, 215, 207, 0.22);
    --mesh-berry: rgba(147, 40, 87, 0.18);
  }
}
* { box-sizing: border-box; }
html, body { min-height: 100%; }
body {
  margin: 0;
  font-family: 'Manrope', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
  background: var(--bg-base);
  color: var(--sea-ink);
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.mesh {
  position: fixed;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  background: var(--bg-base);
}
.mesh::before {
  content: '';
  position: absolute;
  inset: -15%;
  background:
    radial-gradient(ellipse 88% 52% at 50% 102%, var(--mesh-blue), transparent 72%),
    radial-gradient(ellipse 105% 78% at 50% 58%, var(--mesh-lavender), transparent 68%),
    radial-gradient(115% 90% at 50% 28%, var(--mesh-pink), transparent 64%),
    radial-gradient(72% 105% at -8% 45%, var(--mesh-peach), transparent 58%),
    radial-gradient(72% 105% at 108% 45%, var(--mesh-peach), transparent 58%),
    radial-gradient(ellipse 130% 80% at 50% -5%, var(--mesh-teal), transparent 52%);
  animation: mesh-drift 22s ease-in-out infinite alternate;
}
.mesh::after {
  content: '';
  position: absolute;
  inset: 0;
  background: radial-gradient(ellipse 90% 70% at 50% 50%, transparent 35%, var(--bg-base) 100%);
  opacity: 0.35;
}
@media (prefers-color-scheme: dark) {
  .mesh::before {
    background:
      radial-gradient(ellipse 70% 50% at 20% 25%, var(--mesh-teal), transparent 65%),
      radial-gradient(ellipse 80% 60% at 80% 20%, var(--mesh-blue), transparent 65%),
      radial-gradient(ellipse 70% 55% at 50% 85%, var(--mesh-berry), transparent 68%),
      radial-gradient(ellipse 60% 50% at 10% 70%, var(--mesh-pink), transparent 65%);
  }
  .mesh::after { opacity: 0.2; }
}
@keyframes mesh-drift {
  0% { transform: translate3d(0, 0, 0) scale(1); }
  50% { transform: translate3d(2%, -2%, 0) scale(1.04); }
  100% { transform: translate3d(-2%, 2%, 0) scale(1.02); }
}
.shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1.5rem;
  padding: 2rem 1.25rem;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 0.625rem;
  color: var(--sea-ink);
  animation: rise 480ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.brand .logo { width: 1.75rem; height: 1.75rem; color: var(--lagoon); flex-shrink: 0; }
.brand-word {
  font-family: 'Source Serif 4', Georgia, 'Times New Roman', serif;
  font-size: 1.5rem;
  font-weight: 700;
  line-height: 1.1;
  letter-spacing: -0.02em;
}
.card {
  width: 100%;
  max-width: 400px;
  padding: 2rem 1.875rem 1.75rem;
  border-radius: 15px;
  border: 1px solid var(--line);
  background: var(--surface);
  box-shadow: var(--card-shadow);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  text-align: center;
  animation: rise 560ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes rise {
  from { opacity: 0; transform: translateY(12px); }
  to { opacity: 1; transform: translateY(0); }
}
.icon-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 3.25rem;
  height: 3.25rem;
  margin: 0 auto 1rem;
  border-radius: 999px;
}
.icon-badge svg { width: 1.5rem; height: 1.5rem; }
.icon-badge.success {
  background: var(--success-soft);
  color: var(--success);
  box-shadow: 0 0 0 6px color-mix(in srgb, var(--success) 10%, transparent);
}
.icon-badge.error { background: var(--danger-soft); color: var(--danger); }
h1 {
  margin: 0;
  font-size: 1.375rem;
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.3;
}
.message {
  margin: 0.625rem auto 0;
  max-width: 19rem;
  font-size: 0.9rem;
  color: var(--sea-ink-soft);
}
.page-footer {
  font-size: 0.75rem;
  color: var(--sea-ink-soft);
  text-align: center;
  animation: rise 640ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@media (prefers-reduced-motion: reduce) {
  .mesh::before, .brand, .card, .page-footer { animation: none; }
}
@media (max-width: 420px) {
  .card { padding: 1.75rem 1.25rem 1.5rem; }
}
`;

function sendHtml(
  res: http.ServerResponse,
  status: number,
  title: string,
  message: string,
  tone: "success" | "error",
): Promise<void> {
  const icon = tone === "success" ? SUCCESS_ICON : ERROR_ICON;
  const footer =
    tone === "success"
      ? "Secure sign-in for Helix and connected apps."
      : "Return to your terminal and run grow login to try again.";
  const html =
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<link rel="preconnect" href="https://fonts.googleapis.com">` +
    `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>` +
    `<link href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&` +
    `family=Source+Serif+4:opsz,wght@8..60,600;8..60,700&display=swap" rel="stylesheet">` +
    `<title>${escapeHtml(title)} · Helix</title><style>${CALLBACK_STYLE}</style></head><body>` +
    `<div class="mesh" aria-hidden="true"></div>` +
    `<main class="shell">` +
    `<div class="brand">${LOGO_SVG}<span class="brand-word">Helix</span></div>` +
    `<section class="card"><div class="icon-badge ${tone}" aria-hidden="true">${icon}</div>` +
    `<h1>${escapeHtml(title)}</h1>` +
    `<p class="message">${escapeHtml(message)}</p>` +
    `</section>` +
    `<p class="page-footer">${escapeHtml(footer)}</p>` +
    `</main></body></html>`;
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
