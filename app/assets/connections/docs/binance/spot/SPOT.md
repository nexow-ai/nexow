# Binance Spot REST API (`/api/v3`)

Local reference for the [Binance Spot REST API](https://developers.binance.com/docs/binance-spot-api-docs/rest-api).
Base URLs: live `https://api.binance.com`, testnet `https://testnet.binance.vision`
(testnet exposes only `/api` endpoints — no `/sapi`).

## Authentication

- Header: `X-MBX-APIKEY: <api key>`.
- SIGNED (`TRADE` / `USER_DATA`) requests append:
  - `timestamp` — request time in milliseconds.
  - `recvWindow` — optional, max 60000 (default 5000).
  - `signature` — `HMAC_SHA256(queryString, secretKey)` hex digest over all other
    params. RSA and Ed25519 keys are also supported; Nexow uses HMAC.
- Security types: `NONE`, `USER_DATA` (signed read), `TRADE` (signed write),
  `USER_STREAM` (listenKey, no signature).

## Market data (NONE)

| Endpoint                       | Notes                                              |
| ------------------------------ | -------------------------------------------------- |
| `GET /api/v3/ping`             | Connectivity test.                                 |
| `GET /api/v3/time`             | Server time (`serverTime`, ms).                    |
| `GET /api/v3/exchangeInfo`     | Symbols + filters (LOT_SIZE, PRICE_FILTER) + limits.|
| `GET /api/v3/klines`           | `symbol`, `interval`, `limit` (≤1000), `startTime`/`endTime`. Row = `[openTime, o, h, l, c, volume, closeTime, ...]`. |
| `GET /api/v3/depth`            | Order book; `limit` weight scales with depth.      |
| `GET /api/v3/ticker/price`     | Last price for `symbol` (or all).                  |
| `GET /api/v3/ticker/24hr`      | 24h rolling stats.                                 |

## Account & trading (signed)

| Endpoint                          | Type      | Notes                                  |
| --------------------------------- | --------- | -------------------------------------- |
| `GET /api/v3/account`             | USER_DATA | `balances: [{ asset, free, locked }]`, permissions. |
| `GET /api/v3/myTrades`            | USER_DATA | Trade history for a `symbol`.          |
| `POST /api/v3/order`              | TRADE     | Place an order (see params below).     |
| `POST /api/v3/order/test`         | TRADE     | Validate without sending.              |
| `DELETE /api/v3/order`            | TRADE     | Cancel by `orderId` / `origClientOrderId`. |
| `GET /api/v3/order`               | USER_DATA | Query an order's status.               |
| `GET /api/v3/openOrders`          | USER_DATA | Open orders for a `symbol`.            |
| `DELETE /api/v3/openOrders`       | TRADE     | Cancel all open orders on a `symbol`.  |

### Order parameters (`POST /api/v3/order`)

- `symbol` — e.g. `BTCUSDT`.
- `side` — `BUY` | `SELL`.
- `type` — `MARKET`, `LIMIT`, `STOP_LOSS`, `TAKE_PROFIT`, `LIMIT_MAKER`, …
- `quantity` — base-asset amount (respect the symbol's `LOT_SIZE` stepSize).
- `price` + `timeInForce` (`GTC`/`IOC`/`FOK`) — required for `LIMIT`.
- MARKET BUY may instead use `quoteOrderQty` to spend a quote amount.

Response (`FULL`): `orderId`, `status` (`NEW`/`FILLED`/`PARTIALLY_FILLED`/
`CANCELED`/`REJECTED`/`EXPIRED`), `executedQty`, `cummulativeQuoteQty`,
`fills: [{ price, qty, commission }]`.

**Closing a spot "position"** means selling the held base asset — Spot has no
position/leverage concept. Nexow's `closePosition` market-sells the full free
base balance.

## Rate limits

Weight-based per IP; `exchangeInfo.rateLimits` lists `REQUEST_WEIGHT`, `ORDERS`,
`RAW_REQUESTS`. Track `X-MBX-USED-WEIGHT-1m`. `429` → back off; repeated → `418`.

## Official docs

- REST API: <https://developers.binance.com/docs/binance-spot-api-docs/rest-api>
- Request security: <https://developers.binance.com/docs/binance-spot-api-docs/rest-api/request-security>
- Testnet: <https://developers.binance.com/docs/binance-spot-api-docs/testnet/general-info>
