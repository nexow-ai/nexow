// Anonymous error reports: what the app does with an uncaught error, and when a report may leave.
//
// The same contract as the performance sample (app/perf/rum.ts), applied to faults: a scrubbed
// one-line message, the app's own stack frames reduced to `file:line:col`, a device class and the
// build — no account, no URL, no user agent, no content. app/perf/errorScrub.ts does the scrubbing
// (and the server runs it again), server/utils/errorSample.ts is the allow-list on the other side,
// and docs/performance-telemetry.md ("Error reports") describes it for users.
//
// This file is the browser half: turning whatever was thrown into a report (or deciding it is
// noise), deduplicating within the session, capping how much one session can send, and the gate.

import { mayCollect, type RumGate, type deviceClass } from '~/perf/rum'
import { MAX_FRAMES_CHARS, errorFingerprint, scrubMessage, stackFrames } from '~/perf/errorScrub'

export const ERRORS_ENDPOINT = '/api/errors'
export const ERRORS_VERSION = 1

/** Distinct reports one session may send. After that the session is clearly broken in a way the
 *  first ten already describe, and a loop must not turn into a flood. */
export const MAX_REPORTS_PER_SESSION = 10
/** Reports per beacon. */
export const MAX_EVENTS_PER_BEACON = 5
/** A beacon stays under this (the server's body cap for /api/errors is 8 KB). */
export const MAX_BEACON_BYTES = 7 * 1024
/** Occurrences counted per report before it leaves. */
export const MAX_COUNT = 100
/** Reports wait this long after the first one is queued, so a burst leaves as one beacon. */
export const FLUSH_AFTER_MS = 5_000

export type ClientErrorKind = 'vue' | 'window' | 'rejection'

// ---- the gate -----------------------------------------------------------------------

export interface ErrorGate extends RumGate {
  /** AI mode is private (bring-your-own-key): the account chose to keep its AI traffic off Nexow's
   *  servers, and an error report would be traffic about that session. */
  aiPrivate: boolean
}

/** Everything the performance sample requires, and the AI mode is not private. */
export function mayReportErrors(g: ErrorGate): boolean {
  return mayCollect(g) && !g.aiPrivate
}

// ---- what counts ---------------------------------------------------------------------

/** Faults that are handled elsewhere or are not faults at all. */
const IGNORED_MESSAGES: readonly RegExp[] = [
  // A deploy replaced the chunk this tab wanted: app/components/ui/PanelStack.vue and
  // app/plugins/stale-build-reload.client.ts already recover by reloading.
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Loading (?:CSS )?chunk [\w-]+ failed|Unable to preload CSS/i,
  // Browser noise that is not a bug.
  /ResizeObserver loop (?:limit exceeded|completed with undelivered notifications)/i,
  // A cross-origin script's error, which the browser hides: there is nothing in it to act on.
  /^(?:Uncaught )?Script error\.?$/i
]

/** A request or operation the app cancelled on purpose. */
const IGNORED_NAMES = new Set(['AbortError'])

export interface CapturedError {
  kind: ClientErrorKind
  message: string
  frames: string
  fingerprint: string
}

interface Described {
  name: string
  message: string
  stack: string
  statusCode: number | undefined
}

/** Name, message and stack of whatever was thrown — never a serialisation of it: an object
 *  rejected as a reason can hold anything, so only its `message` string is read. */
function describeThrown(raw: unknown): Described | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'string') return { name: '', message: raw, stack: '', statusCode: undefined }
  if (typeof raw !== 'object') return { name: '', message: `Non-Error ${typeof raw} thrown`, stack: '', statusCode: undefined }
  const o = raw as { name?: unknown; message?: unknown; stack?: unknown; statusCode?: unknown; status?: unknown }
  const status = typeof o.statusCode === 'number' ? o.statusCode : typeof o.status === 'number' ? o.status : undefined
  return {
    name: typeof o.name === 'string' ? o.name : '',
    message: typeof o.message === 'string' ? o.message : 'Non-Error object thrown',
    stack: typeof o.stack === 'string' ? o.stack : '',
    statusCode: status
  }
}

/**
 * The report for something that was thrown, or null when it is not ours to report:
 * chunk-load failures, ResizeObserver noise, cross-origin "Script error.", aborts, an HTTP-shaped
 * error under 500 (a 404 page is not a fault), and anything whose stack has frames but none of
 * them from the app's own origin (a widget's sandbox, an extension, a third-party script).
 */
export function captureFrom(kind: ClientErrorKind, raw: unknown, origin: string): CapturedError | null {
  const d = describeThrown(raw)
  if (!d) return null
  if (IGNORED_NAMES.has(d.name)) return null
  if (d.statusCode !== undefined && d.statusCode < 500) return null
  const text = d.message.replace(/^Uncaught\s+/, '')
  if (IGNORED_MESSAGES.some((re) => re.test(text) || re.test(d.stack.split('\n')[0] ?? ''))) return null

  // A stack line is `at …` (V8) or `fn@…` (SpiderMonkey, JavaScriptCore) ending in a location; the
  // message line V8 puts first is neither, whatever it ends with.
  const hasFrames = d.stack.split('\n').some((l) => /^\s*at\s|@/.test(l) && /:\d+:\d+\)?\s*$/.test(l))
  const frames = stackFrames(d.stack, origin)
  if (hasFrames && !frames.length) return null

  const prefix = d.name && d.name !== 'Error' && !text.startsWith(`${d.name}:`) ? `${d.name}: ` : ''
  const message = scrubMessage(prefix + text)
  if (!message) return null
  let joined = frames.join('\n')
  if (joined.length > MAX_FRAMES_CHARS) joined = joined.slice(0, MAX_FRAMES_CHARS).replace(/\n[^\n]*$/, '')
  return { kind, message, frames: joined, fingerprint: errorFingerprint(kind, message, joined) }
}

