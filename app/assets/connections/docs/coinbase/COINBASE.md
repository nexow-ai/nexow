# Coinbase (Advanced Trade)

Local reference for the Coinbase Advanced Trade API used in Nexow. US-regulated
spot crypto: candles, account balances and trading. Derived from the official
documentation and cleaned for offline use.

## API surface

| Surface | Base URL | Description |
| --- | --- | --- |
| **Advanced Trade** | `api.coinbase.com` | Candles, accounts, order placement (`/api/v3/brokerage/`). |

All calls route through the Nexow Nitro proxy (`/api/connections/coinbase`):
Coinbase serves no CORS headers for our origin, and every request must carry a
short-lived **ES256 JWT** signed with the user's EC private key — minted
server-side so the raw key never goes anywhere but Coinbase.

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
  `1h→ONE_HOUR`, `2h→TWO_HOUR`, `6h→SIX_HOUR`, `1d→ONE_DAY`.

## Trading (`/api/v3/brokerage/`)

- **Accounts:** `GET /api/v3/brokerage/accounts?limit=250` →
  `{ accounts: [ { uuid, currency, available_balance: { value, currency }, hold: { value } } ] }`.
  Wallets are per-currency, not one trading account; Nexow presents a single
  synthetic `spot` account (USD-denominated). Stablecoin balances (USD, USDC,
  USDT, DAI, PYUSD) are treated as cash; other holdings as long pseudo-positions.
- **Place order:** `POST /api/v3/brokerage/orders` with
  `{ client_order_id, product_id, side: 'BUY'|'SELL', order_configuration }`.
  Market: `{ market_market_ioc: { base_size } }`; limit:
  `{ limit_limit_gtc: { base_size, limit_price, post_only } }`. The response acks
  asynchronously — `{ success, success_response: { order_id, product_id } }` with no
  fill detail — so Nexow reports the order as `pending`.
- **Close position:** spot has no position; Nexow market-sells the full available
  base balance.

## External references

- [Advanced Trade API](https://docs.cdp.coinbase.com/advanced-trade/docs/welcome)
- [Authentication (CDP keys / JWT)](https://docs.cdp.coinbase.com/advanced-trade/docs/auth)
- [Candles](https://docs.cdp.coinbase.com/advanced-trade/reference/retailbrokerageapi_getcandles)
