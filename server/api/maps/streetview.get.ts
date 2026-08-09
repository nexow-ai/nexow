// The Street View proxy behind ctx.map.streetViewUrl() / ctx.map.streetViewAt():
// ground-level imagery for a coordinate, with the platform-held Google key attached
// server-side so it never reaches the browser. See ../../utils/mapPlacesAccess.
//
// Two modes on one route, because they are the same resource at two fidelities:
//   - default: the panorama IMAGE, returned as image bytes for a plain <img src>.
//   - ?meta=1: the free metadata lookup ("is there imagery here, and how close?"),
//     returned as JSON. A widget should ask this first when it is dropping many pins,
//     so it can render a real empty state instead of paying for a "no imagery" grey
//     placeholder per location.
//
// Same posture as tile.get.ts: the upstream host is never attacker-chosen, so this is
// not an SSRF boundary — the risk is cost/quota exhaustion on a metered API, guarded
// by (1) a per-IP rate limit, since GET bypasses server/middleware/0.guard.ts, and
// (2) an edge cache, since a panorama for a fixed coordinate is byte-identical for
// every viewer forever.

import { MapTileError, mapTileProviderConfig } from '../../utils/mapTileAccess'
import {
  buildStreetViewMetaUrl,
  buildStreetViewUrl,
  parseLatLng,
  parseStreetViewParams
} from '../../utils/mapPlacesAccess'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../utils/rateLimit'
import { readBoolEnv } from '../../utils/runtimeEnv'

// Lower than tile.get.ts's 1200: a map fires dozens of tiles per pan, but Street View
// is one image per marker the user actually opens.
const RATE_LIMIT = 240
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

const IMAGE_CACHE_CONTROL = 'public, max-age=86400, immutable'
// Metadata is cheap and free upstream, but it does change as Google adds coverage —
// cache it for an hour rather than treating it as immutable.
const META_CACHE_CONTROL = 'public, max-age=3600'

/** The Workers Cache API binding, when running on the real Cloudflare runtime.
 *  Absent under Nitro's dev/test presets, so this degrades to "no edge cache". */
function edgeCache(): Cache | null {
  return typeof caches !== 'undefined' ? (caches as unknown as { default: Cache }).default : null
}

export default defineEventHandler(async (event) => {
  const query = getQuery(event)
  const wantsMeta = query.meta === '1' || query.meta === 'true'

  let upstreamUrl: string
  const { apiKey } = mapTileProviderConfig(event)
  try {
    if (!apiKey) {
      // Checked before parsing so a deployment with no key gives one clear reason
      // rather than a validation complaint about params it was never going to use.
      throw new MapTileError('Maps are not configured on this deployment', 503)
    }
    upstreamUrl = wantsMeta
      ? (() => {
          const { lat, lng } = parseLatLng(query)
          return buildStreetViewMetaUrl(lat, lng, apiKey)
        })()
      : buildStreetViewUrl(parseStreetViewParams(query), apiKey)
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
    throw createError({ statusCode: 502, statusMessage: 'The Street View provider did not respond' })
  }
  if (!upstream.ok) {
    throw createError({ statusCode: 502, statusMessage: 'The Street View provider returned an error' })
  }

  if (wantsMeta) {
    // Google answers 200 with { status: 'ZERO_RESULTS' } where there is no coverage.
    // That is an ANSWER, not a failure — pass it through as a flat, named shape so a
    // widget branches on `available` instead of on a Google status string.
    const meta = (await upstream.json()) as { status?: string, location?: { lat?: number, lng?: number }, date?: string, pano_id?: string }
    const response = new Response(
      JSON.stringify({
        available: meta.status === 'OK',
        lat: meta.location?.lat ?? null,
        lng: meta.location?.lng ?? null,
        // Month the panorama was captured (e.g. '2019-07'), when Google reports it —
        // worth showing next to an image so a viewer knows how old the view is.
        capturedAt: meta.date ?? null,
        panoId: meta.pano_id ?? null
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': META_CACHE_CONTROL,
          'access-control-allow-origin': '*'
        }
      }
    )
    if (cache) event.waitUntil?.(cache.put(cacheKey, response.clone()))
    return response
  }

  const contentType = (upstream.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase()
  if (!contentType.startsWith('image/')) {
    throw createError({ statusCode: 502, statusMessage: 'The Street View provider did not return an image' })
  }
  const body = await upstream.arrayBuffer()
  const response = new Response(body, {
    status: 200,
    headers: {
      'content-type': contentType,
      'cache-control': IMAGE_CACHE_CONTROL,
      // Same reasoning as tile.get.ts: needed for canvas reads / WebGL textures, not
      // for a plain <img>.
      'access-control-allow-origin': '*'
    }
  })
  if (cache) event.waitUntil?.(cache.put(cacheKey, response.clone()))
  return response
})
