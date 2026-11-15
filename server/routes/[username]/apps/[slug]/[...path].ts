// GET|POST /<username>/apps/<slug>/<route>
//
// A deployed widget app's public API: the `api` routes its manifest declares,
// served by the deployer's backend. The general form of the widget-API route next
// door (server/routes/[username]/api/widgets/…), and it keeps every rule that
// route paid for — read its header; the short version:
//
//   • It lives in server/routes/, so server/middleware/0.guard.ts NEVER SEES IT.
//     Body cap, per-IP limiter and method handling are all done here.
//   • A REFUSAL IS 404, NEVER 403. An unknown user, slug or route, a wrong verb,
//     a tier the caller is not in — all indistinguishable. The exceptions are a
//     401 when a tier needs a caller and there is none, and a 429.
//   • CORS `*` only for a public GET, never with credentials; `cache-control`
//     only for an ANONYMOUS public GET with a ttl — a caller-dependent answer is
//     never shared.
//
// What is different: the "steps" are the author's own code in a user Worker, so
// the per-invocation cost is bounded by the deployment's plan limits (handed to
// the dispatcher by invokeDeployment) and by the shared budgets below, and the
// author's data never passes through here unmediated — the envelope's `result`
// is what the backend chose to answer.

import { serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import type { Database } from '~/types/database.types'
import type { ApiRouteSpec } from '~/widgets/apps/manifest'
import { authUserId } from '../../../../utils/authUserId'
import { isServableUsername, normalizeUsername, isSlug } from '../../../../utils/profileNamespace'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../../../utils/rateLimit'
import { hitSharedRateLimit, RATE_BUCKET } from '../../../../utils/sharedRateLimit'
import { readBoolEnv } from '../../../../utils/runtimeEnv'
import { clientIp } from '../../../../utils/deviceGeo'
import { findBlockingRule } from '../../../../utils/ipBlocks'
import { cachedIpBlocks } from '../../../../utils/ipBlockCache'
import { ApiRequestError, classifyBearer, hashApiToken } from '../../../../utils/widgetApi/request'
import { appAuthSatisfied, appRoleOf, appUsernameOf } from '../../../../utils/widgetApps/appRoutes'
import {
  appRpc,
  invokeDeployment,
  loadDeployment,
  recordRun,
  runStatusOf,
  type DeploymentRow
} from '../../../../utils/widgetApps/deployments'
import { bumpAppUsage } from '../../../../utils/widgetApps/usage'
import { activityInvocationDetails, logWidgetActivity, trimActivityInput, type WidgetActivityInput } from '../../../../utils/widgetActivity'

const READ_LIMIT = 240
const WRITE_LIMIT = 30
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

/** Cluster-wide: POSTs per caller, and invocations per deployment. */
const SHARED_CALLER_LIMIT = 120
const SHARED_DEPLOYMENT_LIMIT = 600
const SHARED_WINDOW_MS = 3_600_000
const sharedFallback = new Map<string, RateLimitState>()

const MAX_BODY_BYTES = 32 * 1024
/** A backend answer larger than this is an author bug, not a response. */
const MAX_RESULT_CHARS = 512 * 1024

/** In-process response cache for anonymous public GETs with a ttl, keyed on
 *  deployment + route + query. Per isolate (Workers keep one per colo), bounded
 *  so a free-text query cannot make it grow without limit. */
const CACHE_MAX = 500
const responseCache = new Map<string, { body: string; status: number; expiresAt: number }>()

class Refusal extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message)
    this.name = 'Refusal'
  }
}
const notFound = () => new Refusal(404, 'Not found')

function cacheKey(deploymentId: string, route: string, query: Record<string, unknown>): string {
  const sorted = Object.keys(query).sort().map((k) => `${k}=${String(query[k])}`).join('&')
  return `${deploymentId}:${route}?${sorted}`
}

function cacheGet(key: string, now: number) {
  const hit = responseCache.get(key)
  if (!hit) return null
  if (hit.expiresAt <= now) {
    responseCache.delete(key)
    return null
  }
  // Refresh recency: a Map iterates in insertion order, so re-inserting makes the
  // eviction below least-recently-used rather than first-inserted.
  responseCache.delete(key)
  responseCache.set(key, hit)
  return hit
}

function cacheSet(key: string, entry: { body: string; status: number; expiresAt: number }) {
  if (responseCache.size >= CACHE_MAX) {
    const oldest = responseCache.keys().next().value
    if (oldest !== undefined) responseCache.delete(oldest)
  }
  responseCache.set(key, entry)
}

export function __resetAppResponseCache(): void {
  responseCache.clear()
}

