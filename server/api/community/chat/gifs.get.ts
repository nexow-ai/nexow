// GIF/sticker search proxy for the Community Chat tab: forwards to Tenor with
// a platform-held key appended server-side, so the key never reaches the
// browser. See ../../../utils/tenorAccess for the SSRF/quota reasoning (fixed
// upstream host + platform key ⇒ not an SSRF boundary, a cost/quota one).
import { serverSupabaseUser } from '#supabase/server'
import {
  TenorError,
  buildTenorFeaturedUrl,
  buildTenorSearchUrl,
  parseTenorQuery,
  tenorProviderConfig,
  toTenorSearchResponse
} from '../../../utils/tenorAccess'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../../utils/rateLimit'
import { readBoolEnv } from '../../../utils/runtimeEnv'

const RATE_LIMIT = 30
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to search GIFs' })

  let query
  try {
    query = parseTenorQuery(getQuery(event))
  } catch (err) {
    if (err instanceof TenorError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }

  const { apiKey } = tenorProviderConfig(event)
  if (!apiKey) {
    throw createError({ statusCode: 503, statusMessage: 'GIF search is not configured on this deployment' })
  }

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

  const upstreamUrl = query.q ? buildTenorSearchUrl(query, apiKey) : buildTenorFeaturedUrl(query, apiKey)
  let upstream: Response
  try {
    upstream = await fetch(upstreamUrl)
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'The GIF provider did not respond' })
  }
  if (!upstream.ok) {
    throw createError({ statusCode: 502, statusMessage: 'The GIF provider returned an error' })
  }
  const contentType = (upstream.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw createError({ statusCode: 502, statusMessage: 'The GIF provider did not return JSON' })
  }

  const payload = await upstream.json()
  setResponseHeader(event, 'cache-control', 'public, max-age=120')
  return toTenorSearchResponse(payload)
})
