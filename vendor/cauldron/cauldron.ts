/**
 * Unpublished Helix Cauldron client. One file for the browser and for Node.
 * init stores the key and host. It does not call the network.
 */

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

export function collectBody(batch: CollectItem[], sentAt = new Date().toISOString()): CollectBody {
  return { sent_at: sentAt, batch }
}

export function createClient(options: {
  key: string
  host: string
  anonymousId?: string
  transport?: Transport
  flushMs?: number
}) {
  const host = options.host.replace(/\/$/, "")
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