export default defineEventHandler(async (event) => {
  const method = (event.method || 'GET').toUpperCase()

  // ---- 0. CORS preflight, without an existence leak. --------------------------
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

  // ---- 1. Validate the path before any I/O. -----------------------------------
  const username = normalizeUsername(getRouterParam(event, 'username'))
  const slug = String(getRouterParam(event, 'slug') ?? '').trim().toLowerCase()
  const rawPath = String(getRouterParam(event, 'path') ?? '')
  const segments = rawPath.split('/').filter(Boolean)
  const routeName = (segments[0] ?? '').trim().toLowerCase()
  if (!isServableUsername(username)) throw notFound()
  // One segment: a route name. Anything deeper is not an address this namespace
  // has, and saying so would only confirm the prefix exists.
  if (!isSlug(slug) || !isSlug(routeName) || segments.length !== 1) throw notFound()

  // ---- 2. Per-IP rate limit. ----------------------------------------------------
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

  // ---- 3. Body before any lookup. ----------------------------------------------
  let body: unknown = null
  if (method === 'POST') {
    const declared = Number(getRequestHeader(event, 'content-length') ?? '0')
    if (declared > MAX_BODY_BYTES) throw createError({ statusCode: 413, statusMessage: 'That request body is too large' })
    const raw = await readRawBody(event, 'utf8').catch(() => '')
    if (raw && raw.length > MAX_BODY_BYTES) throw createError({ statusCode: 413, statusMessage: 'That request body is too large' })
    if (raw) {
      try {
        body = JSON.parse(raw)
      } catch {
        throw createError({ statusCode: 400, statusMessage: 'The request body must be JSON' })
      }
    }
  }

  const supabase = serverSupabaseServiceRole<Database>(event)

  // The request in the widget's Stats tab, filed under the deployer. Only once the route is
  // known: an earlier 404 has no owner, and logging it would not change what the caller sees.
  let resolved: DeploymentRow | null = null
  let logged = false
  let who: { id?: string | null; username?: string | null; role?: string | null } | null = null
  const logRequest = (status: 'ok' | 'error' | 'timeout' | 'refused', httpStatus: number, extra: Partial<WidgetActivityInput> = {}) => {
    if (!resolved || logged) return
    logged = true
    logWidgetActivity({
      userId: resolved.deployer_id,
      widgetId: resolved.widget_id,
      lineageId: resolved.lineage_id,
      deploymentId: resolved.id,
      category: 'api',
      kind: 'app-route',
      name: routeName,
      status,
      httpStatus,
      durationMs: Date.now() - now,
      caller: who,
      ...extra,
      details: {
        method,
        ...(method === 'GET' ? { query: trimActivityInput(getQuery(event), 1024) } : { body: trimActivityInput(body) }),
        ...(extra.details ?? {})
      }
    }, { event })
  }

  try {
    // ---- 4. Resolve: username + slug → the canonical ACTIVE deployment. ----------
    const { data: resolvedId } = await appRpc(supabase, 'resolve_widget_app', { p_username: username, p_slug: slug })
    if (typeof resolvedId !== 'string' || !resolvedId) throw notFound()
    const deployment: DeploymentRow | null = await loadDeployment(supabase, resolvedId)
    if (!deployment || deployment.status !== 'active') throw notFound()
    const route: ApiRouteSpec | undefined = deployment.manifest.api?.[routeName]
    if (!route) throw notFound()
    // A wrong verb is a 404, not a 405: "wrong method" confirms the route exists.
    if (route.method !== method) throw notFound()
    resolved = deployment

    // ---- 5. Who is asking. ------------------------------------------------------
    let bearer
    try {
      bearer = classifyBearer(getRequestHeader(event, 'authorization'))
    } catch (err) {
      if (err instanceof ApiRequestError) throw new Refusal(err.statusCode, err.message)
      throw err
    }
    let callerId: string | null = null
    let callerUsername: string | null = null
    if (bearer.kind === 'token') {
      const { data: token } = await appRpc(supabase, 'resolve_widget_api_token', {
        p_hash: hashApiToken(bearer.token),
        p_lineage: deployment.lineage_id
      })
      const row = token as { ownerId: string; username: string | null } | null
      if (!row) throw new Refusal(401, 'That API token is not valid')
      callerId = row.ownerId
      callerUsername = row.username
    } else if (bearer.kind === 'jwt' || getRequestHeader(event, 'cookie')) {
      const user = await serverSupabaseUser(event).catch(() => null)
      if (user) callerId = authUserId(user)
    }

    // ---- 6. The tier gate — before anything runs. --------------------------------
    if (route.auth !== 'public' && !callerId) {
      throw new Refusal(401, 'Sign in or send an API token to call this route')
    }
    const role = await appRoleOf(supabase, deployment.id, callerId)
    who = callerId ? { id: callerId, username: callerUsername, role } : { role }
    if (!appAuthSatisfied(route.auth, role)) throw notFound()

    // ---- 6b. The account-level deny list (the ipblock middleware never sees
    //          server/routes). Identified callers only; fails open like it does. --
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
      }
    }

    // ---- 7. Cache (anonymous public GET with a ttl only). --------------------------
    const query = getQuery(event) as Record<string, unknown>
    const anonymousPublicRead = route.auth === 'public' && method === 'GET' && !callerId
    const ttl = route.ttlSeconds ?? 0
    const cacheable = anonymousPublicRead && ttl > 0
    const key = cacheable ? cacheKey(deployment.id, routeName, query) : null
    const publicGet = route.auth === 'public' && method === 'GET'

    const answer = (status: number, json: string) => {
      if (publicGet) {
        setResponseHeader(event, 'access-control-allow-origin', '*')
        setResponseHeader(event, 'vary', 'origin, authorization, cookie')
      }
      setResponseHeader(event, 'cache-control', cacheable ? `public, max-age=${ttl}` : 'private, no-store')
      setResponseHeader(event, 'content-type', 'application/json; charset=utf-8')
      setResponseStatus(event, status)
      return json
    }

    if (key) {
      const hit = cacheGet(key, now)
      if (hit) {
        setResponseHeader(event, 'x-nexow-cache', 'hit')
        logRequest(hit.status < 400 ? 'ok' : 'error', hit.status, { details: { cache: 'hit' } })
        return answer(hit.status, hit.body)
      }
    }

    // ---- 8. Budgets that are the control, not a flood guard. ----------------------
    if (method === 'POST') {
      const budget = await hitSharedRateLimit(
        supabase, RATE_BUCKET.widgetAppCall, `caller:${callerId ?? `ip:${ip}`}`,
        SHARED_CALLER_LIMIT, SHARED_WINDOW_MS, sharedFallback, now
      )
      if (!budget.allowed) {
        setResponseHeader(event, 'retry-after', budget.retryAfter)
        throw new Refusal(429, 'You have called widget apps too many times — try later')
      }
    }
    const perDeployment = await hitSharedRateLimit(
      supabase, RATE_BUCKET.widgetAppCall, `deployment:${deployment.id}`,
      SHARED_DEPLOYMENT_LIMIT, SHARED_WINDOW_MS, sharedFallback, now
    )
    if (!perDeployment.allowed) {
      setResponseHeader(event, 'retry-after', perDeployment.retryAfter)
      throw new Refusal(429, 'This app is busy — try later')
    }

    // ---- 9. Invoke. ---------------------------------------------------------------
    // Down here, not where the session resolved: only a request that will really run
    // pays for this read. A token already carries the name; an anonymous call has none.
    if (callerId && callerUsername === null) callerUsername = await appUsernameOf(supabase, callerId)
    const caller = callerId ? { id: callerId, username: callerUsername, role } : null
    if (caller) who = caller
    const startedAt = new Date(now).toISOString()
    const { envelope, durationMs, token } = await invokeDeployment({
      supabase,
      env: (event.context as { cloudflare?: { env?: Record<string, unknown> } }).cloudflare?.env ?? null,
      deployment,
      kind: 'api',
      name: routeName,
      trigger: 'api',
      caller: { id: callerId, username: callerUsername, role },
      call: { method, route: routeName, query, body, caller },
      input: method === 'POST' ? body : query
    })
    void bumpAppUsage(supabase, deployment.id, 'api', envelope)

    const status = envelope.status ?? (envelope.ok ? 200 : 500)
    const invocation = {
      invocationId: token.j,
      waCalls: envelope.usage.waCalls,
      summary: envelope.ok ? null : envelope.error?.message ?? 'error',
      details: {
        ...activityInvocationDetails(null, envelope),
        ...(key ? { cache: 'miss' } : {})
      }
    }
    let json: string
    if (envelope.ok) {
      json = JSON.stringify(envelope.result ?? null)
      if (json.length > MAX_RESULT_CHARS) {
        json = JSON.stringify({ error: 'This route answered with too much data' })
        logRequest('error', 500, { ...invocation, summary: 'answered with too much data' })
        return answer(500, json)
      }
      logRequest(status < 400 ? 'ok' : 'error', status, invocation)
    } else {
      logRequest(runStatusOf(envelope), status, invocation)
      json = JSON.stringify({ error: envelope.error?.message ?? 'This route failed' })
      // Errors are the runs worth keeping: they are what the author's Logs tab
      // shows. Successful api calls are not persisted (one row per click would
      // drown the timeline).
      await recordRun(supabase, {
        id: token.j,
        deployment_id: deployment.id,
        deployer_id: deployment.deployer_id,
        trigger: 'api',
        name: routeName,
        status: runStatusOf(envelope),
        started_at: startedAt,
        finished_at: new Date().toISOString(),
        duration_ms: durationMs,
        wa_calls: envelope.usage.waCalls,
        logs: envelope.logs,
        error: envelope.error?.message ?? 'error',
        caller_id: callerId
      })
    }
    // Only a successful answer is cached: a broken route must not become an
    // amplifier, and must not outlive its outage.
    if (key && envelope.ok) cacheSet(key, { body: json, status, expiresAt: now + ttl * 1000 })
    return answer(status, json)
  } catch (err: unknown) {
    if (err instanceof Refusal) {
      logRequest('refused', err.statusCode, { summary: err.message })
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    if (err && typeof err === 'object' && 'statusCode' in err) {
      const code = Number((err as { statusCode?: unknown }).statusCode) || 500
      logRequest(code >= 500 ? 'error' : 'refused', code, { summary: (err as { statusMessage?: string }).statusMessage ?? null })
      throw err
    }
    console.error('[nexow] widget app request failed', err)
    logRequest('error', 500, { summary: 'This route could not answer' })
    throw createError({ statusCode: 500, statusMessage: 'This route could not answer' })
  }
})