/** The fields of a window `error` event this reads. */
export interface WindowErrorLike {
  message?: string
  filename?: string
  lineno?: number
  colno?: number
  error?: unknown
}

/** A window `error` event: ignored outright when the browser names a script that is not the app's;
 *  otherwise the thrown value, or — when the event carries none — its message and location. */
export function captureWindowError(ev: WindowErrorLike, origin: string): CapturedError | null {
  if (ev.filename && !ev.filename.startsWith(`${origin}/`)) return null
  const where = ev.filename && ev.lineno ? `\n    at ${ev.filename}:${ev.lineno}:${ev.colno ?? 0}` : ''
  if (ev.error && typeof ev.error === 'object') {
    const e = ev.error as { stack?: unknown }
    // Some browsers throw values with no stack (a DOMException, a frozen object): use the event's location.
    if (typeof e.stack === 'string' && e.stack) return captureFrom('window', ev.error, origin)
    const d = describeThrown(ev.error)
    return captureFrom('window', { name: d?.name, message: d?.message, stack: `${d?.name || 'Error'}${where}` }, origin)
  }
  if (typeof ev.message !== 'string' || !ev.message) return null
  return captureFrom('window', { message: ev.message, stack: `Error${where}` }, origin)
}

// ---- the payload ----------------------------------------------------------------------

export interface ErrorEventPayload {
  kind: ClientErrorKind
  message: string
  frames: string
  count: number
}

export interface ErrorPayload {
  v: typeof ERRORS_VERSION
  build: string
  device: ReturnType<typeof deviceClass>
  events: ErrorEventPayload[]
}

const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null
const byteLength = (s: string) => (encoder ? encoder.encode(s).length : s.length * 3)

/** As many of `events` (in order, at most MAX_EVENTS_PER_BEACON) as fit one beacon. Always at
 *  least one: a single report is ≤ 300 chars of message and 2 KB of ASCII frames. */
export function buildPayload(build: string, device: ErrorPayload['device'], events: readonly ErrorEventPayload[]): ErrorPayload {
  const payload: ErrorPayload = { v: ERRORS_VERSION, build, device, events: [] }
  for (const e of events.slice(0, MAX_EVENTS_PER_BEACON)) {
    payload.events.push({ kind: e.kind, message: e.message, frames: e.frames, count: e.count })
    if (payload.events.length > 1 && byteLength(JSON.stringify(payload)) > MAX_BEACON_BYTES) {
      payload.events.pop()
      break
    }
  }
  return payload
}

// ---- the session ------------------------------------------------------------------------

export interface ErrorReporterDeps {
  /** `mayReportErrors` over the live state, asked on every send. */
  allowed: () => boolean
  /** The app's origin (`location.origin`): the only frames kept are this origin's. */
  origin: string
  build: string
  device: () => ErrorPayload['device']
  post: (payload: ErrorPayload) => void
}

export interface ErrorReporter {
  /** Something was thrown. Queues a report (or counts a repeat); never throws. */
  capture: (kind: ClientErrorKind, raw: unknown) => void
  /** A window `error` event. */
  captureEvent: (ev: WindowErrorLike) => void
  /** Send what is queued, if the gate allows it now. Called on hide / pagehide and by the timer. */
  flush: () => void
}

interface Pending extends CapturedError { count: number }

export function createErrorReporter(deps: ErrorReporterDeps): ErrorReporter {
  /** The same error object can arrive twice (a Vue error reaches `vue:error`, then the app's
   *  errorHandler; a dev rethrow then reaches window `error`). Counted once. */
  const seenObjects = new WeakSet<object>()
  const pending = new Map<string, Pending>()
  const sent = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = () => {
    if (timer || !pending.size) return
    timer = setTimeout(() => { timer = null; flush() }, FLUSH_AFTER_MS)
  }

  const queue = (c: CapturedError | null) => {
    if (!c || sent.has(c.fingerprint)) return
    const prev = pending.get(c.fingerprint)
    if (prev) {
      prev.count = Math.min(MAX_COUNT, prev.count + 1)
      return
    }
    if (pending.size + sent.size >= MAX_REPORTS_PER_SESSION) return
    pending.set(c.fingerprint, { ...c, count: 1 })
    schedule()
  }

  const firstSighting = (raw: unknown): boolean => {
    if (!raw || typeof raw !== 'object') return true
    if (seenObjects.has(raw)) return false
    seenObjects.add(raw)
    return true
  }

  const flush = () => {
    try {
      if (!pending.size) return
      // Asked every time, like the performance sample: consent, privacy mode, the setting and the
      // AI mode can all change mid-session. A refusal keeps the queue; a later yes sends it.
      if (!deps.allowed()) return
      if (timer) { clearTimeout(timer); timer = null }
      while (pending.size) {
        const payload = buildPayload(deps.build, deps.device(), [...pending.values()])
        const keys = [...pending.keys()].slice(0, payload.events.length)
        for (const k of keys) { pending.delete(k); sent.add(k) }
        deps.post(payload)
      }
    } catch { /* telemetry never throws into the app */ }
  }

  return {
    capture(kind, raw) {
      try {
        if (!firstSighting(raw)) return
        queue(captureFrom(kind, raw, deps.origin))
      } catch { /* a report about an error must not become one */ }
    },
    captureEvent(ev) {
      try {
        if (ev.error !== undefined && !firstSighting(ev.error)) return
        queue(captureWindowError(ev, deps.origin))
      } catch { /* ditto */ }
    },
    flush
  }
}
