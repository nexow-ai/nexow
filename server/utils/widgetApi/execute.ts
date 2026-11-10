// Running a widget API endpoint's steps.
//
// The impure half of the executor: this is where a spec meets the owner's
// credentials, the public internet, and the widget's own stored records. The
// pure half (refs, transforms, response sizing) is ./evaluate, and everything
// that can be decided without I/O is decided there.
//
// Five properties, each enforced here rather than assumed from upstream:
//
//   1. A STEP CANNOT REACH PAST ITS KIND. `venue` goes through ./venueRead,
//      whose allow-list excludes everything that writes or returns the owner's
//      finances. `http` goes through openHttpFetch, the same SSRF boundary
//      ctx.data.http() uses. `records.*` go through service-role RPCs that scope
//      every row to this lineage. There is no fourth way out of this process.
//
//   2. AN ENDPOINT CANNOT CALL AN ENDPOINT. openHttpFetch happily allows this
//      app's own public origin — it blocks loopback and private ranges, not
//      us — so without the check below, a handler could fetch its own URL, or
//      another widget's, and each request would fan out into more. That is an
//      amplifier and a recursion, and it is refused here, at the only place a
//      handler can name a URL.
//
//   3. THE CALLER IS DATA, NEVER AUTHORITY. `caller` is in the evaluation
//      context so a POST can stamp who wrote a row. Nothing in this module
//      reads it to decide what a step may do — the tier gate ran in the route,
//      before the first step.
//
//   4. PROVENANCE IS STAMPED, NOT SUPPLIED. A records.put writes `created_by`
//      from the authenticated session; a handler cannot set it, so `mine`
//      filters and any later moderation rest on something a spec cannot forge.
//
//   5. THE WHOLE REQUEST HAS A DEADLINE. Workers bills wall time and a hung
//      venue must not hold an isolate; each step is raced against what remains
//      of the budget, so a slow first step cannot leave the last one unbounded.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import type { Database } from '~/types/database.types'
import type {
  ApiHttpStep,
  ApiRecordsDeleteStep,
  ApiRecordsPutStep,
  ApiRecordsQueryStep,
  ApiTransformStep,
  ApiVenueStep,
  WidgetApiStep
} from '~/widgets/apiSpec'
import { MAX_QUERY_ROWS, MAX_RECORD_BYTES } from '~/widgets/apiSpec'
import { firstPartyHostnames } from '~/widgets/pwa/origin'
import {
  ApiEvalError,
  matchesPredicates,
  resolveValue,
  runPipeline,
  type ApiRequestContext
} from './evaluate'
import { callVenueRead, VenueReadError } from '../venueRead'
import { decryptOwnerConnection, OwnerConnectionError } from '../ownerConnection'
import { openHttpFetch, OpenHttpError, parseOpenHttpUrl } from '../openHttp'
import { withDeadline } from '../withDeadline'

/** Wall-clock budget for one request's steps, all in. Comfortably inside a
 *  Workers invocation while leaving room for the route's own database work. */
export const STEP_BUDGET_MS = 20_000
/** Rows one widget may hold across all its collections. Mirrors the default in
 *  widget_api_record_put (0148); passed explicitly so the two cannot drift
 *  without this constant changing too. */
export const MAX_RECORDS_PER_WIDGET = 10_000

export class ApiExecError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 502) {
    super(message)
    this.name = 'ApiExecError'
    this.statusCode = statusCode
  }
}

export interface ExecuteDeps {
  supabase: SupabaseClient<Database>
  event: H3Event
  lineageId: string
  ownerId: string
  /** The authenticated caller, or null for an anonymous public request. Used
   *  ONLY to stamp provenance and to scope `mine` — never to widen a step. */
  callerId: string | null
  /** Hosts a handler may not fetch: ours. See property 2. */
  selfHosts: ReadonlySet<string>
  /** Injected for tests; defaults to the real clock. */
  nowMs?: number
  budgetMs?: number
}

