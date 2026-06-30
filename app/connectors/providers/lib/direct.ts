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

/** Venues that are DELIBERATELY proxy-only and surface a DISABLED direct toggle
 *  with an explanation, instead of silently hiding it — so the option reads as
 *  "considered and unavailable" rather than "forgotten". Maps venue id → the i18n
 *  reason key shown beneath the (locked-off) switch.
 *
 *  Coinbase is the same PARTLY-direct shape as BitMEX (re-verified 2026-06-30): its
 *  live market data already streams browser-direct over the public `ticker`
 *  WebSocket (no key, no proxy — see the coinbase adapter's `subscribe`). Only the
 *  KEYED calls can't go direct, for two reasons: (1) CORS — its REST serves no
 *  `Access-Control-Allow-Origin` for our origin; (2) Security — signing each
 *  request's ES256 JWT in the browser would need the raw EC private key in
 *  browser-reachable JS (the HMAC-secret downgrade the security model warns
 *  against). So the toggle, which routes those keyed calls, stays locked-off.
 *
 *  BitMEX is here because it is only PARTLY direct: its live market data already
 *  streams browser-direct over the public WebSocket (no key, no proxy — see the
 *  bitmex adapter's `subscribe`), but its REST API sends no CORS headers at all,
 *  so account/trading calls must stay on the proxy. The toggle is shown locked-off
 *  with that explanation rather than hidden, so the partial story is visible.
 *
 *  FXCM is FULLY proxy-only — unlike Coinbase/BitMEX there is no browser-direct
 *  path even for charts. Every FXCM call carries an `Authorization: Bearer
 *  <socket_id><token>` header, where the socket_id comes from a socket.io
 *  handshake: (1) CORS — FXCM's REST preflight doesn't whitelist `Authorization`,
 *  so the browser request never leaves; (2) the socket.io session must be minted
 *  server-side per request (see server/api/connectors/fxcm.post.ts). It's shown
 *  locked-off (not hidden) so the reason is explicit, like the venues above. */
export const DIRECT_BLOCKED_VENUES: Record<string, string> = {
  coinbase: 'connectors.detail.directBlockedCoinbase',
  bitmex: 'connectors.detail.directBlockedBitmex',
  fxcm: 'connectors.detail.directBlockedFxcm'
}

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
