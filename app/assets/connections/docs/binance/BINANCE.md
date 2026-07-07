# Binance

Local reference for the Binance APIs used in Nexow. Covers crypto **Spot** and
**USD-M (USDⓈ-margined) Futures** for market data, account data and trading, with
a full **Testnet (demo)** environment. Derived from the official docs at
[developers.binance.com](https://developers.binance.com) and trimmed for offline use.

## How Nexow exposes Binance (read this first)

- **Symbols** are concatenated, uppercase, no separator: `BTCUSDT`, `ETHUSDT`.
- **Intervals:** `1m, 5m, 15m, 30m, 1h, 4h, 1d` (Binance kline intervals).
- **Market data is keyless** — `ctx.data.history({ provider:'binance', symbol:'BTCUSDT' })`
  and `subscribe(...)` work with no connection (live public Spot data).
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

Charts/history always use **live** public Spot data (testnet candles are thin).
Account/positions/orders use the connection's selected environment.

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

Order params: `symbol`, `side` (BUY/SELL), `type` (MARKET/LIMIT), `quantity`;
LIMIT also needs `price` + `timeInForce` (GTC). Close a USD-M position with an
opposite-side `MARKET` order carrying `reduceOnly=true`.

## Rate limits

Weight-based per IP. Responses carry `X-MBX-USED-WEIGHT-<interval>` and order
counters; `429` = back off, repeated `429` → `418` (temporary IP ban).

## Reference

- Spot REST: [spot/SPOT.md](spot/SPOT.md)
- USD-M Futures REST: [futures/USDM-FUTURES.md](futures/USDM-FUTURES.md)
- Official: <https://developers.binance.com/docs/binance-spot-api-docs> ·
  <https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info>
