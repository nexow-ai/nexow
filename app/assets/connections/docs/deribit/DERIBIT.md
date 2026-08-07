# Deribit

Local reference for the Deribit API (v2) used in Nexow. Covers crypto
**derivatives** — options, perpetual swaps and dated futures — for market data,
account data and trading, with a full **Testnet (demo)** environment. Derived from
the official docs at [docs.deribit.com](https://docs.deribit.com/) and trimmed for
offline use.

## How Nexow exposes Deribit (read this first)

- **Instrument names** carry their own separators — pass them through as Deribit
  writes them:
  - Perpetual swap: `BTC-PERPETUAL`, `ETH-PERPETUAL`
  - Dated future: `BTC-29MAR24` (`{CCY}-DDMMMYY`)
  - Option: `BTC-29MAR24-50000-C` (`{CCY}-DDMMMYY-STRIKE-{C|P}`)
  - Spot: `BTC_USDC` (`{BASE}_{QUOTE}`)
  A bare currency (`BTC`, `eth`) is expanded to its perpetual (`BTC-PERPETUAL`).
- **Intervals** map to Deribit resolutions: `1m→1, 3m→3, 5m→5, 10m→10, 15m→15,
  30m→30, 1h→60, 2h→120, 3h→180, 6h→360, 12h→720, 1d→1D`. **Anything unmapped
  (`4h`, `8h`, `1w`, …) silently falls back to `60` (1h)**, as does an omitted
  interval.
- **Market data is keyless** — `ctx.data.history({ provider:'deribit', symbol:'BTC-PERPETUAL' })`
  and `subscribe(...)` work with no connection, and always read **live** public data
  even on a testnet connection. The `chart.trades` **WebSocket is browser-direct**,
  but **candle history is NOT**: `public/get_tradingview_chart_data` serves no
  `Access-Control-Allow-Origin`, so it rides a keyless passthrough on the Nitro
  proxy (no credentials involved). See "Routing & CORS".
- **Account data + trading need an API key** (client id + secret).
- **`takeProfit`/`stopLoss` are ignored** by `order()` — no bracket legs are sent.
- Use `ctx.data.account({ provider:'deribit' })`, `positions(...)`, `order(...)` and
  `closePosition(...)` exactly as for any broker. There is **no raw-REST surface** —
  the method table below is reference; a widget can only reach those six calls, and
  the proxy rejects any non-`private/` method except the candle one.

## Accounts (settlement currency)

Deribit segregates margin, balances and positions by **settlement currency**, so a
connection exposes one **account per currency** — `BTC`, `ETH`, `USDC`, `USDT` —
selected with the `account` param:

```js
ctx.data.account({ provider:'deribit', account:'USDC' })   // USDC wallet
ctx.data.positions({ provider:'deribit', account:'ETH' })  // ETH-settled positions
```

Omit `account` to use `BTC`.

## Sizing, settlement & P/L (important)

- **`units` map to Deribit's `amount`.** For **inverse / perpetual futures** (e.g.
  `BTC-PERPETUAL`) the amount is in **USD** (and must be a multiple of the
  instrument's `contract_size` — `10` USD for `BTC-PERPETUAL`). For **options and
  linear futures** the amount is in the **base coin** (BTC, ETH, …). Positive
  `units` = buy / long, negative = sell / short.
- Read `contract_size` and `min_trade_amount` from `public/get_instrument` when
  sizing precisely — they vary per instrument.
- Account `nav` is Deribit's `equity`, `balance` is cash, `unrealizedPL` is
  `session_upl`, `realizedPL` is `session_rpl`, `marginUsed` is `initial_margin`,
  `marginAvailable` is `available_funds`. **`openPositionCount` and `openTradeCount`
  are always 0** — Deribit's summary has no such field.
- Position **size is unsigned**; the `direction` field (`buy`/`sell`) carries the
  sign — Nexow derives signed `units` from it. Positions map
  `average_price → averagePrice`, `floating_profit_loss → unrealizedPL`,
  `realized_profit_loss → realizedPL`, `maintenance_margin → marginUsed`; rows with
  `size === 0` are dropped.

## Routing & CORS

Deribit's REST **is** mostly CORS-friendly (it echoes the page origin and whitelists
`Authorization`), and the live `chart.trades` **WebSocket** stream is read **straight
from the browser** with no key and no proxy.

