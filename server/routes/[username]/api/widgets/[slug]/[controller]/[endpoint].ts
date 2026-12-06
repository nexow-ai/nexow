// GET|POST /<username>/api/widgets/<slug>/<controller>/<endpoint>
//
// A widget's own HTTP API. The general form of the data-feed route next door
// (server/routes/[username]/api/w/…), and it follows that route in every respect
// that matters, because those respects were hard-won:
//
//   • It lives in server/routes/, not server/api/, because /<username>/api/** is
//     the URL the feature is named after. That means server/middleware/0.guard.ts
//     NEVER SEES IT — guardScope() only knows /api/ prefixes — so this route
//     carries its own body cap, its own per-IP limiter and its own method
//     handling. Everything the guard would have done is done here, explicitly.
//
//   • The service role bypasses RLS, so the EXPLICIT FILTER is the privacy
//     boundary, not a policy. resolve_widget_api_endpoint does that join in one
//     statement so the filter is written once.
//
//   • A REFUSAL IS 404, NEVER 403. An unknown widget, an endpoint that does not
//     exist, a parameter outside its enum, and an audience the caller is not in
//     are indistinguishable. Whether someone has a friends-only endpoint is
//     information about them. The exceptions are deliberate: a 401 when a tier
//     needs a caller and there is none (otherwise no client could ever learn to
//     authenticate), and a 429, which says nothing about what exists.
//
// What is new here, and why it is safe:
//
//   • A WRITE PATH. POST bodies are capped before parsing, the write budget is
//     the cluster-wide limiter rather than a per-isolate counter, and storage is
//     bounded per widget by the quota the RPC enforces atomically.
//
//   • CORS, NARROWLY. A `public` GET may be read cross-origin
//     (access-control-allow-origin: *) so a widget on any page, and any third
//     party, can consume genuinely public data. Credentials are NEVER allowed,
//     so a browser sends no cookie and the response cannot depend on an ambient
//     session. No other tier and no POST gets a CORS header at all: as
//     app/widgets/sandbox.ts puts it, the per-route opt-in is the real boundary.

import { serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { WidgetApiParam, WidgetApiStep } from '~/widgets/apiSpec'
import { isCallerDependent } from '~/widgets/apiSpec'
import { authUserId } from '../../../../../../utils/authUserId'
import { isServableUsername, normalizeUsername, isSlug } from '../../../../../../utils/profileNamespace'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../../../../../utils/rateLimit'
import { hitSharedRateLimit, RATE_BUCKET } from '../../../../../../utils/sharedRateLimit'
import { readBoolEnv } from '../../../../../../utils/runtimeEnv'
import { clientIp } from '../../../../../../utils/deviceGeo'
import { findBlockingRule } from '../../../../../../utils/ipBlocks'
import { cachedIpBlocks } from '../../../../../../utils/ipBlockCache'
import { logWidgetActivity, trimActivityInput } from '../../../../../../utils/widgetActivity'
import {
  ApiRequestError,
  buildInput,
  classifyBearer,
  hashApiToken,
  inputKey
} from '../../../../../../utils/widgetApi/request'
import {
  ApiExecError,
  executeSteps,
  selfHostsFor
} from '../../../../../../utils/widgetApi/execute'
import { ApiEvalError, serializeResponse, type ApiRequestContext } from '../../../../../../utils/widgetApi/evaluate'

/** Per-IP budget. This route is NOT covered by the shared guard (see header), so
 *  it keeps its own — coarse, in-memory, per-isolate on Workers. Reads are
 *  generous because a dashboard polls; writes are not. */
const READ_LIMIT = 240
const WRITE_LIMIT = 30
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

/** Cluster-wide write budget, per caller (account, or IP when anonymous). This
 *  is the one that actually bounds abuse — see RATE_BUCKET.widgetApiWrite. */
const SHARED_WRITE_LIMIT = 120
const SHARED_WRITE_WINDOW_MS = 3_600_000
/** Cluster-wide budget for an UNCACHED read that spends the owner's credential,
 *  per endpoint. Protects the author's venue quota from a stranger. */
const OWNER_READ_LIMIT = 600
const OWNER_READ_WINDOW_MS = 3_600_000
const sharedFallback = new Map<string, RateLimitState>()

/** POST body cap. Ample for a form submission or a batch of readings; small
 *  enough that this is not a file upload channel. Matches the `connection` scope
 *  in server/utils/requestGuards.ts, which is the guard's own cap for the
 *  comparable route family. */
const MAX_BODY_BYTES = 32 * 1024

/** A lease older than this is assumed dead (the request holding it crashed). */
const LEASE_SECONDS = 60
/** Cached responses one endpoint may retain. An endpoint with a free-text
 *  parameter has unboundedly many distinct inputs, so without a cap the cache is
 *  a write-amplifier a single caller can drive. The lease RPC trims the least
 *  recently fetched rows past this. */
const MAX_CACHE_ROWS_PER_ENDPOINT = 500
/** How long a failed execution is served before we try again. Short: a broken
 *  endpoint must not become an amplifier, nor outlive its outage. */
const ERROR_TTL_SECONDS = 30

class Refusal extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message)
    this.name = 'Refusal'
  }
}

