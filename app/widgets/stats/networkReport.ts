// The browser's half of a widget's activity (migration 0206, category 'network').
//
// A widget's data calls — ctx.data through a connection, ctx.http through the proxy, live stream
// ticks — run in the HOST bridge, which is the only place that knows which widget made them.
// useWidgetBridge's post() choke point hands each settled call here; this module batches them
// and posts them to /api/widgets/activity/report every ~15 s, where they are filed under the
// widget for its Stats tab.
//
// Streams are folded: one row per (widget, venue) per report, carrying how many ticks arrived
// and how many failed, so a 1 Hz feed costs one row per report rather than fifteen.
//
// Only in cloud mode: privacy mode keeps everything on the device, so nothing is reported there.
// Best-effort throughout — a report that fails is dropped, never retried into a pile.

import { isCloudMode } from '~/sync/mode'

export interface NetworkCallReport {
  widgetId: string
  venue: string
  method: string
  ok: boolean
  latMs: number | null
  inBytes: number
  outBytes: number
  error?: string
}

interface QueuedEvent {
  widgetId: string
  kind: 'data' | 'http' | 'stream'
  venue: string
  method?: string
  ok: boolean
  latMs?: number
  inBytes?: number
  outBytes?: number
  error?: string
  at: number
  count?: number
  failed?: number
}

const FLUSH_MS = 15_000
const MAX_QUEUE = 400
const MAX_BATCH = 200
/** After a refusal (signed out, route missing on a stale deploy), stay quiet this long. */
const BACKOFF_MS = 5 * 60_000

let queue: QueuedEvent[] = []
const streams = new Map<string, { widgetId: string; venue: string; ticks: number; failed: number; bytes: number; at: number }>()
let timer: ReturnType<typeof setTimeout> | null = null
let quietUntil = 0
let hooked = false

function enabled(): boolean {
  if (!import.meta.client) return false
  if (Date.now() < quietUntil) return false
  try {
    return isCloudMode()
  } catch {
    return false
  }
}

function schedule(): void {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    void flushNetworkReports()
  }, FLUSH_MS)
  if (!hooked && typeof document !== 'undefined') {
    hooked = true
    // A tab going away still sends what it has (keepalive outlives the page).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flushNetworkReports(true)
    })
  }
}

/** One settled ctx.data / ctx.http call. */
export function reportNetworkCall(call: NetworkCallReport): void {
  if (!enabled() || !call.widgetId) return
  if (queue.length >= MAX_QUEUE) return
  const kind = call.method === 'http' ? 'http' : 'data'
  queue.push({
    widgetId: call.widgetId,
    kind,
    venue: call.venue || 'unknown',
    method: call.method,
    ok: call.ok,
    ...(call.latMs !== null && Number.isFinite(call.latMs) ? { latMs: Math.round(call.latMs) } : {}),
    inBytes: Math.round(call.inBytes),
    outBytes: Math.round(call.outBytes),
    ...(call.error ? { error: call.error.slice(0, 200) } : {}),
    at: Date.now()
  })
  schedule()
}

/** One live-stream tick; folded per (widget, venue) until the next report. */
export function reportStreamTick(widgetId: string, venue: string, ok: boolean, bytes: number): void {
  if (!enabled() || !widgetId) return
  const key = `${widgetId}\u0000${venue}`
  let acc = streams.get(key)
  if (!acc) {
    if (streams.size >= 200) return
    acc = { widgetId, venue: venue || 'unknown', ticks: 0, failed: 0, bytes: 0, at: Date.now() }
    streams.set(key, acc)
  }
  acc.ticks++
  if (ok) acc.bytes += Math.max(0, bytes)
  else acc.failed++
  schedule()
}

/** Send everything gathered so far. `keepalive` for a page going away. Never throws. */
export async function flushNetworkReports(keepalive = false): Promise<void> {
  for (const s of streams.values()) {
    if (queue.length >= MAX_QUEUE) break
    queue.push({ widgetId: s.widgetId, kind: 'stream', venue: s.venue, ok: s.failed < s.ticks, inBytes: s.bytes, at: s.at, count: s.ticks, failed: s.failed })
  }
  streams.clear()
  if (!queue.length || !enabled()) {
    queue = []
    return
  }
  while (queue.length) {
    const events = queue.splice(0, MAX_BATCH)
    try {
      const res = await fetch('/api/widgets/activity/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ events }),
        keepalive
      })
      if (!res.ok) {
        // 401 (signed out), 404 (a deploy without the route), 429: back off, drop the rest.
        quietUntil = Date.now() + BACKOFF_MS
        queue = []
        return
      }
    } catch {
      queue = []
      return
    }
  }
}

/** Test seam. */
export function __resetNetworkReports(): QueuedEvent[] {
  const out = [...queue]
  queue = []
  streams.clear()
  if (timer) clearTimeout(timer)
  timer = null
  quietUntil = 0
  return out
}

/** Test seam: what would be sent next (streams folded in). */
export function __peekNetworkReports(): QueuedEvent[] {
  return [
    ...queue,
    ...[...streams.values()].map((s) => ({ widgetId: s.widgetId, kind: 'stream' as const, venue: s.venue, ok: s.failed < s.ticks, inBytes: s.bytes, at: s.at, count: s.ticks, failed: s.failed }))
  ]
}