/**
 * Hosts that are "us", for the self-call refusal.
 *
 * Built from the request's own Host header plus anything the deployment
 * declares. Host is spoofable in general — which is exactly why it is not used
 * for a privilege decision anywhere in this codebase — but here a spoofed value
 * can only ADD a host to the refusal set, never remove one, so the worst a liar
 * achieves is blocking their own handler.
 */
export function selfHostsFor(event: H3Event, extra: string[] = []): Set<string> {
  const hosts = new Set<string>()
  const add = (raw: string | undefined | null): void => {
    if (!raw) return
    const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]
    if (!host) return
    // Strip the port: a fetch to us on a different port is still to us. Both names of this
    // deployment count: installed widgets run on a sibling of the main host.
    for (const name of firstPartyHostnames(host.replace(/:\d+$/, ''))) hosts.add(name)
  }
  add(getRequestHost(event, { xForwardedHost: true }))
  add(getRequestHost(event))
  for (const e of extra) add(e)
  return hosts
}

function isSelfUrl(url: URL, selfHosts: ReadonlySet<string>): boolean {
  return selfHosts.has(url.hostname.toLowerCase().replace(/:\d+$/, ''))
}

/** Milliseconds left in the budget, or throw if it is already spent. */
function remaining(startedAt: number, budgetMs: number, now: number): number {
  const left = budgetMs - (now - startedAt)
  if (left <= 0) throw new ApiExecError('This endpoint took too long to answer', 504)
  return left
}

/**
 * Race one step against the remaining budget.
 *
 * withDeadline rejects with a plain Error, which the route would otherwise
 * report as a 500 — a timeout is a 504, and the difference is what tells an
 * author whether their endpoint is broken or merely slow.
 *
 * NOTE ON WRITES: withDeadline ABANDONS, it does not cancel (see its header).
 * A records.put that overruns is reported as a timeout while the insert may
 * still land. That is the honest trade — the alternative is holding the caller
 * indefinitely — and it is why the write RPC is an idempotent upsert on
 * (lineage, collection, key): a client that retries after a timeout converges
 * rather than duplicating. An APPENDED record (no id) has no such key, so a
 * retry can genuinely double-write; that is documented in docs/widget-apis.md
 * as a reason to prefer a caller-supplied id for anything that must not repeat.
 */
async function withStepDeadline<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  try {
    return await withDeadline(work, ms, message)
  } catch (err) {
    if (err instanceof Error && err.message === message) {
      throw new ApiExecError(message, 504)
    }
    throw err
  }
}

/**
 * Run one endpoint's steps and return the value the route should respond with.
 *
 * `ctx.steps` is filled in as it goes, so a step's refs can only see steps that
 * already ran — validateApiSpec rejects a forward reference at publish, and this
 * is the runtime half of that same property.
 */
export async function executeSteps(
  steps: readonly WidgetApiStep[],
  ctx: ApiRequestContext,
  deps: ExecuteDeps,
  respond?: string
): Promise<unknown> {
  const budgetMs = deps.budgetMs ?? STEP_BUDGET_MS
  const startedAt = deps.nowMs ?? Date.now()
  let last: unknown = null

  for (const step of steps) {
    const left = remaining(startedAt, budgetMs, deps.nowMs ?? Date.now())
    let value: unknown
    switch (step.op) {
      case 'venue':
        value = await withStepDeadline(runVenue(step, ctx, deps), left, 'the data source did not answer in time')
        break
      case 'http':
        value = await withStepDeadline(runHttp(step, ctx, deps), left, 'the upstream did not answer in time')
        break
      case 'records.query':
        value = await withStepDeadline(runQuery(step, ctx, deps), left, 'the records did not load in time')
        break
      case 'records.put':
        value = await withStepDeadline(runPut(step, ctx, deps), left, 'the record could not be saved in time')
        break
      case 'records.delete':
        value = await withStepDeadline(runDelete(step, ctx, deps), left, 'the record could not be removed in time')
        break
      case 'transform':
        value = runTransform(step, ctx)
        break
      default: {
        // Unreachable if validateApiSpec ran, and a silently-skipped step would
        // produce a plausible wrong answer rather than an error.
        const unknownStep = step as { op?: unknown }
        throw new ApiExecError(`unknown step '${String(unknownStep.op)}'`, 500)
      }
    }
    ctx.steps[step.as] = value
    last = value
  }

  if (respond) {
    // validateApiSpec guarantees the name is bound; if it somehow is not, an
    // undefined response would serialize to null and look like empty data.
    if (!(respond in ctx.steps)) {
      throw new ApiExecError('This endpoint is misconfigured', 500)
    }
    return ctx.steps[respond]
  }
  return last
}

