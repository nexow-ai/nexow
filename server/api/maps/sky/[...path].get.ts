// The HiPS sky-survey proxy behind ctx.map.skyUrl(): deep-sky imagery (DSS, 2MASS,
// AllWISE, Mellinger) served under OUR origin so the sandbox CSP allows it. See
// ../../../utils/skyTileAccess for why this is a path passthrough rather than a
// query-param route like the Earth tile proxy.
//
// Keyless — CDS serves these publicly, so unlike /api/maps/tile there is no platform
// key, no session and no billing involved. What still applies is the same pair of
// mitigations: a per-IP rate limit (GET bypasses server/middleware/0.guard.ts, which
// only guards POSTs) and an edge cache, since a survey tile is byte-identical for
// every viewer forever and this is someone else's donated infrastructure — a widget
// panning the sky fires hundreds of tile requests.

import { MapTileError } from '../../../utils/mapTileAccess'
import { buildSkyUpstreamUrl, parseSkyPath } from '../../../utils/skyTileAccess'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../../utils/rateLimit'
import { readBoolEnv } from '../../../utils/runtimeEnv'

// Matched to the Earth tile route: panning a sky map is just as tile-hungry.
const RATE_LIMIT = 1200
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

const SKY_CACHE_CONTROL = 'public, max-age=86400, immutable'

function edgeCache(): Cache | null {
  return typeof caches !== 'undefined' ? (caches as unknown as { default: Cache }).default : null
}

export default defineEventHandler(async (event) => {
  let req
  try {
    const raw = getRouterParam(event, 'path') || ''
    req = parseSkyPath(raw.split('/').filter(Boolean))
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
    upstream = await fetch(buildSkyUpstreamUrl(req))
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'The sky survey provider did not respond' })
  }
  if (!upstream.ok) {
    // A 404 is NORMAL here, not a failure: HiPS surveys are sparse, so a client asks
    // for tiles that simply do not exist wherever the survey has no coverage. Pass it
    // through as-is so the client renders a gap instead of treating it as an outage.
    throw createError({
      statusCode: upstream.status === 404 ? 404 : 502,
      statusMessage: upstream.status === 404 ? 'No survey data at this position' : 'The sky survey provider returned an error'
    })
  }

  // `properties` is text, `Moc.fits` is application/fits, tiles are JPEG — pass the
  // upstream type through rather than asserting image/*, since a HiPS client needs
  // all three and would break on a forced content type.
  const contentType = upstream.headers.get('content-type') || 'application/octet-stream'
  const body = await upstream.arrayBuffer()
  const response = new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'cache-control': SKY_CACHE_CONTROL,
      // Required, not optional: a sky client uploads these tiles as WebGL textures,
      // and the sandbox iframe is opaque-origin, so without this every texture read
      // taints the canvas and the render fails.
      'access-control-allow-origin': '*'
    }
  })
  if (cache) event.waitUntil?.(cache.put(cacheKey, response.clone()))
  return response
})
