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
};

export function createClient(options: {
  apiUrl: string;
  accessToken?: string;
  auth?: "bearer" | "cookie";
  fetchImpl?: typeof fetch;
}): HelixClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiUrl = options.apiUrl.replace(/\/$/, "");

  async function request(path: string, authed: boolean): Promise<unknown> {
    const headers = new Headers({ Accept: "application/json" });
    if (authed) {
      if (!options.accessToken) {
        throw new ApiError(401, "Not logged in. Run grow login.");
      }
      if (options.auth === "bearer") {
        headers.set("Authorization", `Bearer ${options.accessToken}`);
      } else {
        headers.set("Cookie", `access_token=${options.accessToken}`);
      }
    }
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, `${apiUrl}/`), { headers });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ApiError(0, `Cannot reach Helix API at ${apiUrl} (${detail})`);
    }
    const text = await response.text();
    const body = text.length > 0 ? parseJson(text) : null;
    if (!response.ok) {
      throw new ApiError(response.status, errorMessage(response.status, body));
    }
    return body;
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
