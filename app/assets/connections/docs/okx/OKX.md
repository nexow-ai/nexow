# OKX

Local reference for the OKX v5 API used in Nexow. Covers crypto **Spot** and
**derivatives** (perpetual swaps, dated futures) for market data, account data
and trading, with a **Demo (simulated) trading** mode. Derived from the
official docs at [okx.com/docs-v5](https://www.okx.com/docs-v5/en/) and
trimmed for offline use.

## How Nexow exposes OKX (read this first)

- **Symbols** are dash-separated, uppercase instrument ids: `BTC-USDT` (spot),
  `BTC-USDT-SWAP` (perpetual), `BTC-USDT-240329` (dated future). Other
  separators (`/`, `_`, space) are converted to dashes; a concatenated
  `BTCUSDT` is split on a known quote suffix (`USDT`, `USDC`, `USD`, `BTC`,
  `ETH`, `OKB`, `EUR`, `TRY`, `BRL`, longest match first). Defaults to
  `BTC-USDT`.
- **Bars are case-sensitive**: minutes are lowercase, hours/days UPPERCASE —
  `1m, 3m, 5m, 15m, 30m, 1H, 2H, 4H, 1D`. Nexow maps interval strings
  `1m,3m,5m,15m,30m,1h,2h,4h,1d` to those bars; anything else falls back to
  `1H`.
- **Market data is keyless** — `ctx.data.history({ provider:'okx', symbol:'BTC-USDT' })`
  and `subscribe(...)` work with no connection (live public data).
- **Account data + trading need an API key** (key + secret + passphrase). One
  OKX credential reaches **one unified account** — no per-market key pairs and
  no `account` selector.
- Use `ctx.data.account({ provider:'okx' })`, `positions(...)`, `order(...)`
  and `closePosition(...)` exactly as for any broker.

## Routing & CORS

OKX's public REST is CORS-friendly (`/api/v5/market/*` echoes our origin in
`Access-Control-Allow-Origin`), so **candle history and the live WebSocket
stream run browser-direct**, no proxy, no key — exactly like Binance. Signed
account/trading calls (`OK-ACCESS-SIGN` HMAC) route through the Nitro proxy
`/api/connections/okx` (allow-listed to the `/api/v5/account/` and
`/api/v5/trade/` prefixes) so the secret never signs in the browser. Demo
trading reuses the **same host** with an added `x-simulated-trading: 1`
header — no separate network to route around.

## Environments (demo vs live)

A connection is either **Demo (simulated trading)** or **Live** — both reach
`https://www.okx.com`; only the `x-simulated-trading` header (added by the
proxy when `environment !== 'live'`) differs. Charts/history always use live
public data. Get a demo API key from the OKX app: **Trade → Demo Trading →
(user icon) → Demo Trading API → Create Demo Trading API Key** (a live key
also works against the demo header, but a dedicated demo key is recommended).

## Authentication

Every signed request carries four headers, computed server-side in the proxy:

- `OK-ACCESS-KEY` — the API key id.
- `OK-ACCESS-SIGN` — `base64(HMAC-SHA256(secret, timestamp + METHOD + requestPath + body))`,
  where `requestPath` **includes the query string** and `body` is the exact
  JSON string sent (empty for GET).
- `OK-ACCESS-TIMESTAMP` — ISO-8601 UTC with milliseconds (e.g.
  `2020-12-08T09:08:57.715Z`), the same string signed.
- `OK-ACCESS-PASSPHRASE` — the passphrase set when the key was created (sent
  as-is, not HMAC'd).

The secret and passphrase transit the proxy and are never persisted or
logged.

## Key REST endpoints

| Purpose               | Endpoint                          | Auth   |
| ---------------------- | --------------------------------- | ------ |
| Candles/history         | `GET /api/v5/market/candles`      | public |
| Account balance         | `GET /api/v5/account/balance`     | signed |
| Account config (uid)    | `GET /api/v5/account/config`      | signed |
| Positions                | `GET /api/v5/account/positions`   | signed |
| Place order               | `POST /api/v5/trade/order`        | signed |
| Close position (derivs) | `POST /api/v5/trade/close-position` | signed |

`/market/candles` params: `instId`, `bar`, `limit` (Nexow clamps to 1–300,
default 300). Response rows are **newest-first** strings `[ts(ms), o, h, l, c,
vol, volCcy, volCcyQuote, confirm]` — Nexow reverses them to ascending and
uses only `o/h/l/c/vol`.

Order params (`/trade/order`): `instId`, `tdMode` (`cash` for spot, `cross`
for derivatives), `side` (`buy`/`sell`, from the sign of `units`), `ordType`
(`limit`/`market`), `sz` (absolute `units`, string), `px` (limit price). Spot
**market** orders add `tgtCcy: 'base_ccy'` — OKX otherwise sizes spot market
buys in the **quote** currency. The ack (`data[0]`) carries `ordId` and a
per-order `sCode`/`sMsg` with no fill detail, so a successful order is
`'pending'` (a non-`'0'` `sCode` maps to `'rejected'`).

`closePosition`: for derivatives, reads the live position (`mgnMode`,
`posSide`) and calls `/trade/close-position` (reduce-only, market). For spot,
"closing" means market-selling the available base-currency balance via
`/trade/order`.

Account mapping: `balance = totalEq - upl` (equity minus open P&L), `nav =
totalEq`, `unrealizedPL = upl`, `marginUsed = imr`, `marginAvailable = adjEq`.
Position mapping: in **net** mode `pos` is signed; in **long/short (hedge)**
mode `pos` is unsigned and `posSide` carries the sign; `averagePrice = avgPx`,
`unrealizedPL = upl`, `realizedPL = realizedPnl`, `marginUsed = margin ?? imr`.

## Rate limits

Weight/request-count based per endpoint category (e.g. market candles: 20
requests / 2s per instrument). Back off on non-`'0'` `code` responses that
indicate throttling.

## Gotchas

- Bar strings are case-sensitive — `1H` not `1h` for the hour bar; getting
  the case wrong silently 400s.
- `okxIsDerivative` just checks whether the instrument id has more than 2
  dash-separated segments (`BASE-QUOTE-SWAP`, `BASE-QUOTE-YYMMDD`) — that's
  what routes an order to `tdMode:'cross'` vs `'cash'` and selects the
  close-position path.
- One credential = one unified account; there is no `account` param like
  Binance/Deribit.
- Demo mode is a **header**, not a separate host — don't build a
  `demo-www.okx.com`-style URL.

## Reference

- API reference: <https://www.okx.com/docs-v5/en/>
- Demo trading: sign in at <https://www.okx.com/> → Trade → Demo Trading