/** The refusal every probe gets. See the header. */
function notFound(): Refusal {
  return new Refusal(404, 'Not found')
}

interface ResolvedEndpoint {
  endpointId: string
  lineageId: string
  ownerId: string
  slug: string
  minimumAuth: string
  controller: string
  name: string
  method: string
  auth: string
  audience: string
  audienceTag: string | null
  params: WidgetApiParam[]
  steps: WidgetApiStep[]
  respond: string | null
  ttlSeconds: number
}

export default defineEventHandler(async (event) => {
  const method = (event.method || 'GET').toUpperCase()

  // ---- 0. CORS preflight. -------------------------------------------------
  // Answered before anything else and WITHOUT revealing whether the endpoint
  // exists: a preflight that 404s for an unknown path would be an existence
  // oracle that needs no credentials at all. The actual request still has to
  // pass every gate below.
  if (method === 'OPTIONS') {
    setResponseHeader(event, 'access-control-allow-origin', '*')
    setResponseHeader(event, 'access-control-allow-methods', 'GET, POST, OPTIONS')
    setResponseHeader(event, 'access-control-allow-headers', 'authorization, content-type')
    setResponseHeader(event, 'access-control-max-age', 600)
    setResponseStatus(event, 204)
    return null
  }
  if (method !== 'GET' && method !== 'POST') {
    throw createError({ statusCode: 405, statusMessage: 'Method not allowed' })
  }

  // ---- 1. Validate the path before any I/O. -------------------------------
  const username = normalizeUsername(getRouterParam(event, 'username'))
  const slug = String(getRouterParam(event, 'slug') ?? '').trim().toLowerCase()
  const controller = String(getRouterParam(event, 'controller') ?? '').trim().toLowerCase()
  const endpointName = String(getRouterParam(event, 'endpoint') ?? '').trim().toLowerCase()
  if (!isServableUsername(username)) throw notFound()
  if (!isSlug(slug) || !isSlug(controller) || !isSlug(endpointName)) throw notFound()

  // ---- 2. Per-IP rate limit. ----------------------------------------------
  const now = Date.now()
  if (rateStore.size > 10_000) pruneRateLimit(rateStore, now)
  const ip = getRequestIP(event, { xForwardedFor: readBoolEnv(event, 'NEXOW_TRUST_PROXY') }) || 'unknown'
  const ipLimit = method === 'POST' ? WRITE_LIMIT : READ_LIMIT
  const rl = hitRateLimit(rateStore, `${method}:${ip}`, ipLimit, RATE_WINDOW_MS, now)
  setResponseHeader(event, 'x-ratelimit-limit', String(ipLimit))
  setResponseHeader(event, 'x-ratelimit-remaining', String(rl.remaining))
  if (!rl.allowed) {
    setResponseHeader(event, 'retry-after', rl.retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }

  // ---- 3. Read the body BEFORE any lookup, so an oversized one is refused
  //         without costing a database round trip. ---------------------------
  let body: Record<string, unknown> = {}
  if (method === 'POST') {
    const declared = Number(getRequestHeader(event, 'content-length') ?? '0')
    if (declared > MAX_BODY_BYTES) {
      throw createError({ statusCode: 413, statusMessage: 'That request body is too large' })
    }
    // Content-Length is a hint (a chunked body omits it), so the real size is
    // checked too — the guard middleware makes the same distinction.
    const raw = await readRawBody(event, 'utf8').catch(() => '')
    if (raw && raw.length > MAX_BODY_BYTES) {
      throw createError({ statusCode: 413, statusMessage: 'That request body is too large' })
    }
    if (raw) {
      try {
        const parsed = JSON.parse(raw)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('not an object')
        }
        body = parsed as Record<string, unknown>
      } catch {
        throw createError({ statusCode: 400, statusMessage: 'The request body must be a JSON object' })
      }
    }
  }

  const supabase = serverSupabaseServiceRole<Database>(event)
  const db = supabase as unknown as {
    from: (t: string) => any
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
  }

  // The request in the widget's Stats tab, filed under the endpoint's owner. Only once the
  // endpoint is known: an earlier 404 has no owner, and logging after the fact changes
  // nothing the caller can observe ("404, never 403" holds).
  let found: ResolvedEndpoint | null = null
  let logged = false
  let who: { id?: string | null; username?: string | null; role?: string | null } | null = null
  let cacheState: 'hit' | 'stale' | 'miss' | 'bypass' = 'bypass'
  let tier: string | null = null
  const logRequest = (status: 'ok' | 'error' | 'timeout' | 'refused', httpStatus: number, summary: string | null = null) => {
    if (!found || logged) return
    logged = true
    logWidgetActivity({
      userId: found.ownerId,
      lineageId: found.lineageId,
      category: 'api',
      kind: 'endpoint',
      name: `${found.controller}/${found.name}`,
      status,
      httpStatus,
      durationMs: Date.now() - now,
      caller: who,
      summary,
      details: {
        method,
        cache: cacheState,
        ...(tier ? { tier } : {}),
        ...(method === 'GET' ? { query: trimActivityInput(getQuery(event), 1024) } : { body: trimActivityInput(body) })
      }
    }, { event })
  }

  try {
    // ---- 4. Resolve the endpoint in one statement. -----------------------
    const { data: resolved } = await db.rpc('resolve_widget_api_endpoint', {
      p_username: username,
      p_slug: slug,
      p_controller: controller,
      p_endpoint: endpointName
    })
    const endpoint = resolved as ResolvedEndpoint | null
    if (!endpoint) throw notFound()

    // The endpoint declares its verb. A GET against a POST endpoint is not a
    // 405: saying "wrong method" confirms the endpoint exists, and the whole
    // namespace refuses to do that.
    if (endpoint.method !== method) throw notFound()
    found = endpoint

    // ---- 5. Who is asking. ------------------------------------------------
    // The tier decides whether an answer is needed at all, but identity is
    // resolved first because even a public endpoint honours a block, and a POST
    // stamps provenance.
    const bearer = classifyBearer(getRequestHeader(event, 'authorization'))
    let callerId: string | null = null
    let callerUsername: string | null = null

    if (bearer.kind === 'token') {
      const { data: token } = await db.rpc('resolve_widget_api_token', {
        p_hash: hashApiToken(bearer.token),
        p_lineage: endpoint.lineageId
      })
      const row = token as { ownerId: string; username: string | null } | null
      // A token that does not resolve is a 401, not a 404: the caller sent a
      // credential, and telling them it did not work reveals nothing about what
      // the URL addresses.
      if (!row) throw new Refusal(401, 'That API token is not valid')
      callerId = row.ownerId
      callerUsername = row.username
    } else if (bearer.kind === 'jwt' || getRequestHeader(event, 'cookie')) {
      const user = await serverSupabaseUser(event).catch(() => null)
      if (user) callerId = authUserId(user)
    }

    // A cross-origin browser request never carries credentials here (we never
    // send access-control-allow-credentials), so this only ever resolves for a
    // same-origin session or an explicit bearer.
    const effectiveAuthTier = strictest(endpoint.auth, endpoint.minimumAuth)
    tier = effectiveAuthTier
    who = { id: callerId, username: callerUsername, role: bearer.kind }

    // ---- 6. The tier gate — before a single step runs. --------------------
    if (effectiveAuthTier !== 'public' && !callerId) {
      // The one place a 401 is right: a client that has never authenticated
      // cannot otherwise discover that it should.
      throw new Refusal(401, 'Sign in or send an API token to call this endpoint')
    }
    const { data: allowed, error: gateError } = await db.rpc('can_call_widget_api', {
      p_lineage: endpoint.lineageId,
      p_viewer: callerId,
      p_auth: effectiveAuthTier,
      p_audience: endpoint.audience,
      p_tag: endpoint.audienceTag
    })
    if (gateError || allowed !== true) throw notFound()

    const isOwner = !!callerId && callerId === endpoint.ownerId

    // ---- 6b. The account-level deny list. --------------------------------
    // server/middleware/1.ipblock.ts returns early on any path not starting
    // `/api/`, so it never sees this route — and this route is a brand-new write
    // surface. Without re-checking here, an address its owner blocked precisely
    // because they did not recognise the session on it walks straight in.
    //
    // Only for an identified caller: an account's deny list is about ITS
    // sessions, not about who may read something it published — the same
    // distinction the middleware draws when it exempts the public-profile
    // readers. Fails OPEN, as the middleware does: a database hiccup must not
    // 403 every widget API on the platform.
    if (callerId) {
      try {
        const blocks = await cachedIpBlocks(supabase, callerId)
        const blocking = blocks?.length ? findBlockingRule(clientIp(event), blocks) : null
        if (blocking) {
          throw createError({
            statusCode: 403,
            statusMessage: 'This IP address is blocked for your account',
            data: { blocked: true, reason: 'ip', rule: blocking.ip }
          })
        }
      } catch (err) {
        if (err && typeof err === 'object' && 'statusCode' in err) throw err
        // Unreadable list: let it through, as the middleware does.
      }
    }

    // ---- 7. Validate the inputs — still before any credential. ------------
    let input: Record<string, string | number | boolean>
    try {
      input = method === 'POST'
        ? buildInput(endpoint.params, body, 'body')
        : buildInput(endpoint.params, getQuery(event) as Record<string, unknown>, 'query')
    } catch (err) {
      if (err instanceof ApiRequestError) throw new Refusal(err.statusCode, err.message)
      throw err
    }
    const key = inputKey(input)

    // ---- 8. Budgets that are the security control, not a flood guard. -----
    const usesOwnerCredential = endpoint.steps.some((s) => s.op === 'venue')
    const writes = endpoint.steps.some((s) => s.op === 'records.put' || s.op === 'records.delete')

    if (writes) {
      const subject = callerId ?? `ip:${ip}`
      const budget = await hitSharedRateLimit(
        supabase, RATE_BUCKET.widgetApiWrite, subject,
        SHARED_WRITE_LIMIT, SHARED_WRITE_WINDOW_MS, sharedFallback, now
      )
      if (!budget.allowed) {
        setResponseHeader(event, 'retry-after', budget.retryAfter)
        throw new Refusal(429, 'You have written to widget APIs too many times — try later')
      }
    }
    if (usesOwnerCredential && !endpoint.ttlSeconds) {
      // An uncached credential-spending read is the shape that turns a public
      // URL into a bill for the author. A cached one is already bounded by its
      // lease.
      const budget = await hitSharedRateLimit(
        supabase, RATE_BUCKET.widgetApiOwnerRead, endpoint.endpointId,
        OWNER_READ_LIMIT, OWNER_READ_WINDOW_MS, sharedFallback, now
      )
      if (!budget.allowed) {
        setResponseHeader(event, 'retry-after', budget.retryAfter)
        throw new Refusal(429, 'This endpoint is busy — try later')
      }
    }

    const ctx: ApiRequestContext = {
      input,
      steps: {},
      caller: { id: callerId, username: callerUsername, isOwner },
      now
    }
    const deps = {
      supabase,
      event,
      lineageId: endpoint.lineageId,
      ownerId: endpoint.ownerId,
      callerId,
      selfHosts: selfHostsFor(event)
    }

    // ---- 9. Serve. --------------------------------------------------------
    // A cacheable GET goes through the shared cache and its refresh lease, so
    // upstream cost is a function of ttl and distinct inputs rather than of
    // visitor count. Everything else executes per request.
    let payload: unknown
    let fetchedAt: string | null = null
    let stale = false

    // The cache is keyed on the declared inputs and nothing else, so an endpoint
    // whose answer depends on WHO asked must never touch it: Alice's `mine` rows
    // would be handed to Bob, who passed the same tier gate. validateApiSpec
    // refuses to publish that combination, and this is the second half of the
    // same refusal — a row written by an older build cannot leak either.
    const perCaller = isCallerDependent(endpoint.steps)
    if (method === 'GET' && endpoint.ttlSeconds > 0 && !perCaller) {
      const served = await serveCached(db, endpoint, key, now, () =>
        executeSteps(endpoint.steps, ctx, deps, endpoint.respond ?? undefined))
      payload = served.payload
      fetchedAt = served.fetchedAt
      stale = served.stale
      cacheState = served.stale ? 'stale' : served.fetchedAt && Date.parse(served.fetchedAt) < now ? 'hit' : 'miss'
    } else {
      payload = await executeSteps(endpoint.steps, ctx, deps, endpoint.respond ?? undefined)
      fetchedAt = new Date(now).toISOString()
    }

    // Sized before it is sent — and before it is cached, which serveCached also
    // does, so an oversized payload never lands in a row either.
    const { json } = serializeResponse(payload)

    // ---- 10. Answer. ------------------------------------------------------
    const anonymousPublicRead = effectiveAuthTier === 'public' && method === 'GET' && !callerId
    if (effectiveAuthTier === 'public' && method === 'GET') {
      // Public data, readable from anywhere. Credentials are deliberately NOT
      // allowed, so a browser attaches no cookie and this response can never
      // depend on somebody's ambient session.
      setResponseHeader(event, 'access-control-allow-origin', '*')
      // Authorization and Cookie both change who `caller` is, and therefore what
      // a block-honouring endpoint returns. Without this a shared cache could
      // serve one viewer's answer to another.
      setResponseHeader(event, 'vary', 'origin, authorization, cookie')
    }
    setResponseHeader(
      event,
      'cache-control',
      anonymousPublicRead && endpoint.ttlSeconds > 0 && !perCaller
        ? `public, max-age=${endpoint.ttlSeconds}, stale-while-revalidate=${endpoint.ttlSeconds}`
        : 'private, no-store'
    )
    if (fetchedAt) setResponseHeader(event, 'x-nexow-fetched-at', fetchedAt)
    if (stale) setResponseHeader(event, 'x-nexow-stale', '1')
    setResponseHeader(event, 'content-type', 'application/json; charset=utf-8')

    // Best-effort: a counter must never cost the caller their response. Rides waitUntil so a
    // Worker does not cancel it the moment the response is sent.
    const hit = Promise.resolve(
      db.rpc('bump_widget_api_hit', { p_endpoint_id: endpoint.endpointId, p_param_key: key })
    ).catch(() => {})
    if (typeof event.waitUntil === 'function') event.waitUntil(hit)
    logRequest('ok', 200)

    return json
  } catch (err: unknown) {
    if (err instanceof Refusal) {
      logRequest('refused', err.statusCode, err.message)
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    if (err instanceof ApiRequestError || err instanceof ApiExecError || err instanceof ApiEvalError) {
      // These messages are written for the author of the endpoint and describe
      // the SPEC, never anyone's data — the same trade the codegen verifier
      // makes when it reports a lint failure.
      logRequest(err.statusCode >= 500 ? 'error' : 'refused', err.statusCode, err.message)
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    if (err && typeof err === 'object' && 'statusCode' in err) {
      const code = Number((err as { statusCode?: unknown }).statusCode) || 500
      logRequest(code >= 500 ? 'error' : 'refused', code, (err as { statusMessage?: string }).statusMessage ?? null)
      throw err
    }
    console.error('[nexow] widget api request failed', err)
    logRequest('error', 500, 'This endpoint could not answer')
    throw createError({ statusCode: 500, statusMessage: 'This endpoint could not answer' })
  }
})

/** The stricter of two tiers, in the ordering app/widgets/apiSpec.ts defines. */
function strictest(endpointAuth: string, minimum: string): string {
  const rank: Record<string, number> = { public: 0, user: 1, owner: 2 }
  // An unknown value ranks HIGHEST, so a row this build does not understand
  // fails shut rather than open.
  const a = rank[endpointAuth] ?? 99
  const b = rank[minimum] ?? 99
  return a >= b ? endpointAuth : minimum
}

interface CachedServe {
  payload: unknown
  fetchedAt: string | null
  stale: boolean
}

/**
 * Serve a cacheable GET: cache hit, or take the lease and refresh.
 *
 * The same shape as the data-feed route, and for the same reason — exactly one
 * caller per ttl window reaches the venue, and everyone else serves the stale
 * row rather than piling onto the author's quota. A failure is cached briefly so
 * a broken upstream cannot become an amplifier, and a caller with a usable stale
 * payload still gets it: an outage should degrade, not blank out.
 */
async function serveCached(
  db: { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> },
  endpoint: ResolvedEndpoint,
  key: string,
  now: number,
  run: () => Promise<unknown>
): Promise<CachedServe> {
  const { data: cachedRow } = await db
    .from('widget_api_cache')
    .select('payload, error, fetched_at')
    .eq('endpoint_id', endpoint.endpointId)
    .eq('param_key', key)
    .maybeSingle()
  const cached = cachedRow as { payload: unknown; error: string | null; fetched_at: string | null } | null

  const ttl = endpoint.ttlSeconds
  const effectiveTtl = cached?.error ? Math.min(ttl, ERROR_TTL_SECONDS) : ttl
  const age = cached?.fetched_at
    ? Math.max(0, Math.floor((now - Date.parse(cached.fetched_at)) / 1000))
    : Number.POSITIVE_INFINITY
  const fresh = cached?.fetched_at != null && age < effectiveTtl

  const payload = cached?.payload ?? null
  let fetchedAt = cached?.fetched_at ?? null
  let stale = !!cached?.error

  if (!fresh) {
    const { data: claimed } = await db.rpc('take_widget_api_lease', {
      p_endpoint_id: endpoint.endpointId,
      p_param_key: key,
      p_ttl_seconds: effectiveTtl,
      p_lease_seconds: LEASE_SECONDS,
      p_max_rows: MAX_CACHE_ROWS_PER_ENDPOINT
    })
    if (claimed === true) {
      try {
        const result = await run()
        // Sized BEFORE it is written, so an oversized payload cannot land in a
        // row that the table's own constraint would then reject mid-request.
        serializeResponse(result)
        const stamp = new Date(now).toISOString()
        await db.from('widget_api_cache').upsert({
          endpoint_id: endpoint.endpointId,
          param_key: key,
          payload: result as never,
          error: null,
          fetched_at: stamp,
          refreshing_at: null
        }, { onConflict: 'endpoint_id,param_key' })
        return { payload: result, fetchedAt: stamp, stale: false }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'This endpoint failed'
        const stamp = new Date(now).toISOString()
        await db.from('widget_api_cache').upsert({
          endpoint_id: endpoint.endpointId,
          param_key: key,
          payload: (payload ?? null) as never,
          error: message,
          fetched_at: stamp,
          refreshing_at: null
        }, { onConflict: 'endpoint_id,param_key' })
        // No usable stale payload: the caller gets the real error.
        if (payload == null) throw err
        fetchedAt = stamp
        stale = true
      }
    }
  }

  if (payload == null) {
    // Never executed, and we did not win the lease: another request is filling
    // it. A 503 with a retry is honest; an empty 200 would look like real data.
    throw new Refusal(503, 'This data is not ready yet')
  }
  return { payload, fetchedAt, stale }
}
