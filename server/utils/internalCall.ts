// Proof that a request came from inside this isolate.
//
// Published data feeds and widget APIs run the browser venue adapters on the server, and
// those adapters reach their proxy with a relative `$fetch('/api/connections/<venue>')`.
// That call carries no session (it is often made for an anonymous API consumer), so the
// connection gate (middleware/4.connectionAuth.ts) needs another way to know it is ours.
//
// The token is random per isolate and never configured. server/plugins/internalFetchLength
// attaches it ONLY to in-process relative paths, which Nitro serves without a network hop,
// so it never leaves the process and cannot be observed or guessed from outside.

import { randomUUID, timingSafeEqual } from 'node:crypto'
import { getRequestHeader, type H3Event } from 'h3'

export const INTERNAL_CALL_HEADER = 'x-nexow-internal'

// Minted on first use: Workers forbid generating random values in global scope.
let TOKEN: string | undefined

export function internalCallToken(): string {
  return (TOKEN ??= randomUUID())
}

/** A path Nitro serves in-process: one leading slash, not `//host` or `/\host`, which a
 *  URL parser would read as another origin. */
export function isInProcessPath(request: string): boolean {
  return /^\/(?![/\\])/.test(request)
}

export function isInternalCall(event: H3Event): boolean {
  const given = getRequestHeader(event, INTERNAL_CALL_HEADER)
  if (!given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(internalCallToken())
  return a.length === b.length && timingSafeEqual(a, b)
}
