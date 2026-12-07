// Shared host handling for the broker proxies whose UPSTREAM HOST is chosen by the
// user rather than fixed in code: Match-Trader and DXtrade are white-label
// platforms, so every prop firm / broker runs its own server (the URL the trader
// logs in at). That makes these routes SSRF-shaped, exactly like custom_api, so
// the host passes the SAME gate ctx.data.http() and custom_api use
// (parseOpenHttpUrl: https only, no private / loopback / link-local / metadata
// hosts, no embedded credentials), and only its ORIGIN is kept — the path is
// always built by our code, never taken from the caller.
//
// Redirects are refused outright (`redirect: 'error'` at the call sites): a
// validated public host must not be able to bounce the proxy onto a private one.

import { OpenHttpError, parseOpenHttpUrl } from './openHttp'

function badHost(message: string): Error {
  const e = new Error(message) as Error & { statusCode?: number }
  e.statusCode = 400
  return e
}

/** Validate a user-supplied platform URL and return its https origin. Accepts a
 *  bare host ("mtr.example.com") as a convenience — the scheme is forced to
 *  https, never downgraded. Throws a 400-shaped Error with a legible reason. */
export function brokerOrigin(raw: string | undefined, label: string): string {
  const value = (raw ?? '').trim()
  if (!value) throw badHost(`Missing ${label} server URL`)
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`
  try {
    return parseOpenHttpUrl(withScheme).origin
  } catch (err) {
    const reason = err instanceof OpenHttpError ? err.message : 'invalid URL'
    throw badHost(`Invalid ${label} server URL: ${reason}`)
  }
}