// ─────────────────────────────────────────────────────────────────────────────

async function runVenue(step: ApiVenueStep, ctx: ApiRequestContext, deps: ExecuteDeps): Promise<unknown> {
  // Resolved at PUBLISH, not here: the client knows which of the author's
  // connections backs a venue, and freezing it into the endpoint row is what
  // keeps a request from being able to choose. An endpoint whose connection was
  // never stamped simply does not serve.
  if (!step.connection) {
    throw new ApiExecError('This endpoint is not connected to a data source', 503)
  }

  const params: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(step.params ?? {})) {
    params[key] = resolveValue(value, ctx, `${step.as}.params.${key}`)
  }

  try {
    const conn = await decryptOwnerConnection(deps.supabase, deps.ownerId, step.connection, deps.event)
    return await callVenueRead(step.method, step.venue, params, conn)
  } catch (err) {
    if (err instanceof OwnerConnectionError || err instanceof VenueReadError) {
      throw new ApiExecError(err.message, err.statusCode)
    }
    // A venue adapter's own failure. The author's endpoint is what broke, not
    // the caller's request, and the upstream's message may name the author's
    // account — so it is logged, not returned.
    console.error('[nexow] widget api venue step failed', {
      lineage: deps.lineageId, venue: step.venue, method: step.method
    })
    throw new ApiExecError('This data is temporarily unavailable', 502)
  }
}