**Candle history is the exception.** `public/get_tradingview_chart_data` answers 200
with **no `Access-Control-Allow-Origin` at all** (re-probed 2026-07-29; sibling public
methods such as `public/get_time` do reflect the origin), so the browser receives the
bytes and refuses to let JS read them. That one method therefore rides a **keyless
passthrough on the Nitro proxy** — no credentials are read, minted or forwarded on
that branch, and it is the proxy's only non-`private/` allow-listed method. Charts and
history always pin **live** public data (testnet candles are too thin to chart), even
on a testnet connection.

**Authenticated** calls (account / positions / orders) route through the Nitro
proxy `/api/connections/deribit`. Deribit auth is **OAuth2 client-credentials**: the
proxy exchanges the client id + secret for a short-lived bearer token, then calls
the `private/*` method. Doing the exchange server-side keeps the long-lived secret
from being held in the browser to mint tokens; the secret transits the proxy and is
never persisted.

## Environments (demo vs live)

A connection is either **Testnet (demo)** or **Live**, with separate API keys.

| Network        | REST base                    | WebSocket                       |
| -------------- | ---------------------------- | ------------------------------- |
| Testnet (demo) | `https://test.deribit.com`   | `wss://test.deribit.com/ws/api/v2`  |
| Live           | `https://www.deribit.com`    | `wss://www.deribit.com/ws/api/v2`   |

- Testnet sign-up + keys: <https://test.deribit.com/>

## Authentication

`POST /api/v2/public/auth` with `grant_type=client_credentials`, `client_id`,
`client_secret` returns an `access_token` (bearer) plus `expires_in`. Subsequent
`private/*` calls carry `Authorization: Bearer <access_token>`. The proxy mints a
fresh token per request, so token lifetime needs no client-side handling.

## Key methods (JSON-RPC 2.0)

All calls are `POST https://{host}/api/v2/{method}` with a JSON-RPC body
`{ jsonrpc:"2.0", id, method, params }`; the response is `{ result }` or
`{ error:{ code, message, data } }`.

| Purpose          | Method                          | Auth   |
| ---------------- | ------------------------------- | ------ |
| Candles/history  | `public/get_tradingview_chart_data` | public |
| Ticker           | `public/ticker`                 | public |
| Instruments      | `public/get_instruments`        | public |
| Account/margin   | `private/get_account_summary`   | signed |
| Positions        | `private/get_positions`         | signed |
| Buy / Sell       | `private/buy` · `private/sell`  | signed |
| Close position   | `private/close_position`        | signed |

`get_tradingview_chart_data` params: `instrument_name`, `start_timestamp`,
`end_timestamp` (ms), `resolution` (`1/3/5/10/15/30/60/120/180/360/720/1D`). It
returns parallel arrays: `ticks[]` (ms, candle start), `open[]`, `high[]`, `low[]`,
`close[]`, `volume[]`, `cost[]`, and a `status` (`ok` / `no_data`). Nexow spans
`(limit + 1) × resolutionSeconds` back from now; `limit` is clamped to 1…5000
(default 300), and `status: 'no_data'` yields an empty series.

Order params (`private/buy`/`sell` — chosen by the **sign of `units`**, `amount` is
`|units|`): `instrument_name`, `amount`, `type` (`market`/`limit`), `post_only:false`,
and for limits `price` + `time_in_force`
(`good_til_cancelled`/`immediate_or_cancel`/`fill_or_kill`/`good_til_day`; unmapped
→ `good_til_cancelled`). **`takeProfit`/`stopLoss` are ignored** — no bracket legs.
The response carries `result.order` (`order_id`, `order_state`, `filled_amount`,
`average_price`, `direction`, …) and `result.trades[]`; Nexow reads only `.order`,
maps `filled→filled`, `open`/`untriggered`/`triggered`→`pending`,
`rejected`/`cancelled` through, anything else → `unknown`, and falls back from
`average_price` to the limit `price` when nothing has filled. Close a position with
`private/close_position` (`type:'market'`); it is reduce-only and `params.side` is
ignored.

## Live stream (WebSocket)

Subscribe with JSON-RPC `public/subscribe` on `wss://www.deribit.com/ws/api/v2`:

```json
{ "jsonrpc":"2.0", "method":"public/subscribe", "id":1,
  "params": { "channels": ["chart.trades.BTC-PERPETUAL.1"] } }
```

Notifications arrive as `{ method:"subscription", params:{ channel, data } }` where
`data` is the forming candle: `tick` (ms, start), `open`, `high`, `low`, `close`,
`volume`, `cost`.

## Rate limits

Credit-based per sub-account; over-limit calls return error `10028
too_many_requests`. Your live limits are reported in the `limits` object of
`private/get_account_summary`.

## Reference

- API reference: <https://docs.deribit.com/>
- JSON-RPC over HTTP/WS: <https://docs.deribit.com/#json-rpc>
