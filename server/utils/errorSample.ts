// The anonymous error report (POST /api/errors), and the server's own unexpected 5xx errors.
//
// WHAT IT IS. One line per fault: what kind of error (a Vue component, a window error, an unhandled
// promise rejection, or a server 5xx), its message after scrubbing, the app's own stack frames as
// `file:line:col`, how many times it happened before the report left, the build and a device class.
// Enough to see that a release broke something, and where, before anyone writes in.
//
// WHAT IT IS NOT. No account id, email, IP (the route never reads one), URL or path, query string,
// user-agent string, widget or workspace content, or frame from outside the app (a widget's
// sandbox, an extension). The message is scrubbed TWICE: in the browser, and again here with the
// same functions (app/perf/errorScrub.ts), so a client that skipped the first pass changes nothing.
// docs/performance-telemetry.md ("Error reports") lists every field.
//
// This module is the allow-list. The route and the Nitro error hook build their insert from its
// output only: unknown keys are dropped, every string is re-scrubbed and capped, counts are clamped,
// and the fingerprint is recomputed here rather than taken from the client.

import { cleanFrames, errorFingerprint, scrubMessage, stackFrames } from '../../app/perf/errorScrub'

export const ERROR_REPORT_VERSION = 1

const CLIENT_KINDS = ['vue', 'window', 'rejection'] as const
const DEVICES = ['phone', 'tablet', 'desktop'] as const
/** Reports per request; the client sends at most five per beacon. */
export const MAX_EVENTS_PER_REPORT = 5
/** Occurrences one report may claim. */
export const MAX_ERROR_COUNT = 100

export type ErrorKind = (typeof CLIENT_KINDS)[number] | 'server'

export interface ErrorEventSample {
  kind: ErrorKind
  message: string
  frames: string
  fingerprint: string
  count: number
}

export interface ErrorReport {
  build: string
  device: (typeof DEVICES)[number]
  events: ErrorEventSample[]
}

export type ErrorParse = { ok: true; value: ErrorReport } | { ok: false; reason: string }

const BUILD = /^[0-9A-Za-z.+_-]{1,40}$/

function oneOf<T extends readonly string[]>(list: T, value: unknown): T[number] | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T[number]) : null
}

/** A count clamped into 1..MAX_ERROR_COUNT; anything that is not a finite number counts once. */
function clampCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1
  return Math.min(MAX_ERROR_COUNT, Math.max(1, Math.round(value)))
}

/** One report, or null when it has nothing storable (an unknown kind, no message left after scrubbing). */
function parseEvent(raw: unknown): ErrorEventSample | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const e = raw as Record<string, unknown>
  // `server` is not a kind a browser may claim: those rows come from the Nitro error hook only.
  const kind = oneOf(CLIENT_KINDS, e.kind)
  if (!kind) return null
  const message = scrubMessage(e.message)
  if (!message) return null
  const frames = cleanFrames(e.frames)
  return { kind, message, frames, fingerprint: errorFingerprint(kind, message, frames), count: clampCount(e.count) }
}

export function parseErrorReport(raw: unknown): ErrorParse {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not an object' }
  const b = raw as Record<string, unknown>
  if (b.v !== ERROR_REPORT_VERSION) return { ok: false, reason: 'unsupported version' }
  if (typeof b.build !== 'string' || !BUILD.test(b.build)) return { ok: false, reason: 'build' }
  const device = oneOf(DEVICES, b.device)
  if (!device) return { ok: false, reason: 'device' }
  if (!Array.isArray(b.events)) return { ok: false, reason: 'events' }

  const events: ErrorEventSample[] = []
  for (const e of b.events.slice(0, MAX_EVENTS_PER_REPORT)) {
    const parsed = parseEvent(e)
    if (parsed) events.push(parsed)
  }
  if (!events.length) return { ok: false, reason: 'empty' }
  return { ok: true, value: { build: b.build, device, events } }
}

export interface ErrorEventRow {
  build: string
  device: string | null
  kind: ErrorKind
  message: string
  fingerprint: string
  frames: string
  count: number
}

