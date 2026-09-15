# Binance

Local reference for the Binance APIs used in Nexow. Covers crypto **Spot** and
**USD-M (USDⓈ-margined) Futures** for market data, account data and trading, with
a full **Testnet (demo)** environment. Derived from the official docs at
[developers.binance.com](https://developers.binance.com) and trimmed for offline use.

## How Nexow exposes Binance (read this first)

- **Symbols** are concatenated, uppercase, no separator: `BTCUSDT`, `ETHUSDT`.
  Separators you type (`BTC/USDT`, `btc-usdt`) are stripped.
- **Intervals** are passed to Binance **verbatim** — there is no mapping table and
  **no fallback**: every Binance kline interval works (`1s, 1m, 3m, 5m, 15m, 30m,
  1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1M`), and anything else is an upstream error
  rather than a silent downgrade. An omitted interval defaults to `1h`.
- **Market data is keyless** — `ctx.data.history({ provider:'binance', symbol:'BTCUSDT' })`
  and `subscribe(...)` work with no connection (live public Spot data). Both are
  **browser-direct** (no proxy): history is
  `GET https://data-api.binance.vision/api/v3/klines` (`limit` clamped 1…1000,
  default 300) and the live stream is
  `wss://data-stream.binance.vision/ws/<symbol>@kline_<interval>` with auto-reconnect.
  Those are Binance's [market-data-only](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md)
  hosts — `api.binance.com` returns HTTP 451 from restricted locations (US /
  GitHub-hosted runners). USD-M charts still read `fapi.binance.com`.
- **Capabilities:** `history`, `subscribe`, `account`, `positions`, `order`,
  `closePosition`. There is **no raw-REST surface** — the endpoint table below is
  reference for what the proxy *routes*; a widget cannot cancel or list orders.

> ⚠️ **`history()`/`subscribe()` always read the LIVE SPOT book**, even when the
> widget targets `account: 'usdm'` or a testnet connection. A symbol listed only on
> USD-M futures fails with Binance's "Invalid symbol"; for a symbol on both, the
> chart is the spot price while the position is the perp. Chart symbols that exist
> on Spot. `order()`/`closePosition()`, by contrast, route by the selected
> **account**, never by the symbol.
- **Account data + trading need an API key.** A Binance connection can reach two
  markets, each surfaced as an **account** the widget selects with `account`:
  - `account: 'spot'` → Spot market
  - `account: 'usdm'` → USD-M perpetual futures
  Omit `account` to use the connection's default (the first market discovered).
- Use `ctx.data.account({ provider:'binance', account:'usdm' })`,
  `positions(...)`, `order(...)` and `closePosition(...)` exactly as for any broker.
  Spot has no margin/positions concept, so on `account:'spot'` the account shows
  the USDT cash balance and `positions()` lists held (non-stable) assets.

## Environments (demo vs live)

A connection is either **Testnet (demo)** or **Live**. Testnet uses separate API
keys per market (enter a Futures key in the optional Futures fields); a single
live key usually reaches both markets at once.

| Market   | Demo / Testnet                    | Live                       |
| -------- | --------------------------------- | -------------------------- |
| Spot     | `https://testnet.binance.vision`  | `https://api.binance.com`  |
| USD-M    | `https://demo-fapi.binance.com`   | `https://fapi.binance.com` |

Charts/history always use **live** public **Spot** data (testnet candles are thin) —
see the warning above. Account/positions/orders use the connection's selected
environment.

- Spot testnet sign-up + keys: <https://testnet.binance.vision/>
- Futures testnet sign-up + keys: USD-M Futures testnet portal.

## Authentication

- Header `X-MBX-APIKEY: <api key>` on every signed request.
- **SIGNED** endpoints (account, positions, orders) need an `HMAC-SHA256`
  `signature` over the query string, plus `timestamp` (ms) and optional
  `recvWindow` (default 5000). Signing happens server-side in the Nitro proxy
  `/api/connections/binance` — the secret never reaches the widget.
- Security types: `NONE` (ping/time/exchangeInfo/klines/ticker/depth),
  `USER_DATA` (account/positions/order queries), `TRADE` (place/cancel orders).

## Key REST endpoints

| Purpose          | Spot                       | USD-M Futures              | Auth      |
| ---------------- | -------------------------- | -------------------------- | --------- |
| Server time      | `GET /api/v3/time`         | `GET /fapi/v1/time`        | NONE      |
| Exchange info    | `GET /api/v3/exchangeInfo` | `GET /fapi/v1/exchangeInfo`| NONE      |
| Klines/candles   | `GET /api/v3/klines`       | `GET /fapi/v1/klines`      | NONE      |
| Account/balances | `GET /api/v3/account`      | `GET /fapi/v2/account`     | USER_DATA |
| Positions        | — (asset balances)         | `GET /fapi/v2/positionRisk`| USER_DATA |
| Place order      | `POST /api/v3/order`       | `POST /fapi/v1/order`      | TRADE     |
| Cancel order     | `DELETE /api/v3/order`     | `DELETE /fapi/v1/order`    | TRADE     |
| Open orders      | `GET /api/v3/openOrders`   | `GET /fapi/v1/openOrders`  | USER_DATA |

The proxy (`/api/connections/binance`) accepts GET/POST/DELETE and rejects any path
that doesn't start with `/api/` (spot) or `/fapi/` (futures) for the requested market.

Order params: `symbol`, `side` (BUY/SELL — from the sign of `units`), `type`
(MARKET/LIMIT), `quantity` (`|units|`); LIMIT also needs `price` + `timeInForce`
(default `GTC`). **`order()` routes by the connection's selected account, not by the
symbol** — `account:'spot'` posts to `/api/v3/order` and `account:'usdm'` to
`/fapi/v1/order`. Close a USD-M position with an opposite-side `MARKET` order
carrying `reduceOnly=true` (Nexow reads `/fapi/v2/positionRisk` first and throws if
there is nothing open). On **spot**, `closePosition` means market-selling the whole
**free** base balance (`baseAsset` derived by stripping a known quote suffix:
FDUSD/USDT/USDC/TUSD/BUSD/USD/BTC/ETH/BNB/EUR/TRY).

### Field-mapping caveats

- **Spot `account()`** has no margin/NAV concept: `balance` and `nav` are both the
  USDT free+locked total, `marginAvailable` is USDT *free*, `openPositionCount` is
  the count of non-stablecoin assets held, and **`unrealizedPL`, `realizedPL`,
  `marginUsed`, `openTradeCount` are always 0**.
- **Spot `positions()`** are pseudo-positions: every non-stablecoin balance as a
  `long` with `symbol = <ASSET>USDT` and **`averagePrice`, `unrealizedPL`,
  `realizedPL`, `marginUsed` all 0** (Binance exposes no spot cost basis).
  Stablecoins (USDT/USDC/BUSD/FDUSD/TUSD) are treated as cash and excluded.
- **Futures `account()`**: `totalWalletBalance → balance`, `totalMarginBalance → nav`,
  `totalUnrealizedProfit → unrealizedPL`, `totalPositionInitialMargin → marginUsed`,
  `availableBalance → marginAvailable`; **`realizedPL` is always 0**.
- **Futures `positions()`**: `marginUsed` prefers `isolatedMargin` then
  `initialMargin`; **`realizedPL` is always 0**.
- **Order results**: `units` are signed by `side`, quantity prefers `executedQty`
  over `origQty`, and `price` is the average fill (futures `avgPrice`, else the
  weighted `fills[]`, else `cummulativeQuoteQty / executedQty`) — `undefined` until
  filled.

## Rate limits

Weight-based per IP. Responses carry `X-MBX-USED-WEIGHT-<interval>` and order
counters; `429` = back off, repeated `429` → `418` (temporary IP ban).

## Reference

- Spot REST: [spot/SPOT.md](spot/SPOT.md)
- USD-M Futures REST: [futures/USDM-FUTURES.md](futures/USDM-FUTURES.md)
- Official: <https://developers.binance.com/docs/binance-spot-api-docs> ·
  <https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info>
