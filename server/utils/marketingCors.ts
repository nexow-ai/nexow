// CORS helpers for the public marketing-site endpoints (newsletter signup,
// contact form).
//
// The marketing site (nexow.ai) posts cross-origin to x.nexow.ai, so those
// routes must reflect an allow-listed Origin. Same-origin callers (no Origin
// header) need no CORS headers.

import type { H3Event } from 'h3'

const ALLOWED_ORIGINS = new Set([
  'https://nexow.ai',
  'https://www.nexow.ai',
  // Astro local dev defaults
  'http://localhost:4321',
  'http://127.0.0.1:4321',
])

// Cloudflare Pages previews of the marketing site: branch aliases (dev., stg.) and
// per-deploy hashes, all under the nexow-web project, which only we can publish to.
const PREVIEW_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)?nexow-web\.pages\.dev$/

export function isMarketingAllowedOrigin(origin: string | undefined | null): origin is string {
  return !!origin && (ALLOWED_ORIGINS.has(origin) || PREVIEW_ORIGIN_RE.test(origin))
}

/** Reflect CORS headers when the request Origin is allow-listed. */
export function applyMarketingCors(event: H3Event): void {
  const origin = getRequestHeader(event, 'origin')
  if (!isMarketingAllowedOrigin(origin)) return

  setResponseHeader(event, 'Access-Control-Allow-Origin', origin)
  setResponseHeader(event, 'Access-Control-Allow-Methods', 'POST, OPTIONS')
  setResponseHeader(event, 'Access-Control-Allow-Headers', 'Content-Type')
  setResponseHeader(event, 'Access-Control-Max-Age', 86400)
  setResponseHeader(event, 'Vary', 'Origin')
}
