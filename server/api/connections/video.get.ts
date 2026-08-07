// The video proxy behind ctx.video(): lets a widget mount its OWN <video>/<canvas>
// against an external video file it has no other way to load — the sandbox has no
// media-src allowance for arbitrary hosts and no network of its own. See
// ../../utils/openStream for the streaming/SSRF details.
//
// Sits under /api/connections/* alongside image.get.ts, the same proxy family — but
// this is a GET (a <video> element can only issue GET, with Range for scrubbing),
// and server/middleware/0.guard.ts only guards POSTs, so it is NOT covered by the
// shared per-IP limiter. It keeps its own, tighter than image.get.ts's given video
// payloads are much larger.
//
// Sets Access-Control-Allow-Origin: '*' — REQUIRED for canvas frame reads. The
// widget iframe's own document origin is opaque (sandbox="allow-scripts", no
// allow-same-origin), so even a same-app-origin video response is treated as
// cross-origin by canvas tainting rules; without this header, a widget calling
// ctx2d.drawImage(videoEl, ...) + getImageData() — the whole point of exposing a
// real <video> element instead of just a host-rendered embed — would hit a
// tainted-canvas security error despite the fetch itself succeeding.

import { OpenHttpError } from '../../utils/openHttp'
import { openStreamFetch } from '../../utils/openStream'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../utils/rateLimit'
import { readBoolEnv } from '../../utils/runtimeEnv'

// Tighter than image.get.ts's 300/min: a scrub can fire several ranged requests in
// a row, but a video payload is orders of magnitude larger than a photo, so the
// budget stays modest.
const RATE_LIMIT = 60
const RATE_WINDOW_MS = 60_000
const rateStore = new Map<string, RateLimitState>()

export default defineEventHandler(async (event) => {
  const raw = getQuery(event).u
  const url = typeof raw === 'string' ? raw.trim() : ''
  if (!url) {
    throw createError({ statusCode: 400, statusMessage: 'A url is required' })
  }
  if (url.length > 2000) {
    throw createError({ statusCode: 414, statusMessage: 'That URL is too long' })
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

  const range = getRequestHeader(event, 'range') || null

  try {
    const res = await openStreamFetch(url, range)
    setResponseStatus(event, res.status)
    setResponseHeader(event, 'content-type', res.contentType)
    setResponseHeader(event, 'accept-ranges', res.acceptRanges || 'bytes')
    if (res.contentLength) setResponseHeader(event, 'content-length', Number(res.contentLength))
    if (res.contentRange) setResponseHeader(event, 'content-range', res.contentRange)
    setResponseHeader(event, 'access-control-allow-origin', '*')
    // Immutable per source URL, same reasoning as image.get.ts — but never cache a
    // 206: two overlapping Range responses cached naively would corrupt playback.
    // Only a clean full-file 200 is safe to cache long.
    setResponseHeader(event, 'cache-control', res.status === 206 ? 'no-store' : 'public, max-age=86400, immutable')
    return res.body
  } catch (err) {
    if (err instanceof OpenHttpError) {
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw createError({ statusCode: 502, statusMessage: 'The request failed' })
  }
})
