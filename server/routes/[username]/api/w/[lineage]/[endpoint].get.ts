// GET /<username>/api/w/<lineage>/<endpoint> — a published widget data feed.
//
// The public face of profile data APIs: read-only, GET-only, serving data the
// author explicitly published from one of their keyed connections. An installed
// copy of the widget calls this when the viewer has no connection of their own,
// which is what makes a shared trading dashboard render for a stranger.
//
// It follows the four existing public-* routes (server/api/public-profile/… et al.)
// in every respect that matters: validate the path params with a strict regex
// before touching the database, resolve the username through `profiles`, and treat
// the explicit filter — not RLS — as the privacy boundary, because the service role
// bypasses RLS entirely.
//
// It differs in two ways, both deliberate:
//
//   • It lives in server/routes/, not server/api/, because /<username>/api/** is
//     the URL this feature is named after. That means server/middleware/0.guard.ts
//     never sees it (guardScope() only knows /api/ prefixes, and skips non-POST
//     anyway), so it carries its own rate limiter — the server/api/connections/
//     image.get.ts pattern, which documents the same gap.
//
//   • A refusal is 404, never 403. Whether a friends-only feed exists is itself
//     information about the author, so an unknown endpoint, a param outside the
//     published enum, and an audience the caller is not in are indistinguishable.

import { serverSupabaseServiceRole, serverSupabaseUser } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { authUserId } from '../../../../../utils/authUserId'
import { isServableUsername, normalizeUsername, SLUG_RE } from '../../../../../utils/profileNamespace'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../../../../utils/rateLimit'
import { readBoolEnv } from '../../../../../utils/runtimeEnv'
import { logWidgetActivity, trimActivityInput } from '../../../../../utils/widgetActivity'
import {
  FeedError,
  notFound,
  matchParams,
  openOwnerConnection,
  executeEndpoint,
  takeRefreshLease,
  ageSeconds,
  paramKey,
  ERROR_TTL_SECONDS,
  type EndpointRow,
  type FeedRow
} from '../../../../../utils/widgetDataFeed'

const LINEAGE_RE = /^[A-Za-z0-9_-]{1,64}$/

