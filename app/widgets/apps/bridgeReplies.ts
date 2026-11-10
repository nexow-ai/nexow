// The PURE half of the app-side bridge handlers (ctx.backend / ctx.app / ctx.db /
// ctx.realtime in useWidgetBridge): target resolution, the reply mapping and the
// client-side query planner. No fetch, no Supabase, no Vue — so each decision the
// bridge makes about an untrusted widget's request is testable without the
// postMessage harness.
//
// Failure semantics (plan C3): an ENVIRONMENTAL state — no live deployment, not a
// member, signed out, backend unreachable-but-expected — resolves to the empty
// value of the call (`null` / `[]` / `false` / `{ rows: [], cursor: null }`), the
// ctx.room convention. A PROGRAM error — the handler threw, an unknown route, a
// query the client cannot run — REJECTS with the backend's message, the ctx.api
// convention, so an author bug reaches the Logs tab and autoRepair instead of
// rendering as "no data". The bridge expresses that as a reply envelope
// `{ ok: true, result }` vs `{ ok: false, error }`; the sandbox rejects only on
// `ok: false`.

import type { WidgetAppState, WidgetAppTarget } from '~/widgets/apps/record'
import { NAME_RE } from '~/widgets/apps/manifest'
import { parseWhere, sortRowColumn, WHERE_FIELD_RE } from '~/widgets/apps/queryDsl'

/** The envelope the host posts back for backend:response / app:response /
 *  db:response. */
export type BridgeReply =
  | { ok: true; result: unknown }
  | { ok: false; error: string }

/** What `POST /api/widgets/apps/call` answers. `reason` cases are environmental:
 *  they carry `result: null` and resolve, never reject. */
export type BackendCallResponse =
  | { ok: true; result: unknown; reason?: 'notDeployed' | 'forbidden' }
  | { ok: false; error: string }

/** The one message a network/HTTP failure turns into — a REJECT, because the
 *  widget asked the backend something and got no answer at all, which is a
 *  state the author must render (a retry, a "backend offline" line) rather than
 *  mistake for an empty result. */
export const BACKEND_UNREACHABLE = 'backend unreachable'
export const UNREACHABLE_REPLY: BridgeReply = { ok: false, error: BACKEND_UNREACHABLE }

/** The empty page ctx.db.query resolves to in every environmental state. */
export const EMPTY_DB_PAGE: WidgetDbPage = { rows: [], cursor: null }

/** Map a raw `/api/widgets/apps/call` body onto the sandbox envelope. Anything
 *  that is not the documented contract reads as unreachable: a proxy error page
 *  or an HTML 502 must not resolve as a result. */
export function backendReply(raw: unknown): BridgeReply {
  if (!raw || typeof raw !== 'object') return UNREACHABLE_REPLY
  const r = raw as Record<string, unknown>
  if (r.ok === true) return { ok: true, result: r.result === undefined ? null : r.result }
  if (r.ok === false) {
    const error = typeof r.error === 'string' && r.error.trim() ? r.error : 'backend error'
    return { ok: false, error }
  }
  return UNREACHABLE_REPLY
}

// ── Target resolution ───────────────────────────────────────────────────────

export interface AppTargetResolution {
  target: WidgetAppTarget
  /** The published identity the routes key on; null for a never-published,
   *  never-installed draft (then there is nothing to call). */
  lineageId: string | null
  deploymentId: string | null
  live: boolean
}

export type CanonicalResolver = (lineageId: string) => Promise<{ deploymentId: string | null; live: boolean } | null>

/** Which deployment this copy talks to. `own` is answered from the record alone
 *  (the account's deployment id is on the head); `canonical` asks the server,
 *  because the author's deployment is a fact about THEIR account that the
 *  installed copy never stores. Total: never throws, a failed lookup is "none". */