async function runHttp(step: ApiHttpStep, ctx: ApiRequestContext, deps: ExecuteDeps): Promise<unknown> {
  // step.url is a LITERAL by the spec's type and by validateApiSpec — the host
  // and path are the author's, never the caller's. Re-checked here because this
  // function takes a plain object and a caller that skipped validation must not
  // be able to hand it a reference.
  if (typeof step.url !== 'string' || !step.url.trim()) {
    throw new ApiExecError('This endpoint asked for a url it does not have', 502)
  }

  let url: URL
  try {
    url = parseOpenHttpUrl(step.url)
  } catch (err) {
    // parseOpenHttpUrl's messages are written for a widget author and say what
    // is wrong with the URL, not what is behind it — safe to pass on.
    throw new ApiExecError(err instanceof OpenHttpError ? err.message : 'That url cannot be fetched', 400)
  }

  // Only the QUERY may vary with the request. Appended through URLSearchParams
  // rather than string-joined, so a value containing `&`, `#` or `?` becomes one
  // encoded parameter instead of extra ones — the difference between a caller
  // supplying a value and a caller editing the request.
  for (const [key, raw] of Object.entries(step.query ?? {})) {
    const value = resolveValue(raw, ctx, `${step.as}.query.${key}`)
    if (value === null || value === undefined) continue
    if (typeof value === 'object') {
      throw new ApiExecError(`'${key}' cannot be sent as a query value`, 400)
    }
    url.searchParams.set(key, String(value))
  }

  // Property 2. openHttpFetch blocks loopback and the private ranges; it does
  // not block US, because for ctx.data.http() there was never a reason to.
  // Here there is: an endpoint that can fetch an endpoint is a recursion with a
  // fan-out factor, and the cheapest place to stop it is before the request.
  if (isSelfUrl(url, deps.selfHosts)) {
    throw new ApiExecError('A widget API cannot call a Nexow url', 400)
  }

  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(step.headers ?? {})) {
    const resolved = resolveValue(value, ctx, `${step.as}.headers.${key}`)
    if (resolved === null || resolved === undefined) continue
    // openHttpFetch drops everything outside its own ALLOWED_HEADERS, so a
    // credential cannot be smuggled through here even if a spec tried.
    headers[key] = String(resolved)
  }

  try {
    const res = await openHttpFetch({
      url: url.toString(),
      method: step.method === 'POST' ? 'POST' : 'GET',
      ...(step.body !== undefined
        ? { body: resolveValue(step.body, ctx, `${step.as}.body`) }
        : {}),
      headers,
      cacheSeconds: step.cacheSeconds
    })
    // A non-2xx upstream is returned rather than thrown by openHttpFetch, which
    // is right for a widget rendering "the API said 404" — but an API endpoint
    // must not present someone else's error page as its own successful answer.
    if (res.status < 200 || res.status >= 300) {
      throw new ApiExecError(`The upstream answered ${res.status}`, 502)
    }
    return res.data ?? res.text
  } catch (err) {
    if (err instanceof ApiExecError) throw err
    if (err instanceof OpenHttpError) throw new ApiExecError(err.message, err.statusCode)
    throw new ApiExecError('The upstream request failed', 502)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Records.
//
// Filtering happens HERE rather than in SQL, over a bounded page. Translating
// the predicate language into PostgREST filters would be a second dialect of the
// same language — and the place where a filter compiler and an evaluator
// disagree is exactly where an author's `mine` stops meaning "mine". The page is
// capped, so the cost of doing it in the isolate is bounded.
//
// `mine` is the exception and is pushed DOWN into the query: it is a security
// scope, not a convenience, and a security scope evaluated after a truncating
// limit would silently leak whatever the page happened to contain.
// ─────────────────────────────────────────────────────────────────────────────

interface RecordRow {
  key: string
  data: Record<string, unknown>
  created_by: string | null
  created_at: string
  updated_at: string
}

/** The row shape a spec sees. `_key`, `_by` and `_at` are underscore-prefixed so
 *  they cannot collide with a field the author stored, and so a spec reading
 *  `_by` is visibly reading provenance rather than data. */
function toSpecRow(row: RecordRow): Record<string, unknown> {
  return {
    ...row.data,
    _key: row.key,
    _by: row.created_by,
    _at: Date.parse(row.updated_at || row.created_at) || 0
  }
}

async function runQuery(step: ApiRecordsQueryStep, ctx: ApiRequestContext, deps: ExecuteDeps): Promise<unknown> {
  const limit = Math.min(step.limit ?? 100, MAX_QUERY_ROWS)

  if (step.mine && !deps.callerId) {
    // An anonymous caller has no rows of their own. Empty, not an error: a
    // public endpoint offering "your submissions" is a coherent thing to have,
    // and it simply has none for a stranger.
    return []
  }

  let query = (deps.supabase as unknown as {
    from: (t: string) => {
      select: (c: string) => any
    }
  })
    .from('widget_api_records')
    .select('key, data, created_by, created_at, updated_at')
    .eq('lineage_id', deps.lineageId)
    .eq('collection', step.collection)

  if (step.mine) query = query.eq('created_by', deps.callerId)

  // Ordered and capped in SQL so the page we filter in memory is bounded. The
  // spec's own sort still runs in the pipeline afterwards; this only decides
  // WHICH rows we look at, most recent first.
  const { data, error } = await query.order('updated_at', { ascending: false }).limit(limit)

  if (error) {
    console.error('[nexow] widget api records query failed', { lineage: deps.lineageId, error })
    throw new ApiExecError('Those records could not be loaded', 502)
  }

  const rows = ((data ?? []) as RecordRow[]).map(toSpecRow)
  if (!step.where?.length && !step.sort) return rows

  let out = step.where?.length ? rows.filter((r) => matchesPredicates(r, step.where, ctx)) : rows
  if (step.sort) {
    out = runPipeline(out, [{ op: 'sort', by: step.sort.by, dir: step.sort.dir }], ctx) as Record<string, unknown>[]
  }
  return out
}

async function runPut(step: ApiRecordsPutStep, ctx: ApiRequestContext, deps: ExecuteDeps): Promise<unknown> {
  const raw = resolveValue(step.data, ctx, `${step.as}.data`)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiExecError('This endpoint tried to store something that is not a record', 400)
  }

  // Key: the author's, or one we mint. A minted key is random rather than
  // sequential so an appended record is not guessable and a caller cannot
  // enumerate other people's submissions by counting.
  //
  // AN ANONYMOUS WRITE MAY NOT CHOOSE ITS KEY. Without this, a public POST whose
  // key comes from the request lets any stranger overwrite any row written by
  // any other stranger — a leaderboard or a waitlist rewritten one key at a
  // time, with `created_by` still null so nothing distinguishes the vandal from
  // the original writer. An anonymous caller always appends; only a caller we
  // can attribute a row to may address one.
  let key: string
  if (step.id !== undefined) {
    if (!deps.callerId) {
      throw new ApiExecError('Sign in to write to a named record', 401)
    }
    const resolved = resolveValue(step.id, ctx, `${step.as}.id`)
    if (resolved === null || resolved === undefined || typeof resolved === 'object') {
      throw new ApiExecError('This endpoint tried to store a record without a usable key', 400)
    }
    key = String(resolved).slice(0, 128)
    if (!key) throw new ApiExecError('This endpoint tried to store a record without a usable key', 400)
  } else {
    key = crypto.randomUUID()
  }

  const data = raw as Record<string, unknown>
  // Property 4: provenance is stamped by the server. Any `_by`/`_at` a handler
  // computed is dropped here rather than merged, so a spec cannot claim a write
  // came from someone else.
  delete data._by
  delete data._at
  delete data._key

  const bytes = new TextEncoder().encode(JSON.stringify(data) ?? '{}').length
  if (bytes > MAX_RECORD_BYTES) {
    throw new ApiExecError('That is more data than one record may hold', 413)
  }

  const { data: result, error } = await (deps.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>
  }).rpc('widget_api_record_put', {
    p_lineage: deps.lineageId,
    p_collection: step.collection,
    p_key: key,
    p_data: data,
    p_by: deps.callerId,
    p_max_rows: MAX_RECORDS_PER_WIDGET
  })

  if (error) {
    // 53100 is the quota refusal raised by the RPC — a real answer for the
    // caller ("this widget is full"), unlike any other database failure.
    if (error.code === '53100') {
      throw new ApiExecError('This widget has stored as much as it may', 507)
    }
    console.error('[nexow] widget api record put failed', { lineage: deps.lineageId, error })
    throw new ApiExecError('That could not be saved', 502)
  }

  return result ?? { key }
}

