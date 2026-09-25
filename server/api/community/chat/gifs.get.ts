// GIF/sticker/meme search proxy for the shared emoji picker: forwards to KLIPY
// with a platform-held key appended server-side, so the key never reaches the
// browser. See ../../../utils/klipyAccess for the quota reasoning (fixed
// upstream host + platform key ⇒ not an SSRF boundary, a cost/quota one).
//
// The browser signs in with its cookie; the mobile app sends a Bearer token
// (see ../../../utils/requestUser). Both pick from the same catalogue, so a
// sticker sent from the phone is the same URL the web would have sent.
import {
  KlipyError,
  buildKlipyFeaturedUrl,
  buildKlipySearchUrl,
  parseKlipyQuery,
  klipyProviderConfig,
  toKlipySearchResponse
} from '../../../utils/klipyAccess'
import { requestUserId } from '../../../utils/requestUser'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../../utils/rateLimit'
import { readBoolEnv } from '../../../utils/runtimeEnv'

const RATE_LIMIT = 30
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to search GIFs' })

  let query
  try {
    query = parseKlipyQuery(getQuery(event))
  } catch (err) {
    if (err instanceof KlipyError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }

  const { apiKey } = klipyProviderConfig(event)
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

  const upstreamUrl = query.q ? buildKlipySearchUrl(query, apiKey) : buildKlipyFeaturedUrl(query, apiKey)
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
  return toKlipySearchResponse(payload)
})
