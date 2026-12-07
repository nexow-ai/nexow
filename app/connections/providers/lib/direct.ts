// Shared connector transport flag: per-venue browser-direct mode.
//
// By default a CORS-restricted venue's calls route through the Nitro proxy at
// /api/connections/* (the key transits our server, never persisted). As a
// flag-gated EXPERIMENT a venue can instead be called straight from the browser
// when its CORS allows it. The connections UI writes these same flags (see
// useConnectionDirect); this is the synchronous read on the hot request path, so
// it stays a plain helper. Design + per-venue CORS matrix + how to add one:
// docs/browser-direct-connectors.md

/** Venues whose CORS lets the browser call them directly, mapping each venue id
 *  (the registry/catalog id) → the short flag key used in localStorage as
 *  `nexow:<key>-direct`. Venues that can't (or shouldn't) go direct are absent
 *  here; the ones that still surface a locked-off toggle with a plain-language
 *  reason — for transparency — live in DIRECT_BLOCKED_VENUES below. */
// NOTE: keys are CANONICAL venue ids. The legacy alias `polygon_io` is deliberately
// absent — it had its own 'polygon' flag key while the catalog still carried a
// duplicate Polygon.io tile, so toggling direct mode there wrote `nexow:polygon-direct`
// while the adapter (which resolves to `massive`) only ever read `nexow:massive-direct`.
// One venue, one flag key.
export const DIRECT_FLAG_KEYS = { oanda: 'oanda', alpaca: 'alpaca', alpha_vantage: 'av', intrinio: 'intrinio', massive: 'massive', trading_economics: 'te', finnhub: 'finnhub', twelve_data: 'td' } as const
export type DirectFlagKey = (typeof DIRECT_FLAG_KEYS)[keyof typeof DIRECT_FLAG_KEYS]

/** The single source of truth for the `nexow:<key>-direct` localStorage key. Both
 *  the hot-path router (connectionDirectEnabled, below) and the UI mirror
 *  (useConnectionDirect) build the key through here so the template can't drift. */
