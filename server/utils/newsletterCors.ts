// CORS helpers for the public newsletter signup endpoint.
//
// The marketing site (nexow.ai) posts cross-origin to x.nexow.ai, so the route
// must reflect an allow-listed Origin. Same-origin callers (no Origin header)
// need no CORS headers.

import type { H3Event } from 'h3'

const ALLOWED_ORIGINS = new Set([
  'https://nexow.ai',
  'https://www.nexow.ai',
  // Astro local dev defaults
  'http://localhost:4321',
  'http://127.0.0.1:4321',
])

export function isNewsletterAllowedOrigin(origin: string | undefined | null): origin is string {
  return !!origin && ALLOWED_ORIGINS.has(origin)
}

/** Reflect CORS headers when the request Origin is allow-listed. */
export function applyNewsletterCors(event: H3Event): void {
  const origin = getRequestHeader(event, 'origin')
  if (!isNewsletterAllowedOrigin(origin)) return

  setResponseHeader(event, 'Access-Control-Allow-Origin', origin)
  setResponseHeader(event, 'Access-Control-Allow-Methods', 'POST, OPTIONS')
  setResponseHeader(event, 'Access-Control-Allow-Headers', 'Content-Type')
  setResponseHeader(event, 'Access-Control-Max-Age', 86400)
  setResponseHeader(event, 'Vary', 'Origin')
}
