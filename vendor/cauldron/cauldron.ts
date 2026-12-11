/**
 * Unpublished Helix Cauldron client. One file for the browser and for Node.
 * init stores the key and host in .env.local. Events go to Helix Cauldron's
 * hosted ingest endpoint unless the caller passes a host to createClient.
 */

/** Hosted Helix Cauldron ingest. The default target for every track call. */
export const DEFAULT_INGEST_URL = "https://helix-cauldron-ingest.wekan.company"

export type CollectItem = {
  event_id: string
  type: "track" | "identify" | "exposure"
  timestamp: string
  anonymous_id: string
  user_id?: string
  event?: string
  properties?: Record<string, unknown>
  person_properties?: Record<string, unknown>
  experiment_id?: string
  variant?: string
}

export type CollectBody = {
  sent_at: string
  batch: CollectItem[]
}

type Transport = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  status: number
  json: () => Promise<{ retry_after?: number }>
}>

const ANON_KEY = "cauldron_anonymous_id"

function newId(): string {
  const cryptoRef = globalThis.crypto
  if (cryptoRef?.randomUUID) return cryptoRef.randomUUID()
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const value = (Math.random() * 16) | 0
    return (char === "x" ? value : (value & 0x3) | 0x8).toString(16)
  })
}

function anonymousId(supplied?: string): string {
  if (supplied) return supplied
  const storage = (globalThis as { localStorage?: Storage }).localStorage
  if (storage) {
    const existing = storage.getItem(ANON_KEY)
    if (existing) return existing
    const created = newId()
    storage.setItem(ANON_KEY, created)
    return created
  }
  return newId()
}

/**
 * Property keys that carry personal data. Dropped before anything is queued, so
 * a call site that passes an email or a name cannot leak it to the collector.
 */
const PII_KEYS = new Set([
  "email",
  "e-mail",
  "email_address",
  "phone",
  "phone_number",
  "mobile",
  "name",
  "first_name",
  "last_name",
  "full_name",
  "display_name",
  "username",
  "address",
  "street",
  "zip",
  "postcode",
  "ip",
  "ip_address",
  "password",
  "token",
  "secret",
  "ssn",
  "dob",
  "date_of_birth",
])

const MAX_VALUE_LENGTH = 512

/** Drop personal-data keys and cap runaway values. */
export function scrubProperties(
  properties: Record<string, unknown> = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(properties)) {
    if (PII_KEYS.has(key.trim().toLowerCase())) continue
    if (value === null || value === undefined) continue
    if (typeof value === "string" && value.length > MAX_VALUE_LENGTH) {
      out[key] = value.slice(0, MAX_VALUE_LENGTH)
      continue
    }
    out[key] = value
  }
  return out
}

/** A user id is an opaque identifier: never an email, never a phone number. */
export function scrubUserId(userId: string): string | undefined {
  const trimmed = userId.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.includes("@")) return undefined
  if (/^\+?[\d\s().-]{7,}$/.test(trimmed)) return undefined
  return trimmed.slice(0, 128)
}

export function collectBody(batch: CollectItem[], sentAt = new Date().toISOString()): CollectBody {
  const clean = batch.map((item) => ({
    ...item,
    user_id: item.user_id === undefined ? undefined : scrubUserId(item.user_id),
    properties: item.properties === undefined ? undefined : scrubProperties(item.properties),
    person_properties:
      item.person_properties === undefined ? undefined : scrubProperties(item.person_properties),
  }))
  return { sent_at: sentAt, batch: clean }
}

/** CAULDRON_HOST (or HELIX_CAULDRON_HOST) from the process, when the SDK runs in Node. */
function envHost(): string | undefined {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
  const value = env?.CAULDRON_HOST?.trim() || env?.HELIX_CAULDRON_HOST?.trim()
  return value && value.length > 0 ? value : undefined
}

/**
 * Host resolution: an explicit host beats the environment, which beats the
 * hosted endpoint. Pass host: createClient({ key, host: "http://localhost:8091" })
 * to send to a local or self-hosted Cauldron.
 */
export function resolveIngestUrl(host?: string): string {
  const chosen = host?.trim() || envHost() || DEFAULT_INGEST_URL
  return chosen.replace(/\/$/, "")
}

export function createClient(options: {
  key: string
  host?: string
  anonymousId?: string
  transport?: Transport
  flushMs?: number
}) {
  const host = resolveIngestUrl(options.host)
  const anon = anonymousId(options.anonymousId)
  const queue: CollectItem[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let sends = 0
  const transport: Transport =
    options.transport ??
    (async (url, init) => {
      const response = await fetch(url, init)
      return { status: response.status, json: () => response.json() }
    })

  function enqueue(item: CollectItem) {
    queue.push(item)
    if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined
        void flush()
      }, options.flushMs ?? 1000)
    }
  }

  async function post(body: CollectBody, attempt = 0): Promise<void> {
    sends += 1
    const response = await transport(`${host}/v1/collect`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    })
    if (response.status === 429 && attempt < 3) {
      const payload: { retry_after?: number } = await response.json().catch((): { retry_after?: number } => ({}))
      const parsed = Number(payload.retry_after)
      const wait = Number.isFinite(parsed) && parsed >= 0 ? parsed : 1
      await new Promise((resolve) => setTimeout(resolve, wait * 1000))
      return post(body, attempt + 1)
    }
    if (response.status >= 500 && attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)))
      return post(body, attempt + 1)
    }
  }

  async function flush(): Promise<void> {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (queue.length === 0) return
    const batch = queue.splice(0, queue.length)
    await post(collectBody(batch))
  }

  return {
    get anonymousId() {
      return anon
    },
    get sends() {
      return sends
    },
    track(event: string, properties: Record<string, unknown> = {}) {
      enqueue({
        event_id: newId(),
        type: "track",
        event,
        timestamp: new Date().toISOString(),
        anonymous_id: anon,
        properties,
      })
    },
    identify(userId: string, personProperties: Record<string, unknown> = {}) {
      enqueue({
        event_id: newId(),
        type: "identify",
        timestamp: new Date().toISOString(),
        anonymous_id: anon,
        user_id: userId,
        person_properties: personProperties,
      })
    },
    exposure(experimentId: string, variant: string) {
      enqueue({
        event_id: newId(),
        type: "exposure",
        event: "$exposure",
        timestamp: new Date().toISOString(),
        anonymous_id: anon,
        experiment_id: experimentId,
        variant,
      })
    },
    flush,
  }
}
