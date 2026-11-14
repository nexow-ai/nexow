// Widget activity logging (migration 0206): one row per thing a widget costs or does on the
// server, read by the widget's Stats tab.
//
// Callers describe an event with `WidgetActivityInput` and hand it to `logWidgetActivity`. Rows
// are queued per isolate and written in one `log_widget_activity` call about half a second later,
// riding `event.waitUntil` so the response never waits on it. A task without an event (a sweep)
// awaits `flushWidgetActivity()` at the end of its tick instead.
//
// Best effort, always:
//   - never throws, never delays a response;
//   - a missing table or function (PGRST205 / PGRST202 — deploys ship before migrations) turns
//     logging off for a few minutes, silently;
//   - the queue is bounded: past DETAIL_SHED_AT queued rows, new rows are COUNTED but keep no
//     detail (`detail: false`), and past MAX_QUEUE they are dropped. Chart counts stay exact
//     under any burst a single isolate can see; the event list is what gets sampled.
//
// Privacy: no IP address and no response body is ever passed in. Request input goes through
// `trimActivityInput` (secrets redacted by key and by shape, clipped to ~2 KB) before it gets here.

import type { H3Event } from 'h3'
import { serviceRoleClient } from './supabaseService'
import type { Json } from '~/types/database.types'
import type { TokenUsage } from '~/codegen/usage'
import { activityScope, type ActivityCategory, type ActivityStatus } from '~/widgets/stats/activityKinds'

export interface WidgetActivityInput {
  /** The account the event belongs to: payer (AI), deployer (backend), endpoint owner (API). */
  userId: string | null | undefined
  widgetId?: string | null
  lineageId?: string | null
  deploymentId?: string | null
  invocationId?: string | null
  parentInvocationId?: string | null
  category: ActivityCategory
  kind: string
  /** Endpoint / job / route name. */
  name?: string | null
  status: ActivityStatus
  httpStatus?: number | null
  durationMs?: number | null
  waCalls?: number | null
  model?: string | null
  tokens?: TokenUsage | null
  credits?: number | null
  mode?: 'platform' | 'provider' | null
  caller?: { id?: string | null; username?: string | null; role?: string | null } | null
  summary?: string | null
  details?: Record<string, unknown> | null
  /** Epoch ms; defaults to now. */
  at?: number
  /** File under this scope instead of lineage / widget (a PC's `vm:<key>`). */
  scopeKey?: string | null
  /** How many events this row stands for (a stream's ticks). Default 1. */
  count?: number
  /** How many of them failed. Default: all of them when the status is not ok. */
  errorCount?: number
  /** false → counted in the charts, no detail row kept (routine meter ticks). */
  detail?: boolean
}

