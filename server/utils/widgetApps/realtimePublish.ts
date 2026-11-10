// Publishing one Realtime broadcast from the server, over REST.
//
// A widget backend's `ctx.realtime.publish(channel, event, payload)` has to reach
// the browsers subscribed to the app's private channel, and the server has no
// socket: the service-role client is built REST-only (supabaseService.ts stubs the
// transport), tasks are short-lived, and a Worker must not hold a WebSocket open
// for one message. Supabase's Realtime exposes exactly this as an HTTP endpoint —
// `POST /realtime/v1/api/broadcast` with the service key — so one fetch is the
// whole publish.
//
// `private: true` is load-bearing: the frontend subscribes to
// `widget-app:<deploymentId>:<channel>` as a PRIVATE channel, which is what makes
// the RLS authorisation on `realtime.messages` apply to subscribers. A public
// broadcast would reach anyone who guessed the topic.
//
// Never throws. A publish is fire-and-forget from the backend's point of view; the
// route turns `{ ok: false }` into a legible error, and nothing else depends on it.

import { ROWS_PING_CHANNEL, type AppManifest } from '~/widgets/apps/manifest'
import { readEventEnv } from '../runtimeEnv'
import type { H3Event } from 'h3'

/** Largest payload one broadcast carries (JSON bytes). Realtime's own message cap
 *  is larger, but a UI update is a value, not a dataset. */
export const REALTIME_MAX_PAYLOAD_BYTES = 8 * 1024
export const REALTIME_MAX_EVENT_CHARS = 64
const PUBLISH_TIMEOUT_MS = 10_000

/** The private topic the frontend subscribes to for one channel of one deployment. */
export function widgetAppRealtimeTopic(deploymentId: string, channel: string): string {
  return `widget-app:${deploymentId}:${channel}`
}

/**
 * The manifest as stored on the deployment row, with the host's reserved channels.
 *
 * The realtime.messages policy (0166) admits a subscriber only on a channel the stored
 * manifest declares, so the rows ping has to be declared there too. `subscribe: 'members'`
 * means the deployer and active members, all of whom have a Data tab with rows to show,
 * and nobody else: a viewer who only reads a public collection stays off it and the tab
 * says it is not live. app.json itself is untouched; a deployment made before this keeps
 * its old manifest until its next deploy, and until then its Data tab is simply not live.
 */
export function storedManifest(manifest: AppManifest): AppManifest {
  return {
    ...manifest,
    channels: { ...(manifest.channels ?? {}), [ROWS_PING_CHANNEL]: { subscribe: 'members', publish: 'backend' } }
  }
}

/** One ping per deployment per window, per isolate: a job writing 200 rows should not
 *  send 200 broadcasts to say "refetch". The Data tab re-reads once after the window,
 *  so the tail of a burst is not lost. */
export const ROWS_PING_WINDOW_MS = 1000
const ROWS_PING_TRACK_MAX = 1000
const lastRowsPing = new Map<string, number>()

export function __resetRowsPing(): void {
  lastRowsPing.clear()
}

/** Tell the Data tab rows changed: a fixed event with no row contents. Best effort and
 *  off the response path. It starts now, the caller's write has already succeeded, and
 *  nothing about its outcome can reach that caller. */
export function pingRowsChanged(deploymentId: string, event: H3Event, now = Date.now()): void {
  const last = lastRowsPing.get(deploymentId)
  if (last !== undefined && now - last < ROWS_PING_WINDOW_MS) return
  if (lastRowsPing.size >= ROWS_PING_TRACK_MAX) lastRowsPing.clear()
  lastRowsPing.set(deploymentId, now)
  const ping = publishToChannel(
    { topic: widgetAppRealtimeTopic(deploymentId, ROWS_PING_CHANNEL), event: 'changed', payload: appEventEnvelope(null) },
    { event }
  ).catch(() => {})
  if (typeof event.waitUntil === 'function') event.waitUntil(ping)
}

/** What rides inside a broadcast on an app channel: the client's decodeAppEvent
 *  reads this envelope. `from` is the publishing member's id, null when the
 *  backend speaks. */
export interface AppEventEnvelope {
  payload: unknown
  from: string | null
  at: number
}

export function appEventEnvelope(payload: unknown, from: string | null = null, at = Date.now()): AppEventEnvelope {
  return { payload, from, at }
}

export interface RealtimePublishInput {
  topic: string
  event: string
  payload: unknown
}

export interface RealtimePublishResult {
  ok: boolean
  status: number
  /** Why `ok` is false when the refusal happened before the request left. */
  reason?: string
}

interface SupabaseServerConfig {
  supabase?: { secretKey?: string; serviceKey?: string }
  public: { supabase?: { url?: string } }
}

/** The same two settings serviceRoleClient() reads, read the same way — the
 *  request-scoped Cloudflare binding first (wrangler secrets are not mirrored onto
 *  process.env), then runtimeConfig. */
export function realtimeRestSettings(event?: H3Event): { url: string; key: string } | null {
  let config: SupabaseServerConfig | null = null
  try {
    config = (event ? useRuntimeConfig(event) : useRuntimeConfig()) as unknown as SupabaseServerConfig
  } catch {
    // Outside Nitro (node tests) there is no runtime config; env only.
  }
  const url = config?.public?.supabase?.url || process.env.NUXT_PUBLIC_SUPABASE_URL || ''
  const key =
    (event ? readEventEnv(event, 'NUXT_SUPABASE_SECRET_KEY') : undefined)
    || config?.supabase?.secretKey
    || config?.supabase?.serviceKey
    || process.env.NUXT_SUPABASE_SECRET_KEY
    || ''
  if (!url || !key) return null
  return { url: url.replace(/\/+$/, ''), key }
}

/**
 * Broadcast one message on a private topic. Validates sizes first (a refusal here
 * is `{ ok: false, status: 0, reason }`), then POSTs with a bounded timeout.
 */
export async function publishToChannel(
  input: RealtimePublishInput,
  opts: { event?: H3Event; fetch?: typeof fetch; settings?: { url: string; key: string } } = {}
): Promise<RealtimePublishResult> {
  if (typeof input.event !== 'string' || !input.event || input.event.length > REALTIME_MAX_EVENT_CHARS) {
    return { ok: false, status: 0, reason: `event name must be 1–${REALTIME_MAX_EVENT_CHARS} characters` }
  }
  if (typeof input.topic !== 'string' || !input.topic) return { ok: false, status: 0, reason: 'topic is required' }
  let encoded: string
  try {
    encoded = JSON.stringify(input.payload ?? null)
  } catch {
    return { ok: false, status: 0, reason: 'payload is not JSON-serialisable' }
  }
  if (encoded.length > REALTIME_MAX_PAYLOAD_BYTES) {
    return { ok: false, status: 0, reason: `payload exceeds ${REALTIME_MAX_PAYLOAD_BYTES} bytes` }
  }

  const settings = opts.settings ?? realtimeRestSettings(opts.event)
  if (!settings) return { ok: false, status: 0, reason: 'realtime is not configured on this server' }

  const doFetch = opts.fetch ?? fetch
  try {
    const res = await doFetch(`${settings.url}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        apikey: settings.key,
        authorization: `Bearer ${settings.key}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        messages: [{ topic: input.topic, event: input.event, payload: JSON.parse(encoded), private: true }]
      }),
      signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS)
    })
    return { ok: res.status >= 200 && res.status < 300, status: res.status }
  } catch (err) {
    console.warn('[widget-apps] realtime publish failed', input.topic, err instanceof Error ? err.message : String(err))
    return { ok: false, status: 0, reason: 'realtime unreachable' }
  }
}