export async function resolveAppTarget(
  app: WidgetAppState | null | undefined,
  lineageId: string | null,
  resolveCanonical: CanonicalResolver
): Promise<AppTargetResolution> {
  if (app?.target === 'own' && app.deploymentId) {
    return {
      target: 'own',
      lineageId,
      deploymentId: app.deploymentId,
      live: app.status?.state === 'live'
    }
  }
  if (!lineageId) return { target: 'canonical', lineageId: null, deploymentId: null, live: false }
  let resolved: { deploymentId: string | null; live: boolean } | null = null
  try {
    resolved = await resolveCanonical(lineageId)
  } catch {
    resolved = null
  }
  const deploymentId = typeof resolved?.deploymentId === 'string' && resolved.deploymentId ? resolved.deploymentId : null
  return { target: 'canonical', lineageId, deploymentId, live: !!deploymentId && resolved?.live === true }
}

// ── Members ─────────────────────────────────────────────────────────────────

export interface WidgetAppMemberRow {
  id: string
  username: string | null
  name: string | null
  avatarUrl: string | null
  role: string
  status: string
}

/** Normalise a member row off the wire into the all-null-not-omitted shape the
 *  sandbox documents (WidgetUser precedent). Null for anything without an id. */
export function toAppMember(raw: unknown): WidgetAppMemberRow | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  return {
    id: r.id,
    username: typeof r.username === 'string' ? r.username : null,
    name: typeof r.name === 'string' ? r.name : null,
    avatarUrl: typeof r.avatarUrl === 'string' ? r.avatarUrl : null,
    role: typeof r.role === 'string' ? r.role : 'member',
    status: typeof r.status === 'string' ? r.status : 'active'
  }
}

/** `POST /api/widgets/apps/me` answers `{ member: <row> | null }`. A bare row is
 *  read too, so a hand-rolled host stub still works. */
export function appMeFromResponse(raw: unknown): WidgetAppMemberRow | null {
  if (isPlainObject(raw) && 'member' in raw) return toAppMember(raw.member)
  return toAppMember(raw)
}

/** `POST /api/widgets/apps/members` answers `{ ok: true, members: [...] }`; a
 *  bare array is read too. Rows without an id are dropped. */
export function appMembersFromResponse(raw: unknown): WidgetAppMemberRow[] {
  const rows = Array.isArray(raw) ? raw : isPlainObject(raw) && Array.isArray(raw.members) ? raw.members : []
  return rows.map(toAppMember).filter((m): m is WidgetAppMemberRow => !!m)
}

// ── ctx.db.query planner ────────────────────────────────────────────────────

export interface WidgetDbRow {
  id: string
  data: Record<string, unknown>
  createdBy: string | null
  createdAt: number
  updatedAt: number
}

export interface WidgetDbPage {
  rows: WidgetDbRow[]
  cursor: string | null
}

/** The bounded query DSL the CLIENT can execute as a PostgREST select. Only
 *  equality is available here (`.contains('data', { field: value })`); every
 *  other operator belongs in the backend, where ctx.db has the full DSL. */
export interface DbQueryPlan {
  collection: string
  /** Equality predicates, each a one-key JSON containment on `data`. */
  eq: Array<[string, unknown]>
  sort: { column: string; ascending: boolean } | null
  limit: number
  offset: number
}

export const DB_QUERY_MAX_LIMIT = 200
export const DB_QUERY_DEFAULT_LIMIT = 50

/** The exact wording the planner rejects a non-equality operator with — the
 *  message is the fix, so it is a constant tests and docs can pin. */
export const DB_UNSUPPORTED_OP = 'unsupported where op on the client — query it from the backend'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function sortColumn(field: string): string | null {
  const column = sortRowColumn(field)
  if (column) return column
  if (!WHERE_FIELD_RE.test(field)) return null
  // Text ordering on the JSON path — the only ordering PostgREST can express on
  // an untyped jsonb field from the client. Numeric sorts belong in the backend.
  return `data->>${field}`
}

/** Validate an untrusted `(collection, q)` into a plan the bridge can run, or a
 *  PROGRAM error (bad DSL is an author bug, not an empty state). */
