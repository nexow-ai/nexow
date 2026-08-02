# Browser-direct connectors ("local mode")

**Status:** experimental, flag-gated. Shipped for OANDA, Alpaca, Alpha Vantage, Intrinio, Polygon.io, Trading Economics, Finnhub, Twelve Data, Massive.
**Branch:** `feat/connections`
**Last CORS verification:** 2026-07-28/29 for the venues added in the connectors-v2 wave (see the additions table); 2026-06-27 for the original set. Re-verify before relying on the matrix — venue CORS policy is the venue's to change and is rarely contractual.

---

## TL;DR

Nexow connectors normally route through the Nitro proxy (`server/api/connections/*`):
the browser POSTs the user's key to our server, which forwards it to the venue.
This works everywhere but means a hosted backend sees the key in transit, and
the app isn't truly "local."

For venues whose API serves permissive **CORS** headers, the browser can call the
venue's API **directly**, skipping the proxy. This is a per-venue, flag-gated
opt-in. The proxy stays the **default and the fallback**; nothing is removed.

Three venues are wired today (OANDA, Alpaca, Alpha Vantage). Several more are
CORS-capable and could be added when their registry adapters land (see
[Backlog](#backlog--candidates)).

---

## Why this exists

The product claim is "run everything locally, no login/signup." That's true for
storage (credentials live only in browser IndexedDB, `nexow-connectors`) but the
*routing* still went through our server for every authenticated call. Browser-
direct mode closes that gap where the venue's CORS allows it: with a self-hosted
or no backend, an authenticated request can go straight browser → venue.

The single thing that decides whether this is even possible is **CORS** — it is
enforced by the browser off the venue's response headers and **cannot be bypassed
by client JS** (`mode:'no-cors'` only yields an unreadable opaque response). So
"can venue X be local?" reduces to "does venue X send CORS headers that permit our
origin + the auth header we need?".

---

## How it works (architecture)

### Files & symbols

| File | What |
|---|---|
| `app/utils/providers.ts` | Per-venue `*Fetch` transports that switch proxy ↔ direct; `connectorDirectEnabled()`, `DIRECT_FLAG_KEYS`, `DirectFlagKey` |
| `app/composables/useConnectorDirect.ts` | Reactive singleton mirror over the localStorage flags (UI binds to this) |
| `app/components/sidebar/VenueDetail.vue` | The per-venue "Connect directly from your browser" `USwitch` |
| `i18n/locales/{en,es}.json` | `connectors.detail.directTitle` / `directHint` |
| `server/api/connections/*.post.ts` | The stateless Nitro proxies — still the default + fallback, untouched |

### The flag (localStorage) and why

Each direct-capable venue has a boolean flag stored at `nexow:<key>-direct` in
`localStorage` (`'1'` = on). Keys: `nexow:oanda-direct`, `nexow:alpaca-direct`,
`nexow:av-direct`.

It's **localStorage, not IndexedDB**, on purpose: the routing decision is read
**synchronously on the hot request path** inside `providers.ts` (those functions
run in response to widget `postMessage` events, not in a Vue reactive context).
IndexedDB is async and can't be read per-request. This mirrors how `useApiKey`
stores the non-secret AI mode in localStorage while the secret key goes to
IndexedDB.

`connectorDirectEnabled(venue)` is the synchronous reader. `useConnectorDirect`
is a reactive mirror over the same keys for the UI — because `providers.ts` reads
localStorage live at call time, flipping the toggle takes effect on the **next
request, no reload**.

### Request flow

Each venue has a single transport that all of its calls funnel through:

```
oandaFetch(auth, opts)   // OANDA: validate, candles, account, positions, order, close, poll
alpacaFetch(auth, opts)  // Alpaca: same surface, two hosts (data vs trading)
avFetch(apiKey, fn, params) // Alpha Vantage: data + validate
```

Inside each: `if (connectorDirectEnabled('<key>')) { $fetch(venueUrl, {headers}) }
else { $fetch('/api/connections/<venue>', {body}) }`. Both branches resolve to the
**same JSON** the venue returns, so every caller (and all parsing code) is
unchanged. The proxy already returns the venue's JSON verbatim, which is why the
swap is transparent.

`DIRECT_FLAG_KEYS` maps the registry/catalog venue id → the short flag key
(`{ oanda:'oanda', alpaca:'alpaca', alpha_vantage:'av' }`). `useConnectorDirect`
and the UI use it to know which venues expose the toggle. **Binance is absent on
purpose** (see matrix).

---

## CORS: the rules that decide feasibility

For a browser to read an authenticated cross-origin response, **all** of:

1. **Preflight passes** — any request with a custom header (e.g. `Authorization`,
   `X-MBX-APIKEY`, `APCA-API-*`) is "non-simple" and triggers an `OPTIONS`
   preflight. The venue's response must include `Access-Control-Allow-Origin`
   (`*` or our origin reflected) **and** list every custom header we send in
   `Access-Control-Allow-Headers` (`*` also works).
2. **The actual response also carries `Access-Control-Allow-Origin`** — some
   venues pass preflight but omit ACAO on the real response (e.g. Coinbase), which
   still blocks the read.
3. **No cookies needed** — we use header/token auth, not cookies, so wildcard
   `ACAO:*` is fine (credentialed CORS with cookies would require reflected origin
   + `Access-Control-Allow-Credentials`).

Gotchas learned the hard way:

- **Per-host, per-header.** Allow-lists differ by host. Alpaca's **data** host
  does **not** allow `Content-Type`, while its **trading** host does — so the
  direct path sends `Content-Type` **only on writes** (which hit the trading
  host). A blanket "send 3 headers like OANDA" breaks Alpaca data GETs.
- **Simple GETs skip preflight.** Alpha Vantage (key as a query param, no custom
  header) is a "simple" request — no preflight at all, just needs `ACAO` on the
  response.
- **WebSocket has no CORS preflight.** A browser can open `wss://` cross-origin
  regardless of CORS. This is the escape hatch for REST-blocked venues
  (BitMEX, Binance spot) — *if* auth rides in the WS message body rather than via
  a CORS-blocked REST call first (e.g. Kraken's private WS needs a token from a
  blocked REST endpoint, so it's still gated).

---

## Per-venue CORS matrix (verified 2026-06-27)

Probed live with `OPTIONS` preflights + real responses from `Origin:
http://localhost:3000`. ✅ = browser-direct works, ❌ = blocked (use proxy), ⚠️ =
partial. "Direct" assumes the auth header(s) listed.

### Wired today

| Venue | Public data | Private/trading | Auth header(s) | Notes |
|---|---|---|---|---|
| OANDA | ✅ | ✅ | `Authorization: Bearer` | ACAO reflected; allows `Authorization, Content-Type, Accept-Datetime-Format` |
| Alpaca | ✅ | ✅ | `APCA-API-KEY-ID`, `APCA-API-SECRET-KEY` | `ACAO:*`. **Data host forbids `Content-Type`** → send only on writes |
| Alpha Vantage | ✅ | — (data only) | `apikey` query param | Simple GET, no preflight, `ACAO:*` |

### CORS-capable, not yet wired (need a registry adapter first; most are `coming_soon`)

| Venue | Public | Private/trading | Auth | Notes |
|---|---|---|---|---|
| TradeStation | ✅ | ✅ | `Authorization: Bearer` (OAuth) | `ACAO:*`. Needs OAuth code flow for the token |
| Polymarket (CLOB) | ✅ | ✅ | `POLY_ADDRESS/SIGNATURE/TIMESTAMP/API_KEY/PASSPHRASE` | `ACAO:*`, echoes the `POLY_*` headers. EIP-712 wallet signing |
| Polygon.io | ✅ | — (data) | `Authorization` or `apiKey` param | ACAO reflected; allows `Authorization` |
| Intrinio | ✅ | — (data) | `Authorization` | `ACAO:*` |
| Trading Economics | ✅ | — (data) | `?c=key` param or `Authorization` | ACAO reflected |
| Binance — Futures | ✅ | ✅ | `X-MBX-APIKEY` + HMAC | Futures REST preflight `allow-headers:*`. **WS API** also direct (auth in JSON body) |

### Partial / blocked

| Venue | Verdict | Detail |
|---|---|---|
| Binance — Spot | ⚠️ | Public data ✅ (already). **Signed spot REST ❌** — preflight has `ACAO:*` but **no `allow-headers`**, so `X-MBX-APIKEY` is rejected. Use proxy, or the **WS API** (`ws-api.binance.com`). `listenKey` endpoint also ❌. |
| Kalshi | ⚠️ | Public GETs ✅. **Private ❌** — `allow-headers` lists tracking headers but not `KALSHI-ACCESS-*` or `Authorization`. |
| BitMEX | ⚠️ | **REST ❌** — returns *no* CORS headers at all. **WebSocket** (`wss://www.bitmex.com/realtime`) has no preflight → public **and** signed-subscribe both work browser-direct. |
| Deribit | ⚠️ | **Wired.** Public data is SPLIT (re-probed 2026-07-29): the `chart.trades` **WS** streams browser-direct (keyless) ✅, but candle **history** ❌ — `public/get_tradingview_chart_data` answers 200 with **no ACAO at all** (sibling `public/get_time` reflects the origin fine), so a browser gets the bytes and can't read them. That method rides a keyless passthrough in `/api/connections/deribit`. **Private proxied by design (not by CORS):** most REST *is* CORS-ok (ACAO reflected, allows `Authorization`), but auth is OAuth2 client-credentials, so the long-lived client secret is exchanged for a short-lived token **server-side** rather than minting tokens in the browser. |
| Kraken | ❌ | OPTIONS → 404, no `ACAO` even on public REST → proxy. Public WS works; private WS needs a token from a CORS-blocked REST call. |
| Coinbase (Advanced Trade) | ❌ | Returns `allow-headers`/`allow-methods` but **no `ACAO`** for third-party origins → proxy. WS may work (JWT computed client-side). |
| FXCM | ❌ | **Fully proxy-only** (even charts). Every call needs `Authorization: Bearer <socket_id><token>`; the REST preflight doesn't whitelist `Authorization`, and the `socket_id` comes from a socket.io handshake that must be minted server-side per request. Wired via the Socket REST API (`api-demo.fxcm.com` / `api.fxcm.com`). |

### 2026-07 connectors-v2 additions (probed 2026-07-28/29)

Flag-gated direct toggles (keyed data, query-param keys, simple GETs):

| Venue | Verdict | Detail |
|---|---|---|
| Finnhub | ✅ | `ACAO: *` on preflight + actual; `token` query param → simple GET, no preflight. Flag `nexow:finnhub-direct`. |
| Twelve Data | ✅ | `ACAO: *` on preflight + actual; `apikey` query param. Flag `nexow:td-direct`. |
| Massive | ✅ | ACAO reflects our origin on preflight + actual; `apiKey` query param. Flag `nexow:massive-direct`. |

Keyless public data that goes browser-direct BY DEFAULT (no flag — the binance pattern; keyed calls, where they exist, stay on the proxy):

| Venue | Public data | Detail |
|---|---|---|
| OKX | ✅ | REST candles ACAO reflected + public WS `candle{bar}`. Keyed = HMAC → proxy-only. |
| Bybit | ✅ | REST kline ACAO reflected (GET-only allow-methods) + public WS `kline.*`. Keyed = HMAC → proxy-only. |
| Hyperliquid | ✅ | `POST /info` serves `ACAO: *` + `allow-headers: *`; WS candle stream. Fully keyless (data + read-only portfolio by address). |
| Jupiter | ✅ | lite-api + datapi echo our origin. Fully keyless. |
| PancakeSwap | ✅ | explorer API echoes our origin on GET + preflight. Fully keyless. |
| Curve | ✅ | `prices.curve.finance` + `api.curve.finance` serve `ACAO: *`. Fully keyless. |
| CCXT (browser-side) | ⚠️ | Public OHLCV only, per-exchange allow-list re-probed with Origin headers: binance/bitget `ACAO: *`; okx/bybit/cryptocom reflect origin; kucoin/gateio/mexc send no ACAO → rejected. |

Blocked / proxy-only additions:

| Venue | Verdict | Detail |
|---|---|---|
| EODHD | ❌ | Sends allow-methods/headers but **no ACAO** (the Coinbase half-CORS shape) → proxy. |
| Databento | ❌ | No CORS at all + API key rides an HTTP Basic `Authorization` header → proxy keeps it server-side. |
| KuCoin | ❌ | **No ACAO on anything** — candles GET, OPTIONS, even the public WS-token POST → fully proxied; live candles are polled. |
| Saxo Bank | ❌ | Gateway serves no CORS for our origin (even 401s unreadable) → fully proxied. |
| PredictIt | ❌ | 200s carry no ACAO; rides the generic open-HTTP proxy with a 60s poll floor (their terms). |
| PancakeSwap | ⚠️ **intermittent — open decision** | Wired browser-DIRECT, but its CORS is **cache-dependent** (probed 2026-08-02). `explorer.pancakeswap.com` sits behind Cloudflare and the edge caches the token-chart response **without varying on `Origin`**: `cf-cache-status: MISS` reflects our origin correctly, `HIT` serves a copy with **no ACAO at all**. Both reproduce on demand (add a cache-buster to force a MISS). So a browser reading it direct gets an intermittent CORS failure depending purely on edge cache state — nothing we or the venue changed. Server-side reads are unaffected (no CORS involved), so the bot runtime is fine. **Fix not applied:** routing it through the open-HTTP proxy like the other no-CORS venues would make it reliable at the cost of proxy load — needs a call. `test/live/live-markets.test.ts` now asserts the origin is CORS-capable on a forced MISS rather than requiring ACAO on every response, so the suite reports a real closure instead of flapping with the cache. |
| OpenSky Network | ❌ | Keyless open-data (`kind: service`), probed 2026-08-02: `/api/states/all` reflects only its OWN origin, never ours, so it can never go browser-direct however keyless it is. Rides the generic open-HTTP proxy. Needs a lamin/lomin/lamax/lomax bounding box (the unbounded world query is huge) and anonymous access is capped near 400 req/day at 10s resolution. Asserted in `test/live/live-openData.test.ts`, where the no-CORS result is the *expected* outcome. |
| Uniswap | ❌ | Gateway enforces an **Origin allow-list** (app.uniswap.org, localhost dev origins; `https://nexow.ai` → 409 ForbiddenException). Not wired — spoofing Origin server-side would circumvent their access control. Venue stays coming_soon. |
| Dome | ❌ (unproven) | Error responses show `ACAO: *` but authenticated-success CORS unproven without a live key; keyed header `x-api-key` attached by the proxy. |
| Schwab / tastytrade / Tradovate / Robinhood Crypto | ❌ | Credential-shape reasons (OAuth refresh-token exchange, password-minted sessions, password+secret token mint, raw Ed25519 signing) — all server-side by design. |
| Weaviate / Pinecone / Milvus | ❌ | Same story as Qdrant: localhost/private hosts or clouds without CORS + key must stay off the wire → proxy-only. |
| MySQL / MongoDB / Snowflake / BigQuery | ❌ | Database connectors: wire protocols a browser can't speak and/or server-enforced read-only boundary → proxy-only (postgres/clickhouse posture). |

### Not a CORS/browser story (different kind of "local")

`interactive_brokers` (local Client Portal Gateway: browser → `localhost`),
`iqfeed` (local `IQConnect` socket), `rithmic` (proprietary binary), `lmax`
(FIX). These can't use the browser-direct toggle. (FXCM is now wired via its
Socket REST API and is listed in the blocked table above.)

---

## Security model — read before adding trading venues

Going direct means the credential is loaded into **browser-reachable** JS and
network calls (visible in DevTools, reachable by XSS or a malicious widget that
escapes its sandbox). This is only acceptable because Nexow is **BYOK with no
shared app secret** — the key is the user's own and already sits in plaintext in
IndexedDB (`nexow-connectors`). Going direct doesn't change *where* the secret
lives, with these gradations:

- **Safest: data-only providers** (Alpha Vantage, Polygon, Intrinio, Trading
  Economics) — read-only keys, often just a query param. Add freely.
- **Bearer-token venues** (OANDA, Deribit, TradeStation) — a scoped/expiring
  token is exposed, not a raw secret. Acceptable.
- **HMAC-secret venues** (Binance, BitMEX, Kraken, Alpaca's secret) — going direct
  requires the **raw signing secret** in browser JS to sign each request. This is
  a *downgrade* from the proxy, which keeps the raw secret server-side and sends
  only the computed signature upstream. **Prefer the proxy for these**, or use a
  WS API where signing still happens client-side but you've consciously accepted
  it. This is exactly why **Binance is intentionally proxy-only** in the wired set.

Rule of thumb: **never delete a proxy.** Direct is an additive, flag-gated
alternative, and venues can tighten CORS at any time.

---

## How to add a new direct-capable venue (recipe)

Assuming the venue already has a registry adapter in `providers.ts` and a Nitro
proxy in `server/api/connections/`:

1. **Verify CORS first** (see [probe recipe](#re-verifying-cors-probe-recipe)).
   Confirm the preflight allows your auth header(s) *and* the actual response
   carries `ACAO`. Don't trust docs or the matrix — re-probe.
2. **Add a transport** in `providers.ts` modeled on `oandaFetch`/`alpacaFetch`:
   - `if (connectorDirectEnabled('<key>')) { $fetch(venueUrl, { method, headers, body }) }`
   - `else { $fetch('/api/connections/<venue>', { ... }) }`
   - Route **all** of the venue's calls (reads, writes, `validate`, poll) through it.
   - Match the proxy's headers, but **trim any header the venue's preflight
     doesn't allow** (cf. Alpaca's `Content-Type`-only-on-writes).
3. **Register the flag key** in `DIRECT_FLAG_KEYS` (`<venueId>: '<key>'`). Add the
   key to the `useConnectorDirect` `_state` initial object and `FLAG_KEYS` derives
   automatically.
4. **UI is automatic** — `VenueDetail.vue` shows the toggle for any venue where
   `supportsDirect(venue.id)` is true. No component change needed.
5. **Verify**: `bun run test:ci test/utils/providers.test.ts ...` and
   `bun run typecheck`. Then flip the toggle in the connections panel and watch the
   Network tab hit the venue host instead of `/api/connections/<venue>`.

For **REST-blocked but WS-capable** venues (BitMEX, Binance spot), the "direct"
path is a WebSocket adapter, not a `*Fetch` swap — a larger change; design it as
its own subscribe path and still keep the proxy for REST.

---

## Re-verifying CORS (probe recipe)

CORS policy drifts. Re-run this before wiring a venue or trusting the matrix:

```bash
cors() {
  # $1=label  $2=method  $3=url  $4=comma-separated auth headers
  printf '### %s\n' "$1"
  curl -s -i -X OPTIONS "$3" -H 'Origin: http://localhost:3000' \
    -H "Access-Control-Request-Method: $2" \
    -H "Access-Control-Request-Headers: $4" --max-time 8 \
    | grep -iE '^HTTP|access-control-allow-(origin|headers|methods)'
  echo "-- actual:"
  curl -s -i -X "$2" "$3" -H 'Origin: http://localhost:3000' --max-time 8 \
    | grep -iE 'access-control-allow-origin' | head -1
}

# Example (OANDA reads):
cors "OANDA accounts" GET 'https://api-fxpractice.oanda.com/v3/accounts' 'authorization,accept-datetime-format'
```

Read it as: preflight must show `ACAO` (`*` or your origin) **and** an
`allow-headers` covering your auth header(s) (or `*`); the "actual" line must also
show `ACAO`. Missing either → blocked, keep the proxy.

---

## Backlog / candidates

Cleanest next additions (low/no security downside), once adapters exist:

- **Data providers** — Polygon.io, Trading Economics (read-only keys).
- **TradeStation** — bearer token, full CORS (mind the OAuth flow).
- **Polymarket** — CORS-open (wallet-signing model).

Proof-of-concept worth doing: **BitMEX over WebSocket** to validate the WS-direct
route for REST-blocked venues (also unlocks Binance-spot-via-WS).

Keep proxy-only: **Binance spot signed REST, Kraken, Coinbase** (CORS-blocked),
and any HMAC-secret venue where you don't want the raw secret in the browser.

---

## Open questions / future

- Promote the flag from a per-venue dev toggle to a first-class setting if "local
  mode" graduates from experiment (e.g. a `runtimeConfig.public` default for
  self-hosters, or a one-switch "prefer direct where possible").
- Decide a policy for HMAC-secret venues: never-direct, or direct-with-explicit-
  consent.
- WebSocket-direct adapters (BitMEX, Binance WS API) are a separate, larger
  workstream from the `*Fetch` REST swaps documented here.