/** The wire shape `log_widget_activity` reads (snake_case, as 0206 stores it). */
export interface ActivityRowWire {
  user_id: string
  scope: string
  widget_id?: string
  lineage_id?: string
  deployment_id?: string
  invocation_id?: string
  parent_invocation_id?: string
  category: ActivityCategory
  kind: string
  name?: string
  status: ActivityStatus
  http_status?: number
  duration_ms?: number
  wa_calls?: number
  model?: string
  tokens?: TokenUsage
  credits?: number
  mode?: 'platform' | 'provider'
  caller_id?: string
  caller_username?: string
  caller_role?: string
  summary?: string
  details?: Record<string, unknown>
  created_at: string
  /** false → counted in the rollups, no detail row kept. */
  detail?: boolean
  count?: number
  error_count?: number
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KIND_RE = /^[a-z][a-z0-9-]{0,39}$/

const uuidOrUndefined = (v: string | null | undefined): string | undefined =>
  typeof v === 'string' && UUID_RE.test(v) ? v : undefined
const clip = (v: string | null | undefined, max: number): string | undefined =>
  typeof v === 'string' && v.length > 0 ? (v.length > max ? `${v.slice(0, max - 1)}…` : v) : undefined
const intOrUndefined = (v: number | null | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined

/** Build the wire row, or null when it cannot be filed (no owner, no scope, bad kind). Pure. */
export function buildActivityRow(input: WidgetActivityInput): ActivityRowWire | null {
  const userId = uuidOrUndefined(input.userId ?? undefined)
  const scope = input.scopeKey || activityScope(input.lineageId, input.widgetId)
  if (!userId || !scope || !KIND_RE.test(input.kind)) return null
  const row: ActivityRowWire = {
    user_id: userId,
    scope: scope.slice(0, 200),
    category: input.category,
    kind: input.kind,
    status: input.status,
    created_at: new Date(input.at ?? Date.now()).toISOString()
  }
  const widgetId = clip(input.widgetId, 128)
  if (widgetId) row.widget_id = widgetId
  const lineageId = clip(input.lineageId, 128)
  if (lineageId) row.lineage_id = lineageId
  const deploymentId = uuidOrUndefined(input.deploymentId)
  if (deploymentId) row.deployment_id = deploymentId
  const invocationId = uuidOrUndefined(input.invocationId)
  if (invocationId) row.invocation_id = invocationId
  const parentInvocationId = uuidOrUndefined(input.parentInvocationId)
  if (parentInvocationId) row.parent_invocation_id = parentInvocationId
  const name = clip(input.name, 120)
  if (name) row.name = name
  const http = intOrUndefined(input.httpStatus)
  if (http !== undefined && http < 1000) row.http_status = http
  const ms = intOrUndefined(input.durationMs)
  if (ms !== undefined) row.duration_ms = ms
  const wa = intOrUndefined(input.waCalls)
  if (wa !== undefined) row.wa_calls = wa
  const model = clip(input.model, 80)
  if (model) row.model = model
  if (input.tokens) {
    row.tokens = {
      inputTokens: intOrUndefined(input.tokens.inputTokens) ?? 0,
      outputTokens: intOrUndefined(input.tokens.outputTokens) ?? 0,
      cacheReadTokens: intOrUndefined(input.tokens.cacheReadTokens) ?? 0,
      cacheWriteTokens: intOrUndefined(input.tokens.cacheWriteTokens) ?? 0
    }
  }
  const credits = intOrUndefined(input.credits)
  if (credits) row.credits = credits
  if (input.mode) row.mode = input.mode
  const callerId = uuidOrUndefined(input.caller?.id)
  if (callerId) row.caller_id = callerId
  const callerUsername = clip(input.caller?.username, 64)
  if (callerUsername) row.caller_username = callerUsername
  const callerRole = clip(input.caller?.role, 32)
  if (callerRole) row.caller_role = callerRole
  const summary = clip(input.summary, 300)
  if (summary) row.summary = summary
  if (input.details && Object.keys(input.details).length > 0) row.details = input.details
  const count = intOrUndefined(input.count)
  if (count !== undefined && count > 1) row.count = Math.min(count, 100_000)
  const errorCount = intOrUndefined(input.errorCount)
  if (errorCount !== undefined) row.error_count = Math.min(errorCount, row.count ?? 1)
  if (input.detail === false) row.detail = false
  return row
}

/** A widget id from a request body, or null: a non-empty string of at most 128 chars. */
export function activityWidgetIdOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null
}

/** Spread into CreditGateOptions: files the gate's spend under `widgetId` when there is one. */
export function gateActivityFor(
  widgetId: unknown,
  kind: string,
  event?: H3Event | null
): { activity?: { widgetId: string; kind: string; event?: H3Event | null } } {
  const id = activityWidgetIdOf(widgetId)
  return id ? { activity: { widgetId: id, kind, event } } : {}
}

/** The deployment fields a lifecycle row needs (structural, so this file imports no app code). */
export interface ActivityDeploymentRef {
  id: string
  deployer_id: string
  widget_id: string | null
  lineage_id: string
  slug: string
  version_id: string | null
}

/** A lifecycle row (deploy / undeploy / pause / resume) in the widget's Stats tab. */
export function logDeploymentLifecycle(
  deployment: ActivityDeploymentRef,
  kind: 'deploy' | 'undeploy' | 'pause' | 'resume',
  status: 'ok' | 'error',
  summary: string | null,
  event?: H3Event | null,
  details?: Record<string, unknown>
): void {
  logWidgetActivity({
    userId: deployment.deployer_id,
    widgetId: deployment.widget_id,
    lineageId: deployment.lineage_id,
    deploymentId: deployment.id,
    category: 'lifecycle',
    kind,
    name: deployment.slug,
    status,
    summary,
    details: { versionId: deployment.version_id ?? null, ...(details ?? {}) }
  }, { event })
}

// ---- input redaction ------------------------------------------------------------------

/** Key tokens that mark a secret. Matched per camelCase / snake_case token, so `apiKey`,
 *  `api_key` and `x-auth-token` are redacted while `keyword` or `monkey` are not. */
const SECRET_KEY_TOKENS = new Set([
  'pass', 'passwd', 'password', 'passphrase', 'secret', 'secrets', 'token', 'tokens', 'apikey', 'key', 'keys',
  'auth', 'authorization', 'cookie', 'cookies', 'signature', 'sig', 'private', 'privatekey', 'seed', 'mnemonic',
  'otp', 'pin', 'credential', 'credentials', 'session', 'jwt', 'bearer', 'cvv', 'cvc', 'ssn', 'iban'
])

function isSecretKey(key: string): boolean {
  const lowered = key.toLowerCase()
  if (SECRET_KEY_TOKENS.has(lowered.replace(/[^a-z0-9]/g, ''))) return true
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((t) => SECRET_KEY_TOKENS.has(t))
}

/** Values that look like credentials whatever key they sit under. */
const SECRET_VALUE_RES = [
  /^bearer\s+\S+/i,
  /^eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]*$/, // JWT
  /^(?:sk|rk|pk)[-_](?:live|test)?[-_]?[A-Za-z0-9]{16,}/, // provider keys
  /^nxw_[A-Za-z0-9_-]{8,}/, // Nexow widget API tokens
  /^[0-9a-f]{40,}$/i, // long hex (keys, hashes)
  /^[A-Za-z0-9+/_=-]{64,}$/ // long opaque blobs
]

