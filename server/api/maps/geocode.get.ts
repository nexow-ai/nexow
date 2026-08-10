// The geocoding proxy behind ctx.map.geocode() / ctx.map.reverseGeocode(): turn a
// place name or address into precise coordinates (and back), with the platform-held
// Google key attached server-side. See ../../utils/mapPlacesAccess.
//
// WHY THIS EXISTS: without it, a widget plotting named locations had exactly two
// options — recall coordinates from the model's own memory (confidently wrong, and
// wrong in a way nothing downstream can detect: a pin lands in the sea and the map
// still looks fine), or spend a keyless geocoder's strict 1-request-per-second
// budget. Neither survives "be more precise with the location". This route makes a
// street address resolvable to rooftop precision, and reports which precision it got
// (see normalizeGeocodeResponse) so a widget can tell an exact address from a
// country-sized approximation instead of plotting both identically.
//
// Same posture as tile.get.ts / streetview.get.ts: fixed upstream, so not an SSRF
// boundary; the guards are for cost/quota on a metered API.

import { MapTileError, mapTileProviderConfig } from '../../utils/mapTileAccess'
import { buildGeocodeUrl, normalizeGeocodeResponse, parseGeocodeQuery } from '../../utils/mapPlacesAccess'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../utils/rateLimit'
import { readBoolEnv } from '../../utils/runtimeEnv'

const RATE_LIMIT = 240
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

// Addresses do not move. A long cache is both a large cost saving (a widget
// re-resolving the same 40 place names on every render would otherwise bill 40
// lookups per mount) and a latency win.
const GEOCODE_CACHE_CONTROL = 'public, max-age=86400'

function edgeCache(): Cache | null {
  return typeof caches !== 'undefined' ? (caches as unknown as { default: Cache }).default : null
}

export default defineEventHandler(async (event) => {
  const { apiKey } = mapTileProviderConfig(event)
  let upstreamUrl: string
  try {
    if (!apiKey) throw new MapTileError('Maps are not configured on this deployment', 503)
    upstreamUrl = buildGeocodeUrl(parseGeocodeQuery(getQuery(event)), apiKey)
  } catch (err) {
    if (err instanceof MapTileError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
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

  const cache = edgeCache()
  const cacheKey = new Request(getRequestURL(event).toString())
  if (cache) {
    const hit = await cache.match(cacheKey)
    if (hit) return hit
  }

  let upstream: Response
  try {
    upstream = await fetch(upstreamUrl)
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'The geocoder did not respond' })
  }
  if (!upstream.ok) {
    throw createError({ statusCode: 502, statusMessage: 'The geocoder returned an error' })
  }

  let results
  try {
    results = normalizeGeocodeResponse(await upstream.json())
  } catch (err) {
    if (err instanceof MapTileError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw createError({ statusCode: 502, statusMessage: 'The geocoder returned an unreadable response' })
  }

  const response = new Response(JSON.stringify({ results }), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': GEOCODE_CACHE_CONTROL,
      'access-control-allow-origin': '*'
    }
  })
  if (cache) event.waitUntil?.(cache.put(cacheKey, response.clone()))
  return response
})
