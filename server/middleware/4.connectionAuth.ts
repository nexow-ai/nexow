// Every connection proxy and web-embed route needs a signed-in caller. They relay traffic
// from our egress IP to venues, databases and pages a caller names, and some carry the
// caller's own credentials, so an anonymous caller could use them as an open relay.
//
// One gate here instead of a check in each of the ~70 handlers, so a new venue proxy is
// covered the day it is added. Two callers pass without a session:
//   • the server's own adapter calls (published data feeds, widget APIs), which prove
//     they are in-process with the internal-call token (../utils/internalCall);
//   • the media GETs below, which widgets load as <img>/<video> src from the sandboxed
//     iframe, where the browser sends no session cookie. They only fetch public https
//     media through openHttp's SSRF checks, under their own per-IP rate limit.

import { defineEventHandler, getRequestURL } from 'h3'
import { isInternalCall } from '../utils/internalCall'
import { requireUserId } from '../utils/requestUser'

const GATED_PREFIXES = ['/api/connections/', '/api/embeds/']
const PUBLIC_MEDIA = new Set(['/api/connections/image', '/api/connections/video', '/api/connections/video-relay'])

/** Whether `path` (no query string) needs a signed-in or internal caller. Decoded, with
 *  repeated and trailing slashes collapsed and case folded, so no spelling the router might
 *  still match (`/api//connections/x`, `/api/connections/%78`) slips past the prefix test. */
export function needsConnectionAuth(path: string): boolean {
  let decoded = path
  try {
    decoded = decodeURI(path)
  } catch {
    // Malformed escapes: test the raw path, which still fails closed on the prefixes.
  }
  const normalized = decoded.replace(/\/{2,}/g, '/').replace(/\/+$/, '').toLowerCase()
  if (PUBLIC_MEDIA.has(normalized)) return false
  return GATED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

export default defineEventHandler(async (event) => {
  if (!needsConnectionAuth(getRequestURL(event).pathname)) return
  if (isInternalCall(event)) return
  await requireUserId(event, 'Sign in to use connections')
})