const MAX_STRING = 300
const MAX_DEPTH = 6
const MAX_ITEMS = 50

function redact(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value ?? null
  if (typeof value === 'string') {
    if (SECRET_VALUE_RES.some((re) => re.test(value.trim()))) return '[redacted]'
    return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (depth >= MAX_DEPTH) return '[…]'
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ITEMS).map((v) => redact(v, depth + 1))
    if (value.length > MAX_ITEMS) out.push(`[+${value.length - MAX_ITEMS} more]`)
    return out
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    const keys = Object.keys(value as Record<string, unknown>).sort()
    for (const key of keys.slice(0, MAX_ITEMS)) {
      out[key] = isSecretKey(key) ? '[redacted]' : redact((value as Record<string, unknown>)[key], depth + 1)
    }
    if (keys.length > MAX_ITEMS) out['…'] = `+${keys.length - MAX_ITEMS} more keys`
    return out
  }
  return String(value)
}

/**
 * The request input as the Stats tab may show it: secrets redacted (by key and by value
 * shape), strings clipped, keys sorted (deterministic), at most `max` bytes of JSON. Over the
 * cap it becomes `{ truncated: true, preview }` so the detail view still says what was sent.
 * Returns undefined for an empty input.
 */
export function trimActivityInput(value: unknown, max = 2048): unknown {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0) return undefined
  let clean: unknown
  try {
    clean = redact(value, 0)
  } catch {
    return undefined
  }
  let json: string
  try {
    json = JSON.stringify(clean) ?? ''
  } catch {
    return undefined
  }
  if (json.length <= max) return clean
  return { truncated: true, bytes: json.length, preview: `${json.slice(0, max)}…` }
}

/** The slice of a backend invocation's envelope an activity row describes. */
export interface ActivityEnvelope {
  ok: boolean
  status?: number
  error?: { message: string; code?: string }
  logs?: Array<{ level: string; message: string; time: number }>
  usage?: { waCalls?: number; httpCalls?: number; wallMs?: number }
}

const LOG_TAIL_LINES = 20
const LOG_LINE_CHARS = 200

/**
 * The `details` of a backend invocation row: what was asked (trimmed + redacted), the handler's
 * error code, and the tail of its console output. The full log stays on the run row when there
 * is one (widget_app_runs.id = the invocation id).
 */
export function activityInvocationDetails(
  request: { input?: unknown; query?: unknown; body?: unknown; method?: string; route?: string } | null,
  envelope?: ActivityEnvelope | null,
  extra?: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (request?.method) out.method = request.method
  if (request?.route) out.route = request.route
  const input = trimActivityInput(request?.input)
  if (input !== undefined) out.input = input
  const query = trimActivityInput(request?.query, 1024)
  if (query !== undefined) out.query = query
  const body = trimActivityInput(request?.body)
  if (body !== undefined) out.body = body
  if (envelope) {
    if (typeof envelope.status === 'number') out.handlerStatus = envelope.status
    if (envelope.error?.code) out.errorCode = envelope.error.code
    if (envelope.error?.message) out.error = envelope.error.message.slice(0, 300)
    if (typeof envelope.usage?.httpCalls === 'number') out.httpCalls = envelope.usage.httpCalls
    if (typeof envelope.usage?.wallMs === 'number') out.wallMs = envelope.usage.wallMs
    const logs = envelope.logs ?? []
    if (logs.length > 0) {
      out.logCount = logs.length
      out.logTail = logs.slice(-LOG_TAIL_LINES).map((l) => ({
        level: l.level,
        time: l.time,
        message: typeof l.message === 'string' && l.message.length > LOG_LINE_CHARS ? `${l.message.slice(0, LOG_LINE_CHARS)}…` : l.message
      }))
    }
  }
  return extra ? { ...out, ...extra } : out
}