export function planDbQuery(collection: unknown, q: unknown): { ok: true; plan: DbQueryPlan } | { ok: false; error: string } {
  // The manifest's own shape: anything a backend can declare can be read. Only ever
  // bound as a filter value (`.eq('collection', …)`), never spliced into a query.
  if (typeof collection !== 'string' || !NAME_RE.test(collection)) {
    return { ok: false, error: 'ctx.db.query: collection must be a collection name declared in app.json' }
  }
  const query = q === undefined || q === null ? {} : q
  if (!isPlainObject(query)) return { ok: false, error: 'ctx.db.query: the query must be an object' }

  const eq: Array<[string, unknown]> = []
  if (query.where !== undefined) {
    if (!isPlainObject(query.where)) return { ok: false, error: 'ctx.db.query: where must be an object of field → value' }
    const where = parseWhere(query.where)
    if (!where.ok) return { ok: false, error: where.kind === 'operator' ? DB_UNSUPPORTED_OP : `ctx.db.query: ${where.error}` }
    for (const clause of where.clauses) {
      if (clause.kind === 'op' && clause.op !== 'eq') return { ok: false, error: DB_UNSUPPORTED_OP }
      // The client can only run a containment match. For a scalar that is equality, but the
      // backend's `eq` on an object or array is EXACT, so running it here as containment would
      // return rows the same query on the backend leaves out.
      if (clause.kind === 'op' && clause.value !== null && typeof clause.value === 'object') {
        return { ok: false, error: DB_UNSUPPORTED_OP }
      }
      eq.push([clause.field, clause.value])
    }
  }

  let sort: DbQueryPlan['sort'] = null
  if (query.sort !== undefined && query.sort !== null) {
    let field = ''
    let ascending = true
    if (typeof query.sort === 'string') {
      field = query.sort.startsWith('-') ? query.sort.slice(1) : query.sort
      ascending = !query.sort.startsWith('-')
    } else if (isPlainObject(query.sort) && typeof query.sort.field === 'string') {
      field = query.sort.field
      ascending = query.sort.dir !== 'desc'
    } else {
      return { ok: false, error: "ctx.db.query: sort must be 'field', '-field' or { field, dir }" }
    }
    const column = sortColumn(field)
    if (!column) return { ok: false, error: `ctx.db.query: bad sort field '${field}'` }
    sort = { column, ascending }
  }

  let limit = DB_QUERY_DEFAULT_LIMIT
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'number' || !Number.isFinite(query.limit) || query.limit < 1) {
      return { ok: false, error: 'ctx.db.query: limit must be a positive number' }
    }
    limit = Math.min(DB_QUERY_MAX_LIMIT, Math.floor(query.limit))
  }

  let offset = 0
  if (query.cursor !== undefined && query.cursor !== null && query.cursor !== '') {
    const c = typeof query.cursor === 'number' ? String(query.cursor) : query.cursor
    if (typeof c !== 'string' || !/^\d{1,9}$/.test(c)) {
      return { ok: false, error: 'ctx.db.query: cursor must be the cursor a previous page returned' }
    }
    offset = Number(c)
  }

  return { ok: true, plan: { collection, eq, sort, limit, offset } }
}

/** Shape the selected rows into the documented page. The cursor is the next
 *  offset when the page was full — a short page is the end. */
export function pageFromRows(rows: unknown, plan: Pick<DbQueryPlan, 'limit' | 'offset'>): WidgetDbPage {
  const out: WidgetDbRow[] = []
  for (const raw of Array.isArray(rows) ? rows : []) {
    if (!isPlainObject(raw) || typeof raw.id !== 'string') continue
    const created = typeof raw.created_at === 'string' ? Date.parse(raw.created_at) : NaN
    const updated = typeof raw.updated_at === 'string' ? Date.parse(raw.updated_at) : NaN
    out.push({
      id: raw.id,
      data: isPlainObject(raw.data) ? raw.data : {},
      createdBy: typeof raw.created_by === 'string' ? raw.created_by : null,
      createdAt: Number.isFinite(created) ? created : 0,
      updatedAt: Number.isFinite(updated) ? updated : (Number.isFinite(created) ? created : 0)
    })
  }
  return { rows: out, cursor: out.length >= plan.limit ? String(plan.offset + plan.limit) : null }
}

