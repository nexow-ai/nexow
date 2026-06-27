# Binance USD-M Futures REST API (`/fapi`)

Local reference for the [USDⓈ-M Futures API](https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info).
Perpetual and quarterly futures margined in USDT/USDC. Base URLs: live
`https://fapi.binance.com`, testnet `https://demo-fapi.binance.com`.

## Authentication

Identical scheme to Spot: `X-MBX-APIKEY` header; SIGNED requests append
`timestamp`, optional `recvWindow`, and `signature = HMAC_SHA256(queryString,
secret)`. The API key must have Futures permission enabled. Testnet uses a
**separate** key from live and from Spot testnet.

## Market data (NONE)

| Endpoint                        | Notes                                             |
| ------------------------------- | ------------------------------------------------- |
| `GET /fapi/v1/time`             | Server time.                                      |
| `GET /fapi/v1/exchangeInfo`     | Symbols + filters + rate limits.                  |
| `GET /fapi/v1/klines`           | Same shape as Spot klines.                        |
| `GET /fapi/v1/depth`            | Order book.                                       |
| `GET /fapi/v1/ticker/price`     | Mark/last price.                                  |
| `GET /fapi/v1/fundingRate`      | Funding-rate history.                             |

## Account, positions & trading (signed)

| Endpoint                          | Type      | Notes                                  |
| --------------------------------- | --------- | -------------------------------------- |
| `GET /fapi/v2/account`            | USER_DATA | `totalWalletBalance`, `totalMarginBalance` (NAV), `totalUnrealizedProfit`, `totalPositionInitialMargin`, `availableBalance`, `positions[]`. |
| `GET /fapi/v2/balance`            | USER_DATA | Per-asset wallet balances.             |
| `GET /fapi/v2/positionRisk`       | USER_DATA | `[{ symbol, positionAmt, entryPrice, unRealizedProfit, leverage, isolatedMargin }]`. |
| `POST /fapi/v1/order`             | TRADE     | Place an order (params below).         |
| `DELETE /fapi/v1/order`           | TRADE     | Cancel by `orderId`.                   |
| `GET /fapi/v1/openOrders`         | USER_DATA | Open orders.                           |
| `POST /fapi/v1/leverage`          | TRADE     | Change leverage for a symbol.          |
| `POST /fapi/v1/marginType`        | TRADE     | `ISOLATED` | `CROSSED`.                 |

### Order parameters (`POST /fapi/v1/order`)

- `symbol`, `side` (`BUY`/`SELL`), `type` (`MARKET`/`LIMIT`/`STOP`/`TAKE_PROFIT`…),
  `quantity` (contracts in base asset).
- `price` + `timeInForce` for `LIMIT`.
- `reduceOnly=true` to only reduce an existing position.
- `positionSide` (`BOTH` in one-way mode; `LONG`/`SHORT` in hedge mode).

Response: `orderId`, `status`, `executedQty`, `avgPrice`, `side`, `type`.

**Close a position:** send an opposite-side `MARKET` order for `|positionAmt|`
with `reduceOnly=true` (Nexow reads `positionRisk` first to size it).

`positionAmt` is signed: positive = long, negative = short.

## Rate limits

Weight-based per IP plus order-rate limits; `X-MBX-USED-WEIGHT-1m` and
`X-MBX-ORDER-COUNT-*` headers. `429` → back off; repeated → `418`.

## Official docs

- General info: <https://developers.binance.com/docs/derivatives/usds-margined-futures/general-info>
- Trade endpoints: <https://developers.binance.com/docs/derivatives/usds-margined-futures/trade/rest-api>
- Account/positions: <https://developers.binance.com/docs/derivatives/usds-margined-futures/account/rest-api>
