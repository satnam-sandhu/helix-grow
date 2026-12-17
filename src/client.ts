import { parseWhoAmI, type WhoAmI } from "./session.js";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export type HelixClient = {
  apiUrl: string;
  health(): Promise<{ status: string }>;
  whoami(): Promise<WhoAmI>;
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
};

export function createClient(options: {
  apiUrl: string;
  accessToken?: string;
  auth?: "bearer" | "cookie";
  fetchImpl?: typeof fetch;
  /** Called once on a 401 to get a fresh access token; returns null if not refreshable. */
  onUnauthorized?: () => Promise<string | null>;
}): HelixClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiUrl = options.apiUrl.replace(/\/$/, "");
  let accessToken = options.accessToken;

  async function request(
    path: string,
    authed: boolean,
    body?: unknown,
    retried = false,
  ): Promise<unknown> {
    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (authed) {
      if (!accessToken) {
        throw new ApiError(401, "Not logged in. Run grow login.");
      }
      if (options.auth === "bearer") {
        headers.set("Authorization", `Bearer ${accessToken}`);
      } else {
        headers.set("Cookie", `access_token=${accessToken}`);
      }
    }
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, `${apiUrl}/`), {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ApiError(0, `Cannot reach Helix API at ${apiUrl} (${detail})`);
    }
    if (response.status === 401 && authed && !retried && options.onUnauthorized) {
      const next = await options.onUnauthorized();
      if (next) {
        accessToken = next;
        return request(path, authed, body, true);
      }
    }
    const text = await response.text();
    const payload = text.length > 0 ? parseJson(text) : null;
    if (!response.ok) {
      throw new ApiError(response.status, errorMessage(response.status, payload));
    }
    return payload;
  }

  return {
    apiUrl,
    async health() {
      const body = await request("/health", false);
      if (!body || typeof body !== "object") return { status: "ok" };
      const status = (body as { status?: unknown }).status;
      return { status: typeof status === "string" ? status : "ok" };
    },
    async whoami() {
      return parseWhoAmI(await request("/auth/me", true));
    },
    get(path: string) {
      return request(path, true);
    },
    post(path: string, body: unknown) {
      return request(path, true, body);
    },
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorMessage(status: number, body: unknown): string {
  if (status === 401) return "Helix rejected the session. Run grow login again.";
  const detail = detailOf(body);
  if (detail) return `Helix API ${status}: ${detail}`;
  return `Helix API ${status}`;
}

function detailOf(body: unknown): string | null {
  if (!body || typeof body !== "object") {
    return typeof body === "string" && body.trim() ? body.trim() : null;
  }
  const detail = (body as { detail?: unknown }).detail;
  if (typeof detail === "string") return detail;
  return null;
}
