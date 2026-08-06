// Server-assisted HLS relay behind ctx.embed.media()'s "ask the server for help"
// fallback (see app/components/widgets/MediaEmbed.vue): MediaEmbed tries hls.js
// against a live stream's real URL first, and only falls back to this route on a
// fatal load error (most commonly the upstream's CORS policy not allowing our
// origin — a public livecam/news stream is usually built for ITS OWN player).
// From here the fetch happens server-to-server, so CORS is no longer in play.
//
// Sits under /api/connections/* alongside image.get.ts and video.get.ts — same
// family, same reasoning for owning its own rate limit: it's a GET (a <video>/
// hls.js loader can only issue GET, with Range for segment scrubbing), and
// server/middleware/0.guard.ts only guards POSTs.
//
// See ../../utils/hlsRelay for the manifest-rewriting mechanics: every URI a
// fetched manifest points at (nested playlists, segments, key files) is rewritten
// to route back through this same endpoint, so the relay needs no per-request
// knowledge of the stream's structure — it just re-classifies whatever it fetches.

import { OpenHttpError } from '../../utils/openHttp'
import { fetchHlsResource } from '../../utils/hlsRelay'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../utils/rateLimit'
import { readBoolEnv } from '../../utils/runtimeEnv'

// A live stream polls its manifest every few seconds AND fetches a new segment on
// the same cadence — generous relative to video.get.ts's 60/min single-file budget.
const RATE_LIMIT = 300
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
  const relayBase = new URL('/api/connections/video-relay', getRequestURL(event))
  const relay = (absoluteUrl: string): string => {
    const u = new URL(relayBase)
    u.searchParams.set('u', absoluteUrl)
    return u.toString()
  }

  try {
    const res = await fetchHlsResource(url, range, relay)
    setResponseStatus(event, res.status)
    setResponseHeader(event, 'content-type', res.contentType)
    setResponseHeader(event, 'access-control-allow-origin', '*')
    if (res.kind === 'manifest') {
      // A live playlist changes every poll — never cache it.
      setResponseHeader(event, 'cache-control', 'no-store')
      return res.text
    }
    setResponseHeader(event, 'accept-ranges', 'bytes')
    if (res.contentLength) setResponseHeader(event, 'content-length', Number(res.contentLength))
    if (res.contentRange) setResponseHeader(event, 'content-range', res.contentRange)
    // A finished segment never changes at the same URL; a 206 partial read is not
    // safe to cache the same way (see video.get.ts's identical reasoning).
    setResponseHeader(event, 'cache-control', res.status === 206 ? 'no-store' : 'public, max-age=86400, immutable')
    return res.body
  } catch (err) {
    if (err instanceof OpenHttpError) {
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw createError({ statusCode: 502, statusMessage: 'The request failed' })
  }
})