// Per-IP budget. This route is NOT covered by the shared guard (see the header),
// so it keeps its own — coarse, in-memory, per-isolate on Workers.
const RATE_LIMIT = 120
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  // ---- 1. Validate the path before any I/O. -------------------------------
  const username = normalizeUsername(getRouterParam(event, 'username'))
  const lineage = String(getRouterParam(event, 'lineage') ?? '').trim()
  const slug = String(getRouterParam(event, 'endpoint') ?? '').trim().toLowerCase()
  if (!isServableUsername(username)) throw notFound()
  if (!LINEAGE_RE.test(lineage) || !SLUG_RE.test(slug)) throw notFound()

  // ---- 2. Rate limit. ----------------------------------------------------
  const now = Date.now()
  if (rateStore.size > 10_000) pruneRateLimit(rateStore, now)
  const ip = getRequestIP(event, { xForwardedFor: readBoolEnv(event, 'NEXOW_TRUST_PROXY') }) || 'unknown'
  const rl = hitRateLimit(rateStore, ip, RATE_LIMIT, RATE_WINDOW_MS, now)
  setResponseHeader(event, 'x-ratelimit-limit', String(RATE_LIMIT))
  setResponseHeader(event, 'x-ratelimit-remaining', String(rl.remaining))
  if (!rl.allowed) {
    setResponseHeader(event, 'retry-after', rl.retryAfter)
    throw createError({ statusCode: 429, statusMessage: 'Too many requests' })
  }

  const supabase = serverSupabaseServiceRole<Database>(event)
  const db = supabase as unknown as {
    from: (t: string) => any
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
  }

  // The request in the widget's Stats tab, filed under the feed's owner, once the endpoint is
  // known (an earlier 404 has no owner to file it under).
  let ownerId: string | null = null
  let logged = false
  let viewer: string | null = null
  let cacheState: 'hit' | 'stale' | 'miss' = 'miss'
  const logRequest = (status: 'ok' | 'error' | 'refused', httpStatus: number, summary: string | null = null) => {
    if (!ownerId || logged) return
    logged = true
    logWidgetActivity({
      userId: ownerId,
      lineageId: lineage,
      category: 'api',
      kind: 'feed',
      name: slug,
      status,
      httpStatus,
      durationMs: Date.now() - now,
      caller: viewer ? { id: viewer } : null,
      summary,
      details: { method: 'GET', cache: cacheState, query: trimActivityInput(getQuery(event), 1024) }
    }, { event })
  }

  try {
    // ---- 3. Resolve owner, feed and endpoint. ----------------------------
    const { data: profile } = await db.from('profiles').select('id').eq('username', username).maybeSingle()
    if (!profile) throw notFound()

    const { data: feedRow } = await db
      .from('widget_data_feeds')
      .select('lineage_id, owner_id, enabled, audience, audience_tag, ttl_seconds')
      .eq('lineage_id', lineage)
      .eq('owner_id', profile.id)
      .maybeSingle()
    const feed = feedRow as FeedRow | null
    if (!feed || !feed.enabled) throw notFound()

    // ---- 4. Audience gate. ------------------------------------------------
    // 'everyone' stays fully anonymous. Anything else needs a signed-in session,
    // re-checked server-side per request against the author's live social graph —
    // a viewer who was unfriended stops reading immediately.
    let viewerId: string | null = null
    if (feed.audience !== 'everyone') {
      const user = await serverSupabaseUser(event).catch(() => null)
      if (!user) throw notFound()
      viewerId = authUserId(user)
    }
    const { data: allowed, error: gateError } = await db.rpc('can_read_widget_feed_public', {
      p_lineage: lineage,
      p_viewer: viewerId
    })
    if (gateError || allowed !== true) throw notFound()

    const { data: endpointRow } = await db
      .from('widget_data_endpoints')
      .select('id, slug, method, venue_id, connection_id, param_enum, opaque')
      .eq('lineage_id', lineage)
      .eq('slug', slug)
      .maybeSingle()
    const endpoint = endpointRow as EndpointRow | null
    if (!endpoint) throw notFound()
    ownerId = feed.owner_id
    viewer = viewerId

    // ---- 5. Match the request against the frozen enum. -------------------
    // Before any credential is touched. A param the author did not publish, or a
    // value outside its enum, ends here.
    const scalars = matchParams(endpoint, getQuery(event) as Record<string, unknown>)
    const key = paramKey(scalars)

    // ---- 6. Serve from cache, or take the lease and refresh. -------------
    const { data: cachedRow } = await db
      .from('widget_data_cache')
      .select('payload, error, fetched_at')
      .eq('endpoint_id', endpoint.id)
      .eq('param_key', key)
      .maybeSingle()
    const cached = cachedRow as { payload: unknown; error: string | null; fetched_at: string | null } | null

    const ttl = feed.ttl_seconds
    const age = ageSeconds(cached?.fetched_at ?? null, now)
    const effectiveTtl = cached?.error ? Math.min(ttl, ERROR_TTL_SECONDS) : ttl
    const fresh = cached?.fetched_at != null && age < effectiveTtl

    let payload: unknown = cached?.payload ?? null
    let servedError: string | null = cached?.error ?? null
    let fetchedAt: string | null = cached?.fetched_at ?? null
    let servedAge = age
    cacheState = fresh ? (cached?.error ? 'stale' : 'hit') : 'miss'

    if (!fresh && (await takeRefreshLease(supabase, endpoint.id, key, effectiveTtl))) {
      try {
        const conn = await openOwnerConnection(supabase, feed.owner_id, endpoint.connection_id, event)
        const result = await executeEndpoint(endpoint, scalars, conn)
        const stamp = new Date().toISOString()
        await db.from('widget_data_cache').upsert({
          endpoint_id: endpoint.id,
          param_key: key,
          payload: result as never,
          error: null,
          fetched_at: stamp,
          refreshing_at: null
        }, { onConflict: 'endpoint_id,param_key' })
        payload = result
        servedError = null
        fetchedAt = stamp
        servedAge = 0
      } catch (err: unknown) {
        // Cache the failure briefly and release the lease. A caller with a usable
        // stale payload still gets it — an outage should degrade, not blank out.
        const message = err instanceof FeedError ? err.message : 'Upstream request failed'
        const stamp = new Date().toISOString()
        await db.from('widget_data_cache').upsert({
          endpoint_id: endpoint.id,
          param_key: key,
          payload: (payload ?? null) as never,
          error: message,
          fetched_at: stamp,
          refreshing_at: null
        }, { onConflict: 'endpoint_id,param_key' })
        if (payload == null) {
          throw err instanceof FeedError ? err : new FeedError(502, message)
        }
        servedError = message
        fetchedAt = stamp
        servedAge = 0
      }
    }

    if (payload == null) {
      // Never fetched and we did not win the lease: another request is filling it.
      throw new FeedError(503, 'This data is not ready yet')
    }

    // ---- 7. Answer. -------------------------------------------------------
    // A public feed is edge-cacheable for whatever is left of its ttl, which is
    // what keeps Cloudflare absorbing repeat traffic. An audience-scoped one is
    // per-viewer by definition and must never be stored by a shared cache.
    const remaining = Math.max(0, effectiveTtl - servedAge)
    setResponseHeader(
      event,
      'cache-control',
      feed.audience === 'everyone'
        ? `public, max-age=${remaining}, stale-while-revalidate=${effectiveTtl}`
        : 'private, no-store'
    )
    if (fetchedAt) setResponseHeader(event, 'x-nexow-fetched-at', fetchedAt)
    if (servedError) setResponseHeader(event, 'x-nexow-stale', '1')

    // Best-effort: a counter must never cost the caller their response. Rides waitUntil so a
    // Worker does not cancel it the moment the response is sent.
    const hit = Promise.resolve(
      db.rpc('bump_widget_data_hit', { p_endpoint_id: endpoint.id, p_param_key: key })
    ).catch(() => {})
    if (typeof event.waitUntil === 'function') event.waitUntil(hit)
    if (servedError) cacheState = 'stale'
    logRequest('ok', 200)

    return { data: payload, fetchedAt, stale: !!servedError }
  } catch (err: unknown) {
    if (err instanceof FeedError) {
      logRequest(err.statusCode >= 500 ? 'error' : 'refused', err.statusCode, err.message)
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    if (err && typeof err === 'object' && 'statusCode' in err) {
      const code = Number((err as { statusCode?: unknown }).statusCode) || 500
      logRequest(code >= 500 ? 'error' : 'refused', code, (err as { statusMessage?: string }).statusMessage ?? null)
      throw err
    }
    console.error('[nexow] widget data feed failed', err)
    logRequest('error', 500, 'Could not load this data')
    throw createError({ statusCode: 500, statusMessage: 'Could not load this data' })
  }
})