async function runDelete(step: ApiRecordsDeleteStep, ctx: ApiRequestContext, deps: ExecuteDeps): Promise<unknown> {
  const resolved = resolveValue(step.id, ctx, `${step.as}.id`)
  if (resolved === null || resolved === undefined || typeof resolved === 'object') {
    throw new ApiExecError('This endpoint tried to remove a record without a key', 400)
  }
  const { data, error } = await (deps.supabase as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
  }).rpc('widget_api_record_delete', {
    p_lineage: deps.lineageId,
    p_collection: step.collection,
    p_key: String(resolved).slice(0, 128)
  })
  if (error) {
    console.error('[nexow] widget api record delete failed', { lineage: deps.lineageId, error })
    throw new ApiExecError('That could not be removed', 502)
  }
  return { deleted: data === true }
}

function runTransform(step: ApiTransformStep, ctx: ApiRequestContext): unknown {
  try {
    const from = resolveValue(step.from, ctx, `${step.as}.from`)
    return runPipeline(from, step.pipeline, ctx)
  } catch (err) {
    // An eval error is the AUTHOR's bug, and its message names spec internals
    // (a step name, a field). That is exactly what an author debugging their own
    // endpoint needs, and it says nothing about anyone's data — the same trade
    // the codegen verifier makes when it reports a lint failure.
    if (err instanceof ApiEvalError) throw new ApiExecError(err.message, err.statusCode)
    throw err
  }
}
