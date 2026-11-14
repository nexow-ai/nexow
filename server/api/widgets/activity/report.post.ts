// POST /api/widgets/activity/report { events: NetworkActivityEvent[] }
//
// The browser's half of a widget's activity (migration 0206, category 'network'): the data
// calls a widget makes through the host — ctx.data through a connection, ctx.http through the
// proxy, live stream ticks — are seen only by the host bridge that ran them
// (useWidgetBridge's post() choke point). It batches them and reports them here every ~15 s.
//
// Trust: a person reports their OWN widgets' traffic, filed under their own user id and the
// widget id they name, never credits. Lying here can only distort that person's own Stats tab.
// Everything is validated and clipped; at most 200 events per call; the guard scope
// 'widgetActivity' bounds the rate. Privacy mode never reports (the client checks).

import { requestUserId } from '../../../utils/requestUser'
import { activityWidgetIdOf, logWidgetActivity, type WidgetActivityInput } from '../../../utils/widgetActivity'

const MAX_EVENTS = 200
const KINDS = new Set(['data', 'http', 'stream'])

interface ReportedEvent {
  widgetId?: unknown
  kind?: unknown
  venue?: unknown
  method?: unknown
  ok?: unknown
  latMs?: unknown
  inBytes?: unknown
  outBytes?: unknown
  error?: unknown
  at?: unknown
  count?: unknown
  failed?: unknown
}

const num = (v: unknown, max: number): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : undefined
const text = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined

/** One reported event as an activity row, or null when it cannot be filed. Exported for tests. */
export function networkActivityFor(userId: string, e: ReportedEvent, now = Date.now()): WidgetActivityInput | null {
  const widgetId = activityWidgetIdOf(e?.widgetId)
  const kind = typeof e?.kind === 'string' && KINDS.has(e.kind) ? e.kind : null
  if (!widgetId || !kind) return null
  const ok = e.ok !== false
  const at = num(e.at, now) ?? now
  const count = kind === 'stream' ? num(e.count, 100_000) ?? 1 : 1
  const failed = kind === 'stream' ? num(e.failed, count) ?? (ok ? 0 : count) : undefined
  const venue = text(e.venue, 80) ?? 'unknown'
  const method = text(e.method, 40)
  const error = text(e.error, 200)
  const inBytes = num(e.inBytes, 1e12)
  const outBytes = num(e.outBytes, 1e12)
  return {
    userId,
    widgetId,
    category: 'network',
    kind,
    name: venue,
    status: kind === 'stream' ? (failed && failed >= count ? 'error' : 'ok') : ok ? 'ok' : 'error',
    durationMs: num(e.latMs, 600_000) ?? null,
    count,
    ...(failed !== undefined ? { errorCount: failed } : {}),
    summary: error ?? null,
    // The client's clock, kept within the last day by the SQL as well.
    at: Math.max(now - 86_400_000, Math.min(now, at)),
    details: {
      ...(method ? { method } : {}),
      ...(inBytes !== undefined ? { inBytes } : {}),
      ...(outBytes !== undefined ? { outBytes } : {}),
      ...(kind === 'stream' ? { ticks: count, failed: failed ?? 0 } : {}),
      ...(error ? { error } : {})
    }
  }
}

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to report widget activity' })
  const body = await readBody<{ events?: unknown }>(event).catch(() => null)
  const events = Array.isArray(body?.events) ? (body!.events as ReportedEvent[]).slice(0, MAX_EVENTS) : []
  const now = Date.now()
  const rows = events.map((e) => networkActivityFor(userId, e, now)).filter((r): r is WidgetActivityInput => r !== null)
  if (rows.length) logWidgetActivity(rows, { event })
  return { ok: true, accepted: rows.length }
})
