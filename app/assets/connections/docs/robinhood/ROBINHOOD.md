# Robinhood

**Crypto-only** account, live quotes, and trading via the OFFICIAL Robinhood
Crypto API (docs.robinhood.com/crypto/trading). The unofficial equities API is
deliberately never touched — it's unsanctioned, breaks accounts, and has no
stable contract, so this connector does not do stocks/options/ETFs despite the
catalog listing them as Robinhood asset classes generally.

## Auth (Ed25519 request signing)

A connection collects an **API key** plus its paired **base64 Ed25519 private
key** (32-byte seed, or the 64-byte nacl "secret key" `seed||publicKey` form —
both accepted), both generated together in the Robinhood API portal. Every
request is signed server-side over:

```
message = api_key + timestamp + path + method + body
```

— `path` **includes the query string**, `body` is the exact transmitted JSON
string (`''` for GET), `timestamp` is unix **seconds** (valid ±30s window).
Three headers carry the proof: `x-api-key`, `x-timestamp`, `x-signature`
(base64 Ed25519 signature). The raw private key must never sit in browser JS,
so signing happens exclusively in `server/utils/robinhood.ts`.

## Routing

**Proxy-only** — every call routes through `/api/connections/robinhood`. Signing
requires the raw Ed25519 private key; it stays server-side by design.

## Endpoints/methods used

| Purpose | Endpoint | Notes |
| --- | --- | --- |
| Account discovery | `GET /api/v1/crypto/trading/accounts/` | → `{ account_number, buying_power, buying_power_currency }`; also the credential check |
| Holdings | `GET /api/v1/crypto/trading/holdings/` | → `{ results: [{ asset_code, total_quantity, quantity_available_for_trading }] }` |
| Quote | `GET /api/v1/crypto/marketdata/best_bid_ask/?symbol=` | → `{ results: [{ symbol, price, bid_inclusive_of_sell_spread, ask_inclusive_of_buy_spread }] }`; `symbol` repeats for batch reads |
| Place order | `POST /api/v1/crypto/trading/orders/` | Market/limit, long-only |

### Order body

```json
{
  "client_order_id": "<uuid>",
  "symbol": "BTC-USD",
  "side": "buy" | "sell",
  "type": "market" | "limit",
  "market_order_config": { "asset_quantity": <abs qty> },
  "limit_order_config": { "asset_quantity": <abs qty>, "limit_price": <number>, "time_in_force": "gtc" }
}
```

Crypto is fractional — quantities are **not truncated** to integers. Every
order needs a unique `client_order_id` (a fresh UUID per call). Response
`{ id, state, average_price, filled_asset_quantity }`: no `id` → `rejected`;
`state` maps `filled → filled`, `canceled/cancelled → cancelled`,
`failed/rejected → rejected`, anything else → `pending`.

### Holdings → Position mapping

`GET /api/v1/crypto/trading/holdings/` carries **no cost basis and no mark
price** — `averagePrice`, `unrealizedPL`, and `realizedPL` are always 0
(honestly omitted, not guessed). Robinhood crypto is **long-only**:
`side` is always `'long'` (or `'flat'` at zero units); there is no short
position to close (`closePosition` with `side: 'short'` returns immediately
with `reason: 'Robinhood crypto is long-only — no short position to close'`).
`closePosition` sells `quantity_available_for_trading` (not raw
`total_quantity`) — funds settling from a very recent buy are excluded by the
venue and won't be included in the flatten quantity.

### Account summary

NAV is `balance` (buying power) + a **best-effort** mark of held quantities: one
batched `best_bid_ask` read across all held asset codes, folded into
`holdingsValue`. If that quote read fails, NAV silently falls back to cash-only
rather than failing the whole account fetch. `unrealizedPL` is always 0 (no
cost basis available); `marginUsed` is always 0 (crypto is unlevered).

## Environments

None — one host, `trading.robinhood.com`. No sandbox/paper environment.

## Gotchas

- **No native candle history.** `fetchHistory` always throws — Robinhood
  serves only a point-in-time `best_bid_ask` quote, no OHLC endpoint. `subscribe`
  **synthesizes** live candles by polling the mid price and folding ticks into
  interval buckets (same technique as LMAX) — charts build forward from connect
  time, not from history, and synthesized bars **always carry `volume: 0`**.
  Never expect `history()` to return data for `robinhood`.
- **Symbols**: dash-separated crypto pairs against USD, uppercased —
  `btc`/`BTCUSD`/`BTC/USD`/`btc-usd` all normalize to `BTC-USD`; a bare asset
  code gets `-USD` appended.
- **Crypto-only, despite the catalog.** `connections_venues.json` lists
  `equities`/`indices`/`etp` as asset classes for the general Robinhood brand,
  but this adapter implements **only** the crypto surface — do not write widget
  code assuming stock/options data or trading works here.
- **multiAccount is false** — one connection is one account; there's no
  `connectionId`/`account` selection to make.
- Poll cadence for the synthesized-candle quote stream: 3s for ≤1min buckets,
  5s for ≤30min, 10s above.

## External references

- [Robinhood Crypto Trading API](https://docs.robinhood.com/crypto/trading/)
