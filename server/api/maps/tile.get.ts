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

// A 1x1 fully transparent PNG — the 'labels' overlay's no-op, served when the
// imagery underneath already carries its own labels. Leaflet stretches a tile to fill
// its cell, so one transparent pixel is all it takes; nobody ever sees this image.
const TRANSPARENT_TILE_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='

// Deliberately shorter-lived than a real tile. This response encodes a VERDICT about
// the deployment (Google is serving imagery, so labels are already drawn) rather than
// imagery that is true forever, and that verdict flips when billing, an API or a
// project's region changes. An hour bounds how long a deployment that just regained
// — or just lost — Google imagery renders with the wrong number of label layers.
const NOOP_TILE_CACHE_CONTROL = 'public, max-age=3600'

function transparentTile(): Response {
  const raw = atob(TRANSPARENT_TILE_PNG)
  const bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': 'image/png',
      'cache-control': NOOP_TILE_CACHE_CONTROL,
      'access-control-allow-origin': TILE_CORS_ORIGIN
    }
  })
}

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

  // A widget stacks the 'labels' overlay on top of imagery to rebuild a hybrid map.
  // When GOOGLE is drawing that imagery its 'hybrid' already carries labels, so the
  // overlay has to draw NOTHING or every place name renders twice. Deciding it here
  // rather than in the widget is what lets ONE recipe be correct on both kinds of
  // deployment: the widget always stacks the layer, and the server — the only side
  // that knows who served the imagery — decides whether it has anything to say.
  if (labels && (await googleImageryLive(apiKey))) return transparentTile()

  // The NASA services serve plain WMTS tiles with no session handshake; Google needs one.
  let upstreamUrl: string
  if (isGibsStyle(coords.style)) {
    upstreamUrl = buildGibsTileUrl(coords)
  } else if (isCelestialStyle(coords.style)) {
    upstreamUrl = buildCelestialTileUrl(coords)
  } else if (labels) {
    upstreamUrl = buildLabelsTileUrl(coords)
  } else {
    // Imagery asks Google only while Google is still answering: a key it has already
    // refused is skipped outright, so a permanently-restricted deployment stops
    // paying a failed round-trip on every tile of every pan.
    let session: string | null = null
    if (!imagery || (apiKey && !isGoogleImageryBlocked(apiKey))) {
      try {
        session = await resolveMapSession(resolveUpstreamStyle(coords.style, coords.dark), apiKey, coords.scale)
      } catch (err) {
        // A DRAWN basemap has nowhere else to go, so Google's refusal is still the
        // user's answer — passed through verbatim, since every realistic cause is a
        // deployment misconfiguration with a precise fix. Imagery does have somewhere
        // to go: remember the refusal and fall back, rather than turning a policy
        // change into a blank rectangle.
        if (!imagery) {
          if (err instanceof MapTileError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
          throw createError({ statusCode: 502, statusMessage: 'The map tile provider did not respond' })
        }
        markGoogleImageryBlocked(apiKey)
      }
    }
    upstreamUrl = session
      ? buildMapTileUpstreamUrl(coords, apiKey, session)
      : buildImageryFallbackTileUrl(coords)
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
