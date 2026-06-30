// Shared connector transport flag: per-venue browser-direct mode.
//
// By default a CORS-restricted venue's calls route through the Nitro proxy at
// /api/connectors/* (the key transits our server, never persisted). As a
// flag-gated EXPERIMENT a venue can instead be called straight from the browser
// when its CORS allows it. The connections UI writes these same flags (see
// useConnectorDirect); this is the synchronous read on the hot request path, so
// it stays a plain helper. Design + per-venue CORS matrix + how to add one:
// docs/browser-direct-connectors.md

/** Venues whose CORS lets the browser call them directly, mapping each venue id
 *  (the registry/catalog id) → the short flag key used in localStorage as
 *  `nexow:<key>-direct`. Binance is absent on purpose: its signed spot REST has no
 *  CORS and its proxy keeps the HMAC secret server-side, so it stays proxy-only. */
export const DIRECT_FLAG_KEYS = { oanda: 'oanda', alpaca: 'alpaca', alpha_vantage: 'av' } as const
export type DirectFlagKey = (typeof DIRECT_FLAG_KEYS)[keyof typeof DIRECT_FLAG_KEYS]

/** Per-venue browser-direct toggle (EXPERIMENT). When set, that venue's calls
 *  skip the Nitro proxy and hit the venue's API straight from the browser. Because
 *  it reads localStorage live, a UI toggle takes effect on the next request.
 *    localStorage.setItem('nexow:oanda-direct', '1')   // on
 *    localStorage.removeItem('nexow:oanda-direct')     // off
 *  Exported for tests that guard the default-off (proxy) invariant. */
export function connectorDirectEnabled(venue: DirectFlagKey): boolean {
  if (!import.meta.client) return false
  try {
    return localStorage.getItem(`nexow:${venue}-direct`) === '1'
  } catch {
    return false
  }
}