// ---- the queue ------------------------------------------------------------------------

const FLUSH_DELAY_MS = 500
const MAX_BATCH = 500
const DETAIL_SHED_AT = 250
const MAX_QUEUE = 1000
/** After a missing table/function, stay quiet this long before trying again. */
const MISSING_BACKOFF_MS = 5 * 60_000
const WARN_EVERY_MS = 60_000

let queue: ActivityRowWire[] = []
let flight: Promise<void> | null = null
let disabledUntil = 0
let lastWarnAt = 0

/** True for the errors a not-yet-migrated database answers with. */
export function activityStoreMissing(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false
  const code = error.code ?? ''
  if (code === 'PGRST202' || code === 'PGRST205' || code === '42P01' || code === '42883') return true
  const message = error.message ?? ''
  return /log_widget_activity|widget_activity/.test(message) && /does not exist|schema cache|could not find/i.test(message)
}

function enqueue(row: ActivityRowWire): void {
  if (queue.length >= MAX_QUEUE) return
  if (queue.length >= DETAIL_SHED_AT) {
    // Keep the count, shed the detail (and its bytes).
    const { details: _details, summary: _summary, ...rest } = row
    queue.push({ ...rest, detail: false })
    return
  }
  queue.push(row)
}

async function writeBatch(rows: ActivityRowWire[]): Promise<void> {
  const { error } = await serviceRoleClient().rpc('log_widget_activity', { p_rows: rows as unknown as Json })
  if (!error) return
  if (activityStoreMissing(error)) {
    disabledUntil = Date.now() + MISSING_BACKOFF_MS
    return
  }
  const now = Date.now()
  if (now - lastWarnAt > WARN_EVERY_MS) {
    lastWarnAt = now
    console.warn('[widget-activity] write failed', { code: error.code, rows: rows.length })
  }
}

/** Write everything queued now. Never throws. Tasks await this at the end of a tick. */
export async function flushWidgetActivity(): Promise<void> {
  while (queue.length > 0) {
    const batch = queue.splice(0, MAX_BATCH)
    if (Date.now() < disabledUntil) continue
    try {
      await writeBatch(batch)
    } catch (err) {
      const now = Date.now()
      if (now - lastWarnAt > WARN_EVERY_MS) {
        lastWarnAt = now
        console.warn('[widget-activity] write failed', { error: (err as Error)?.name ?? 'error' })
      }
    }
  }
}

function scheduleFlush(): Promise<void> {
  if (!flight) {
    flight = new Promise<void>((resolve) => setTimeout(resolve, FLUSH_DELAY_MS))
      .then(() => {
        flight = null
        return flushWidgetActivity()
      })
      .catch(() => {
        flight = null
      })
  }
  return flight
}

/**
 * Queue one or more activity events. Fire-and-forget: returns at once, never throws.
 * With an `event`, the flush rides its waitUntil so a Worker keeps the isolate alive for it.
 */
export function logWidgetActivity(
  input: WidgetActivityInput | WidgetActivityInput[],
  opts: { event?: H3Event | null } = {}
): void {
  try {
    if (Date.now() < disabledUntil) return
    const inputs = Array.isArray(input) ? input : [input]
    let added = false
    for (const one of inputs) {
      const row = buildActivityRow(one)
      if (!row) continue
      enqueue(row)
      added = true
    }
    if (!added) return
    const pending = scheduleFlush()
    const event = opts.event
    if (event && typeof event.waitUntil === 'function') event.waitUntil(pending)
  } catch {
    // Logging must never cost the caller anything.
  }
}

/** Test seam: drop queued rows and the backoff. */
export function __resetWidgetActivity(): ActivityRowWire[] {
  const rows = queue
  queue = []
  flight = null
  disabledUntil = 0
  lastWarnAt = 0
  return rows
}

/** Test seam: what is queued right now. */
export function __peekWidgetActivity(): ActivityRowWire[] {
  return [...queue]
}
