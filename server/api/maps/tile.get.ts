// The map tile proxy behind ctx.map.tileUrl(): serves raster tiles for a widget's
// own Leaflet map, with a platform-held provider key attached server-side so it
// never reaches the browser. See ../../utils/mapTileAccess.
//
// Unlike every OTHER widget proxy (image/video/customApi), the upstream host here
// is NEVER attacker-chosen — it's a fixed provider template plus our key — so this
// is not an SSRF boundary. The risk is cost/quota exhaustion instead: Google's Map
// Tiles API bills per request, and a single pan/zoom on one widget fires dozens of
// tile requests. Two mitigations, both required:
//   1. A generous but real per-IP rate limit (GET bypasses server/middleware/0.guard.ts,
//      which only guards POSTs — same reason image.get.ts/video.get.ts keep their own).
//   2. An edge cache keyed by (style,z,x,y) — tiles are byte-identical for every user
//      who ever views that map area, so a warm cache serves almost every request
//      without ever reaching the rate limiter's window, let alone Google. Only
//      available on the real Cloudflare Workers runtime (the `caches` global is
//      absent in dev/test) — guarded so this degrades to "no edge cache" there,
//      never a crash.

import {
  LABELS_MAP_STYLE,
  MapTileError,
  buildCelestialTileUrl,
  buildGibsTileUrl,
  buildImageryFallbackTileUrl,
  buildLabelsTileUrl,
  buildMapTileUpstreamUrl,
  googleImageryLive,
  isCelestialStyle,
  isGibsStyle,
  isImageryStyle,
  isKeylessStyle,
  isGoogleImageryBlocked,
  mapTileProviderConfig,
  markGoogleImageryBlocked,
  parseTileCoords,
  resolveMapSession,
  resolveUpstreamStyle
} from '../../utils/mapTileAccess'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../utils/rateLimit'
import { readBoolEnv } from '../../utils/runtimeEnv'

const RATE_LIMIT = 1200
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

const TILE_CACHE_CONTROL = 'public, max-age=86400, immutable'

// Same reasoning as image.get.ts / video.get.ts: a tile displayed as a plain <img>
// never needed CORS, but anything that reads its pixels does — the widget iframe's
// origin is opaque, so our own tiles are cross-origin for canvas-tainting purposes.
// This is what lets a widget drape tiles onto a WebGL globe / three.js texture, or
// composite them onto a canvas, instead of only showing them in a Leaflet <img>.
const TILE_CORS_ORIGIN = '*'

/** The Workers Cache API binding, when running on the real Cloudflare runtime.
 *  `caches` is not defined under Nitro's dev/test presets, so this degrades to "no
 *  edge cache" everywhere else rather than throwing. */
function edgeCache(): Cache | null {
  return typeof caches !== 'undefined' ? (caches as unknown as { default: Cache }).default : null
}

export default defineEventHandler(async (event) => {
  let coords
  try {
    coords = parseTileCoords(getQuery(event))
  } catch (err) {
    if (err instanceof MapTileError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw err
  }

  // Moon/Mars (NASA Trek) and the Earth-observation layers (NASA GIBS) are KEYLESS, so
  // they must not be gated on the Google key — they are the part of ctx.map that works
  // on a deployment with no Maps billing at all.
  //
  // The imagery styles and the labels overlay join them in NOT being gated, for a
  // different reason: both have a keyless provider to fall back to, so a missing or
  // refused key costs them picture quality, never the picture. 503-ing them here
  // would hand the widget a blank rectangle in exactly the case this fallback exists
  // to survive.
  const keyless = isKeylessStyle(coords.style)
  const imagery = isImageryStyle(coords.style)
  const labels = coords.style === LABELS_MAP_STYLE
  const { apiKey } = keyless ? { apiKey: '' } : mapTileProviderConfig(event)
  if (!keyless && !imagery && !labels && !apiKey) {
    throw createError({ statusCode: 503, statusMessage: 'Maps are not configured on this deployment' })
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
  // Cache key is the tile's own coordinates + style, NOT the request as received —
  // query param order/casing shouldn't fragment the cache. getRequestURL already
  // reflects the normalized, validated query this handler is about to serve.
  const cacheKey = new Request(getRequestURL(event).toString())
  if (cache) {
    const hit = await cache.match(cacheKey)
    if (hit) return hit
  }

  // The NASA services serve plain WMTS tiles with no session handshake; Google needs one.
  let upstreamUrl: string
  if (isGibsStyle(coords.style)) {
    upstreamUrl = buildGibsTileUrl(coords)
  } else if (isCelestialStyle(coords.style)) {
    upstreamUrl = buildCelestialTileUrl(coords)
  } else {
    let session: string
    try {
      session = await resolveMapSession(resolveUpstreamStyle(coords.style, coords.dark), apiKey, coords.scale)
    } catch (err) {
      if (err instanceof MapTileError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
      throw createError({ statusCode: 502, statusMessage: 'The map tile provider did not respond' })
    }
    upstreamUrl = buildMapTileUpstreamUrl(coords, apiKey, session)
  }

  let upstream: Response
  try {
    upstream = await fetch(upstreamUrl)
  } catch {
    throw createError({ statusCode: 502, statusMessage: 'The map tile provider did not respond' })
  }
  if (!upstream.ok) {
    // A 404 at the grid edge (an ocean tile some providers omit, an out-of-coverage
    // area) is normal, not a failure — pass it through as-is. Anything else is an
    // upstream problem. Neither is cached.
    throw createError({
      statusCode: upstream.status === 404 ? 404 : 502,
      statusMessage: upstream.status === 404 ? 'No tile at these coordinates' : 'The map tile provider returned an error'
    })
  }
  const contentType = (upstream.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
  if (!contentType.startsWith('image/')) {
    throw createError({ statusCode: 502, statusMessage: 'The map tile provider did not return an image' })
  }

  const body = await upstream.arrayBuffer()
  const response = new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'cache-control': TILE_CACHE_CONTROL,
      'access-control-allow-origin': TILE_CORS_ORIGIN
    }
  })
  if (cache) event.waitUntil?.(cache.put(cacheKey, response.clone()))
  return response
})
