# Coinbase (Advanced Trade)

Local reference for the Coinbase Advanced Trade API used in Nexow. US-regulated
spot crypto: candles, account balances and trading. Derived from the official
documentation and cleaned for offline use.

## API surface

| Surface | Base URL | Description |
| --- | --- | --- |
| **Advanced Trade REST** | `api.coinbase.com` | Candles, accounts, order placement (`/api/v3/brokerage/`). |
| **Advanced Trade WebSocket** | `wss://advanced-trade-ws.coinbase.com` | Public `ticker` stream — the live-candle source. |

**Routing (two transports).** Every **REST** call routes through the Nexow Nitro
proxy (`/api/connections/coinbase`, which allows GET/POST/DELETE on
`/api/v3/brokerage/` paths only): Coinbase serves no CORS headers for our origin,
and every request must carry a short-lived **ES256 JWT** signed with the user's EC
private key — minted server-side so the raw key never goes anywhere but Coinbase.
The **live stream is browser-direct** over the public, unauthenticated `ticker`
WebSocket (no CORS preflight, no key, no proxy). That is why the "connect directly"
toggle stays locked off: it would route the *keyed* calls, which can't go direct.

**Capabilities:** `ctx.data.history(...)`, `subscribe(...)`, `account(...)`,
`positions(...)`, `order(...)`, `closePosition(...)`. There is no raw-REST surface.
A Coinbase connection is **required for all six**, including `subscribe` — the
stream itself is keyless, but history (which the chart also needs) is not, so the
adapter gates both.

> ⚠️ **Gotchas.** Spot only — there is no margin, position or P/L data: `account()`
> and `positions()` return **0 for `unrealizedPL`, `realizedPL`, `marginUsed` and
> every position's `averagePrice`**. `order()` always reports `pending` with the
> *requested* units (Coinbase acks asynchronously) and **ignores `tif`,
> `takeProfit` and `stopLoss`**. `closePosition()` market-sells only the
> `available_balance` of the base asset — coins on `hold` (open resting orders) are
> **not** closed. Live candles are synthesized from ticks, so their **`volume` is
> always 0**.

## Auth (CDP API key)

A Coinbase **Cloud Developer Platform** key has two parts, both collected at
connect:

- **API key name** — `organizations/{org_id}/apiKeys/{key_id}`.
- **Private key (PEM)** — an EC (`prime256v1`) private key, `-----BEGIN EC PRIVATE KEY-----`.

Each request gets a fresh JWT (`exp` 120s) whose `uri` claim binds it to the exact
`METHOD api.coinbase.com /path` (no query string), sent as `Authorization: Bearer`.
These keys are **live only** — there is no sandbox/paper environment.

## Symbols

Product ids are `BASE-QUOTE`, e.g. `BTC-USD`, `ETH-USD`, `SOL-USD`. Nexow accepts
`BTC/USD` and `BTC_USD` too (normalized to a dash).

## Candles (market data)

`GET /api/v3/brokerage/products/{product_id}/candles?start={unixSec}&end={unixSec}&granularity={G}`
→ `{ candles: [ { start, low, high, open, close, volume } ] }`. `start` is a unix
**seconds** string; candles come **newest-first** (Nexow sorts ascending). Max
**350** candles per request.

- **Granularity** `G`: `ONE_MINUTE`, `FIVE_MINUTE`, `FIFTEEN_MINUTE`,
  `THIRTY_MINUTE`, `ONE_HOUR`, `TWO_HOUR`, `SIX_HOUR`, `ONE_DAY`. Nexow maps
  `1m→ONE_MINUTE`, `5m→FIVE_MINUTE`, `15m→FIFTEEN_MINUTE`, `30m→THIRTY_MINUTE`,
  `1h→ONE_HOUR`, `2h→TWO_HOUR`, `6h→SIX_HOUR`, `1d→ONE_DAY`. **Anything unmapped
  (`4h`, `12h`, `1w`, …) silently falls back to `ONE_HOUR`**, as does an omitted
  interval — the chart will show hourly bars, not an error.
- `start`/`end` are computed as `now - limit × granularitySeconds` … `now`;
  `limit` is clamped to 1…350 (default 300).

## Live candles (WebSocket)

Coinbase has **no candle channel**, so `subscribe()` opens
`wss://advanced-trade-ws.coinbase.com`, sends
`{ type:'subscribe', product_ids:[<product>], channel:'ticker' }` (unauthenticated —
singular `channel`, no JWT) and **synthesizes** the in-progress candle by folding
price ticks into a bucket of the requested interval length. Consequences:

- **Synthesized candles always carry `volume: 0`** — the `ticker` channel has no
  per-interval volume. Only REST history candles have real volume.
- The bucket resets whenever a tick crosses into a new interval; there is no
  backfill, so the very first bar after connect opens at the current price.
- The socket auto-reconnects with capped exponential backoff.

## Trading (`/api/v3/brokerage/`)

- **Accounts:** `GET /api/v3/brokerage/accounts?limit=250` →
  `{ accounts: [ { uuid, currency, available_balance: { value, currency }, hold: { value } } ] }`.
  Wallets are per-currency, not one trading account; Nexow presents a single
  synthetic `spot` account (USD-denominated). Stablecoin balances (USD, USDC,
  USDT, DAI, PYUSD) are treated as cash; other holdings as long pseudo-positions
  with `symbol = <ASSET>-USD` and quantity `available_balance + hold`.
  **Field caveats:** `balance`, `nav` and `marginAvailable` are all the same cash
  total; `openPositionCount` is the held-asset count; and **`unrealizedPL`,
  `realizedPL`, `marginUsed`, `openTradeCount` are always 0** — as are every
  position's `averagePrice`, `unrealizedPL`, `realizedPL` and `marginUsed`
  (Coinbase exposes no per-wallet cost basis).
- **Place order:** `POST /api/v3/brokerage/orders` with
  `{ client_order_id, product_id, side: 'BUY'|'SELL', order_configuration }`.
  Market: `{ market_market_ioc: { base_size } }`; limit:
  `{ limit_limit_gtc: { base_size, limit_price, post_only: false } }`. `base_size`
  is `|units|` and `side` comes from the sign. The response acks asynchronously —
  `{ success, success_response: { order_id, product_id } }` with no fill detail — so
  Nexow **always** reports `pending` with the *requested* units and no price. A
  rejection (`success: false` / `error_response`) is thrown, not returned.
  **`params.tif` and `params.takeProfit`/`stopLoss` are ignored** — market orders
  are always IOC and limit orders always GTC, with no bracket legs.
- **Close position:** spot has no position; Nexow market-sells the full
  `available_balance` of the base asset (note: **`hold` is excluded here**, so an
  asset with open resting orders closes only the free part) and throws when it is 0.

## External references

- [Advanced Trade API](https://docs.cdp.coinbase.com/advanced-trade/docs/welcome)
- [Authentication (CDP keys / JWT)](https://docs.cdp.coinbase.com/advanced-trade/docs/auth)
- [Candles](https://docs.cdp.coinbase.com/advanced-trade/reference/retailbrokerageapi_getcandles)