// ── The "no backend answered" log line ──────────────────────────────────────

const BACKEND_NOT_DEPLOYED_MARK = 'Backend not deployed:'

/** What an empty ctx.db.query / null ctx.backend.call really meant, for the Logs tab
 *  and the builder's known-issues list. Logged at level 'error' because that is the
 *  only level the known-issues pipeline reads; isBackendNotDeployedLog is how every
 *  other reader of error lines knows this one is not a crash. */
export function backendNotDeployedLog(surface: 'ctx.db.query' | 'ctx.backend.call', name: string, isApp: boolean): string {
  const effect = surface === 'ctx.db.query'
    ? `ctx.db.query('${name}') resolved an empty page`
    : `ctx.backend.call('${name}') resolved null`
  return isApp
    ? `${BACKEND_NOT_DEPLOYED_MARK} ${effect} because this widget's backend has no live deployment. The code is not at fault: the owner deploys it from the Backend tab.`
    : `${BACKEND_NOT_DEPLOYED_MARK} ${effect} because this widget has no backend. Write app.json and backend/index.js, or keep the data in ctx.store.`
}

export function isBackendNotDeployedLog(message: unknown): boolean {
  return typeof message === 'string' && message.startsWith(BACKEND_NOT_DEPLOYED_MARK)
}

// ── Realtime channel names ──────────────────────────────────────────────────

const CHANNEL_RE = /^[a-z][a-z0-9_-]{0,63}$/i

/** A channel name the sandbox may subscribe to: the manifest key shape. A name
 *  that cannot be a declared channel is dropped before any socket is touched. */
export function isValidChannelName(name: unknown): name is string {
  return typeof name === 'string' && CHANNEL_RE.test(name)
}

/** Send-side caps for ctx.realtime.publish — the server's REALTIME_MAX_EVENT_CHARS
 *  and REALTIME_MAX_PAYLOAD_BYTES (server/utils/widgetApps/realtimePublish.ts), and
 *  the same numbers every receiver drops above, so a message the sender accepts is
 *  one the other members will actually see. */
export const APP_EVENT_NAME_MAX = 64
export const APP_EVENT_PAYLOAD_MAX = 8 * 1024

/** Validate one member publish. A bad event name or a payload that is not JSON or
 *  is too large is a PROGRAM error (the sandbox rejects with this message); the
 *  payload comes back structured-cloned through JSON, the shape every receiver
 *  gets. */
export function checkAppPublish(event: unknown, payload: unknown): { ok: true; payload: unknown } | { ok: false; error: string } {
  if (typeof event !== 'string' || !event || event.length > APP_EVENT_NAME_MAX) {
    return { ok: false, error: `ctx.realtime.publish: event must be 1–${APP_EVENT_NAME_MAX} characters` }
  }
  let encoded: string
  try {
    encoded = JSON.stringify(payload === undefined ? null : payload)
  } catch {
    return { ok: false, error: 'ctx.realtime.publish: payload must be JSON-serializable' }
  }
  if (encoded === undefined) return { ok: false, error: 'ctx.realtime.publish: payload must be JSON-serializable' }
  if (encoded.length > APP_EVENT_PAYLOAD_MAX) {
    return { ok: false, error: `ctx.realtime.publish: payload exceeds ${APP_EVENT_PAYLOAD_MAX} bytes` }
  }
  return { ok: true, payload: JSON.parse(encoded) }
}

/** Whether members may send on a channel — the manifest's `publish: 'members'`.
 *  It is also what presence needs: the realtime.messages insert policy that
 *  admits a member's broadcast is the one that admits their presence track. */
export function membersMayPublish(channels: Record<string, { publish?: string } | undefined> | null | undefined, channel: string): boolean {
  if (!channels || !Object.prototype.hasOwnProperty.call(channels, channel)) return false
  return channels[channel]?.publish === 'members'
}