export function directFlagStorageKey(venue: DirectFlagKey): string {
  return `nexow:${venue}-direct`
}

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
 *  server-side per request (see server/api/connections/fxcm.post.ts). It's shown
 *  locked-off (not hidden) so the reason is explicit, like the venues above.
 *
 *  Binance is the same PARTLY-direct shape as Coinbase/BitMEX: its public market
 *  data already streams browser-direct (keyless klines + WebSocket — see the
 *  binance adapter's `fetchHistory`/`subscribe`), but signed account/trading REST
 *  has no CORS AND signing each request would need the raw HMAC secret in the
 *  browser. The proxy keeps that secret server-side, so the keyed calls — which
 *  the toggle routes — stay locked-off.
 *
 *  Kraken is PARTLY direct too, but draws the CORS line differently: its live OHLC
 *  streams browser-direct over the public WebSocket v2 (no key, no proxy — see the
 *  kraken adapter's `subscribe`), yet its REST sends no `Access-Control-Allow-Origin`
 *  at all, so even keyless candle HISTORY can't go direct — it's fetched unsigned
 *  through the proxy, alongside the signed account/trading calls (whose HMAC secret
 *  the proxy keeps server-side). So the toggle, which would route those REST calls,
 *  stays locked-off.
 *
 *  Deribit is the same PARTLY-direct shape as Binance/Coinbase/BitMEX — but for a
 *  different reason. Its REST *is* CORS-friendly (it echoes our origin and
 *  whitelists Authorization), and its public market data already streams
 *  browser-direct (keyless candles + the `chart.trades` WebSocket — see the deribit
 *  adapter). What stays on the proxy are the AUTHENTICATED calls: Deribit auth is
 *  OAuth2 client-credentials, so the long-lived client secret is exchanged for a
 *  short-lived bearer token. Doing that exchange server-side keeps the secret from
 *  being held in the browser to mint tokens on every call. The toggle is shown
 *  locked-off (not hidden) with that explanation, like the venues above.
 *
 *  Interactive Brokers is "local" in a different sense: trades run through the IB
 *  Client Portal Gateway on the user's OWN machine. The browser still can't reach
 *  that loopback gateway directly (self-signed cert + no CORS), so calls hop
 *  through the Nexow server to localhost. The toggle is locked-off with that
 *  explanation, so users see their IB session never leaves their machine.
 *
 *  IQFeed (DTN) is "local" exactly like Interactive Brokers: market data comes
 *  from DTN's IQConnect client running on the user's OWN machine, over raw TCP
 *  sockets on loopback. The browser can't open raw sockets, so calls hop through
 *  the Nexow server to the local IQConnect port. Locked-off + reassuring, like IB.
 *
 *  TradeStation is proxy-only for the SAME reason as Deribit: its REST API *is*
 *  CORS-friendly, but auth is OAuth2 — a long-lived refresh token (+ client
 *  id/secret) is exchanged for a short-lived access token. Doing that exchange
 *  server-side keeps the refresh token and secret from being held in the browser
 *  to mint a token on every call. Unlike Deribit there is no keyless public market
 *  data either (TradeStation gates bars behind the same OAuth), so EVERY call —
 *  charts included — routes through the proxy. Shown locked-off (not hidden) with
 *  that explanation, like the venues above.
 *
 *  LMAX (Exchange + Digital) is the same PARTLY-direct shape as Binance/Coinbase.
 *  Its live market data already streams browser-direct over the public Data API
 *  WebSocket (no key, no proxy — see the lmax adapter's `subscribe`). What stays on
 *  the proxy are the KEYED Account-API calls (trading + account): LMAX auth
 *  HMAC-signs an /v1/authenticate challenge with your API secret to mint a bearer
 *  token, and doing that signing server-side keeps the raw secret out of browser JS.
 *  Both venues share one reason. Shown locked-off (not hidden), like the venues above.
 *
 *  Kalshi is FULLY proxy-only — no browser-direct path even for charts, for two
 *  compounding reasons: (1) CORS — Kalshi's REST sends no
 *  `Access-Control-Allow-Origin` for our origin, so even keyless candle history
 *  can't be read direct; (2) Security — every private call is signed with the
 *  user's RSA private key, and signing in the browser would need that raw key in
 *  browser-reachable JS. So every call — public market data and signed
 *  account/trading alike — routes through the proxy. Shown locked-off (not hidden)
 *  with that explanation, like the venues above.
 *
 *  ClickHouse is FULLY proxy-only too, as a database connector: (1) CORS — a
 *  self-hosted ClickHouse HTTP endpoint sends no `Access-Control-Allow-Origin` for
 *  our origin, so the browser can't query it directly; (2) the Nexow server is also
 *  the authoritative READ-ONLY boundary — it rejects writes and caps the result set
 *  before forwarding the SQL, which can't be enforced from browser-reachable JS. So
 *  every query routes through the proxy, which keeps the DB password off the wire to
 *  anyone but the user's database. Shown locked-off (not hidden), like the venues
 *  above.
 *
 *  Qdrant is FULLY proxy-only too, as a vector-database connector: a self-hosted
 *  instance sits on localhost / a private network (and Qdrant Cloud sends no
 *  `Access-Control-Allow-Origin` for our origin), so the browser can't reach it
 *  directly. Routing through the Nexow server also keeps the Qdrant API key (when
 *  set) off the wire to anyone but the user's own instance. Shown locked-off (not
 *  hidden), like the venues above.
 *
 *  Telegram / X / YouTube / Discord are the SOCIAL connectors, all FULLY
 *  proxy-only. Two compounding reasons, shared across the four: (1) CORS — none of
 *  these platform APIs send an `Access-Control-Allow-Origin` for our origin, so the
 *  browser can't call them directly; (2) Security — each carries a long-lived
 *  secret (a bot token for Telegram/Discord, an app bearer for X, a Data API key
 *  for YouTube) that must never reach the browser-run widget, where a leak would let
 *  anyone act as the bot or burn the key's quota. Routing every read through the
 *  Nexow server keeps that secret off the wire to anyone but the platform. Shown
 *  locked-off (not hidden) with that explanation, like the venues above. */
export const DIRECT_BLOCKED_VENUES: Record<string, string> = {
  clickhouse: 'connections.detail.directBlockedClickhouse',
  postgres: 'connections.detail.directBlockedPostgres',
  qdrant: 'connections.detail.directBlockedQdrant',
  telegram: 'connections.detail.directBlockedTelegram',
  google_calendar: 'connections.detail.directBlockedGoogle',
  gmail: 'connections.detail.directBlockedGoogle',
  google_docs: 'connections.detail.directBlockedGoogle',
  google_slides: 'connections.detail.directBlockedGoogle',
  google_tasks: 'connections.detail.directBlockedGoogle',
  google_contacts: 'connections.detail.directBlockedGoogle',
  youtube_studio: 'connections.detail.directBlockedGoogle',
  google_analytics: 'connections.detail.directBlockedGoogle',
  google_search_console: 'connections.detail.directBlockedGoogle',
  whatsapp: 'connections.detail.directBlockedWhatsapp',
  reddit: 'connections.detail.directBlockedReddit',
  twitter: 'connections.detail.directBlockedX',
  youtube: 'connections.detail.directBlockedYoutube',
  discord: 'connections.detail.directBlockedDiscord',
  spotify: 'connections.detail.directBlockedSpotify',
  strava: 'connections.detail.directBlockedStrava',
  coinbase: 'connections.detail.directBlockedCoinbase',
  kalshi: 'connections.detail.directBlockedKalshi',
  kraken: 'connections.detail.directBlockedKraken',
  bitmex: 'connections.detail.directBlockedBitmex',
  fxcm: 'connections.detail.directBlockedFxcm',
  binance: 'connections.detail.directBlockedBinance',
  deribit: 'connections.detail.directBlockedDeribit',
  lmax: 'connections.detail.directBlockedLmax',
  lmax_digital: 'connections.detail.directBlockedLmax',
  interactive_brokers: 'connections.detail.directBlockedIb',
  iqfeed: 'connections.detail.directBlockedIqfeed',
  tradestation: 'connections.detail.directBlockedTradestation',
  // MySQL / MongoDB speak wire protocols over raw TCP that a browser cannot open
  // at all; Snowflake / BigQuery are HTTPS but their hosts send no CORS for our
  // origin and their credentials (a PAT, a service-account private key) must stay
  // server-side. In every case the proxy is also the authoritative READ-ONLY
  // boundary — exactly the PostgreSQL/ClickHouse posture.
  mysql: 'connections.detail.directBlockedMysql',
  mongodb: 'connections.detail.directBlockedMongodb',
  snowflake: 'connections.detail.directBlockedSnowflake',
  bigquery: 'connections.detail.directBlockedBigquery',
  // Google Sheets is proxy-only for the same reason as BigQuery, minus the SQL:
  // a service-account key must be RS256-signed into an access token, which means
  // holding the PEM private key — never in browser JavaScript — and the token is
  // minted with only the spreadsheets.readonly scope, so the proxy is also the
  // authoritative read-only boundary. (Even the lighter API-key path stays here:
  // sheets.googleapis.com sends no CORS for our origin.)
  google_sheets: 'connections.detail.directBlockedGoogleSheets',
  // Weaviate / Pinecone / Milvus are proxy-only exactly like Qdrant: self-hosted
  // instances sit on localhost / private networks, the managed clouds send no CORS
  // for our origin, and the proxy keeps the key/token off the wire to anyone but
  // the user's own instance.
  weaviate: 'connections.detail.directBlockedWeaviate',
  pinecone: 'connections.detail.directBlockedPinecone',
  milvus: 'connections.detail.directBlockedMilvus',
  // The five 2026-07 brokers are all proxy-only for credential reasons (and Saxo
  // also for CORS): Schwab exchanges a 7-day OAuth refresh token server-side
  // (TradeStation posture); tastytrade mints a session from the user's real
  // password; Tradovate's token mint carries password + API secret + deviceId;
  // Saxo's gateway serves no CORS at all; Robinhood signs every request with the
  // user's raw Ed25519 private key.
  charles_schwab: 'connections.detail.directBlockedSchwab',
  tastytrade: 'connections.detail.directBlockedTastytrade',
  tradovate: 'connections.detail.directBlockedTradovate',
  saxo_bank: 'connections.detail.directBlockedSaxo',
  robinhood: 'connections.detail.directBlockedRobinhood',
  // The 2026-12 prop-firm platforms are proxy-only: each login (TopstepX API
  // key, MetaApi token, cTrader app secret, TradeLocker / Match-Trader / DXtrade
  // passwords) is exchanged for a session server-side, and Match-Trader /
  // DXtrade hosts are user-chosen, so they must pass the server's SSRF gate.
  topstepx: 'connections.detail.directBlockedPropPlatform',
  metaapi: 'connections.detail.directBlockedPropPlatform',
  ctrader: 'connections.detail.directBlockedPropPlatform',
  tradelocker: 'connections.detail.directBlockedPropPlatform',
  match_trader: 'connections.detail.directBlockedPropPlatform',
  dxtrade: 'connections.detail.directBlockedPropPlatform',
  // OKX / Bybit are the Binance partly-direct shape: public candles + WS already
  // stream browser-direct (keyless, no proxy — see each adapter), but the keyed
  // account/trading calls are HMAC-signed with the raw secret, which must stay
  // server-side. KuCoin is the Kraken shape: NO CORS anywhere (candles, preflight,
  // even the public WebSocket-token POST), so keyless history is proxied unsigned
  // and live candles are polled; keyed calls are HMAC-signed on the proxy too.
  okx: 'connections.detail.directBlockedOkx',
  bybit: 'connections.detail.directBlockedBybit',
  kucoin: 'connections.detail.directBlockedKucoin',
  // EODHD serves CORS method/header allow-lists but never an Access-Control-Allow-Origin,
  // so the browser can't read a direct call (the Coinbase half-CORS shape) — proxy-only.
  eodhd: 'connections.detail.directBlockedEodhd',
  // Databento authenticates every call with the API key in an HTTP Basic Authorization
  // header and serves no CORS at all; the proxy keeps that header server-side.
  databento: 'connections.detail.directBlockedDatabento'
}

/** The subset of DIRECT_BLOCKED_VENUES whose locked-off toggle is REASSURING, not
 *  a caution: the venue is already as local as it gets, so the UI renders it in a
 *  positive (info) tone instead of the amber warning the others use. Interactive
 *  Brokers fits because its gateway runs on the user's own machine — "direct" would
 *  only make it *more* local, never expose a key (see directBlockedIb). */
export const DIRECT_LOCAL_VENUES = new Set<string>(['interactive_brokers', 'iqfeed'])

/** Per-venue browser-direct toggle (EXPERIMENT). When set, that venue's calls
 *  skip the Nitro proxy and hit the venue's API straight from the browser. Because
 *  it reads localStorage live, a UI toggle takes effect on the next request.
 *    localStorage.setItem('nexow:oanda-direct', '1')   // on
 *    localStorage.removeItem('nexow:oanda-direct')     // off
 *  Exported for tests that guard the default-off (proxy) invariant. */
export function connectionDirectEnabled(venue: DirectFlagKey): boolean {
  if (!import.meta.client) return false
  try {
    return localStorage.getItem(directFlagStorageKey(venue)) === '1'
  } catch {
    return false
  }
}
