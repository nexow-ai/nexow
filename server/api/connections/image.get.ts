// The image proxy behind ctx.image(): lets a widget display an external photo it
// has no other way to load (see ../../utils/openImage for why — sandbox CSP blocks
// a raw <img src="https://..."> and connect-src blocks fetch()).
//
// Sits under /api/connections/* alongside http.post.ts, the same proxy family — but
// this is a GET (an <img> tag can only issue GET), and server/middleware/0.guard.ts
// only guards POSTs (to avoid 401'ing a CORS preflight on the guarded routes), so it
// is NOT covered by the shared per-IP limiter. It keeps its own coarse one below.
//
// All SSRF / redirect / size / timeout safety lives in ../../utils/openImage, which
// reuses openHttp's URL validation rather than duplicating it.
//
// Sets Access-Control-Allow-Origin: '*' for the same reason video.get.ts does. A
// plain <img src> never needed it, but anything that reads the PIXELS does: the
// widget iframe's document origin is opaque (sandbox="allow-scripts", no
// allow-same-origin), so even a response from our own origin is cross-origin for
// canvas-tainting purposes. Without this header every library that loads an image
// with crossOrigin='anonymous' — three.js/globe.gl's TextureLoader above all, and
// therefore every WebGL globe or earth view — failed on CORS against a URL that
// ctx.image() had just told the widget to use.

import { OpenHttpError } from '../../utils/openHttp'
import { openImageFetch } from '../../utils/openImage'
import { hitRateLimit, pruneRateLimit, type RateLimitState } from '../../utils/rateLimit'
import { readBoolEnv } from '../../utils/runtimeEnv'

// Generous on purpose: a dashboard can hold many widgets, each with several
// images, all loading around the same time — and the long Cache-Control below
// means a repeat view of the same widget rarely reaches this route at all.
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

  try {
    const { contentType, body } = await openImageFetch(url)
    setResponseHeader(event, 'content-type', contentType)
    setResponseHeader(event, 'access-control-allow-origin', '*')
    // An SVG is the one "image" that is also a DOCUMENT: it can carry <script>, and
    // `u` is fully caller-chosen, so without this a link to
    // /api/connections/image?u=<attacker.svg> would execute script on THIS origin —
    // reflected XSS with our own proxy as the delivery vehicle. Neither of the
    // headers already present stops it: `nosniff` only prevents sniffing to a
    // DIFFERENT type (the type here really is image/svg+xml), and the global
    // frame-ancestors CSP governs framing, not script execution, so it blocks the
    // iframe delivery path and leaves plain navigation open.
    //
    // Sent on every image rather than only on SVG: a Content-Type is the upstream's
    // claim, not a fact, and a rule that applies to exactly one string is a rule that
    // fails the moment a server labels its payload something else. It costs nothing —
    // these directives constrain a DOCUMENT built from the response, and an image
    // loaded through <img>/CSS/canvas never becomes one.
    setResponseHeader(event, 'content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    // Images are immutable per source URL from a widget's point of view — cache
    // aggressively so a widget re-rendering (rerender button, reload, a second
    // install of the same widget) rarely re-crosses this proxy at all.
    setResponseHeader(event, 'cache-control', 'public, max-age=86400, immutable')
    return Buffer.from(body)
  } catch (err) {
    if (err instanceof OpenHttpError) {
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    throw createError({ statusCode: 502, statusMessage: 'The request failed' })
  }
})