/** The `error_events` inserts for a parsed report (column names per migration 0200). */
export function errorRows(r: ErrorReport): ErrorEventRow[] {
  return r.events.map((e) => ({
    build: r.build,
    device: r.device,
    kind: e.kind,
    message: e.message,
    fingerprint: e.fingerprint,
    frames: e.frames,
    count: e.count
  }))
}

// ---- the server's own errors -------------------------------------------------------------

/** The status an error answers with: h3 gives every thrown value one (a raw exception is 500). */
function statusOf(error: unknown): number {
  const e = error as { statusCode?: unknown; status?: unknown } | null
  const s = typeof e?.statusCode === 'number' ? e.statusCode : typeof e?.status === 'number' ? e.status : 500
  return Number.isFinite(s) ? s : 500
}

/** Only faults: a 4xx (validation, auth, not found, rate limit) is the server doing its job. */
export function isServerFault(error: unknown): boolean {
  return statusOf(error) >= 500
}

/** A request path as a route shape: no query string, and any segment that could be an id
 *  (digits in it, or long) replaced by `:id`. `/api/widgets/apps/3f2a…/call` → `/api/widgets/apps/:id/call`. */
export function routeShape(path: unknown): string {
  if (typeof path !== 'string' || !path.startsWith('/')) return ''
  const bare = path.split(/[?#]/)[0] ?? ''
  return bare
    .split('/')
    .slice(0, 8)
    .map((seg) => (!seg ? seg : /\d/.test(seg) || seg.length > 24 || !/^[\w.-]+$/.test(seg) ? ':id' : seg))
    .join('/')
}

/** The row for an unexpected server error, or null when it is not one (a 4xx, nothing to say). The
 *  message leads with the status and the route shape, then the scrubbed error message. */
export function serverErrorRow(error: unknown, ctx: { method?: string; path?: string; build: string }): ErrorEventRow | null {
  if (!error || !isServerFault(error)) return null
  const status = statusOf(error)
  const e = error as { message?: unknown; stack?: unknown; cause?: unknown }
  const cause = e.cause as { message?: unknown; stack?: unknown } | undefined
  const rawMessage = typeof e.message === 'string' && e.message ? e.message : typeof cause?.message === 'string' ? cause.message : ''
  const method = typeof ctx.method === 'string' && /^[A-Z]{3,7}$/.test(ctx.method) ? ctx.method : ''
  const route = routeShape(ctx.path)
  const head = [String(status), method, route].filter(Boolean).join(' ')
  const message = scrubMessage(`${head}: ${rawMessage || 'error'}`)
  const stack = typeof e.stack === 'string' && e.stack ? e.stack : typeof cause?.stack === 'string' ? cause.stack : ''
  const frames = cleanFrames(stackFrames(stack, null).join('\n'))
  const build = BUILD.test(ctx.build) ? ctx.build : 'unknown'
  return {
    build,
    device: null,
    kind: 'server',
    message,
    fingerprint: errorFingerprint('server', message, frames),
    frames,
    count: 1
  }
}

/** PostgREST's "no such table" (PGRST205) — deploys ship before migrations, so until 0200 is
 *  applied every insert answers this, and it is not worth a log line per error. */
export function errorTableMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  return error.code === 'PGRST205' || error.code === '42P01' || (/error_events/.test(error.message ?? '') && /does not exist|schema cache/i.test(error.message ?? ''))
}

/**
 * A per-isolate brake for the server hook: one row per fingerprint per window, and at most
 * `perWindow` rows per window in all. Without it a database outage — where EVERY request 5xxs —
 * would answer each failure with another write to the database that is failing.
 */
export function createServerErrorThrottle(opts: { windowMs?: number; perWindow?: number } = {}) {
  const windowMs = opts.windowMs ?? 60_000
  const perWindow = opts.perWindow ?? 30
  const last = new Map<string, number>()
  let windowStart = 0
  let inWindow = 0
  return {
    admit(fingerprint: string, now: number): boolean {
      if (now - windowStart >= windowMs) { windowStart = now; inWindow = 0 }
      const prev = last.get(fingerprint)
      if (prev !== undefined && now - prev < windowMs) return false
      if (inWindow >= perWindow) return false
      if (last.size > 500) last.clear()
      last.set(fingerprint, now)
      inWindow += 1
      return true
    }
  }
}
