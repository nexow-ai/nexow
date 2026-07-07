# Kraken Futures

Local reference for the Kraken **Futures** API used in Nexow: candles, account,
positions and trading. Kraken Futures is a **separate platform** from spot — its own
host, symbols and signing scheme — so one Kraken connection holds a separate Futures
key-pair. Derived from the official documentation and cleaned for offline use.

## API surface

| Surface | Base URL | Description |
| --- | --- | --- |
| **Charts** | `futures.kraken.com/api/charts/v1/` | OHLC candle history (public, keyless). |
| **Derivatives** | `futures.kraken.com/derivatives/api/v3/` | Accounts, positions, order placement (signed). |
| **WebSocket** | `futures.kraken.com/ws/v1` | Live `candles_trade_<res>` stream (public, keyless). |
| **Demo** | `demo-futures.kraken.com` | Testnet network with its own keys. |

All REST calls route through the Nexow Nitro proxy (`/api/connections/kraken` with
`market: "futures"`): Kraken serves no usable CORS headers, so even keyless charts
are proxied. The live chart streams **browser-direct** over the public WebSocket.

## Auth (Futures API key)

A Futures key has two parts (public **API key** + base64 **private key**), managed
separately from spot keys. Private requests are signed with
`Authent = base64(HMAC-SHA512(base64decode(secret), SHA256(postData + nonce + endpointPath)))`,
where `endpointPath` excludes the `/derivatives` prefix (e.g. `/api/v3/sendorder`)
and `postData` is the urlencoded params (nonce **not** included). Sent as headers
`APIKey`, `Nonce`, `Authent`. Futures has a **demo** network (`demo-futures.kraken.com`)
with its own keys; pick it via the connection's environment selector.

## Symbols

Futures symbols are used verbatim (upper-cased): `PI_XBTUSD` (inverse perpetual),
`PF_XBTUSD` (flexible/linear perpetual), `FI_XBTUSD_YYMMDD` / `FF_XBTUSD_YYMMDD`
(dated). The `PI_`/`PF_`/`FI_`/`FF_` prefix is how Nexow routes data to the Futures
market.

## Candles (market data)

`GET /api/charts/v1/trade/{symbol}/{resolution}?from={unixSec}&to={unixSec}` →
`{ candles: [ { time, open, high, low, close, volume } ] }`. `time` is unix
**milliseconds**; OHLCV are strings. **resolution**: `1m, 5m, 15m, 30m, 1h, 4h, 12h,
1d, 1w` (Nexow maps `1m→1m … 1d→1d, 1w→1w`).

Live stream: subscribe to feed `candles_trade_<res>`
(`{ event: "subscribe", feed: "candles_trade_1m", product_ids: ["PF_XBTUSD"] }`).
Each frame carries `candle: { time (ms), open, high, low, close, volume }`.

## Trading (`/derivatives/api/v3/`)

- **Accounts:** `GET /derivatives/api/v3/accounts` → `{ accounts: { flex: { currency,
  balanceValue, portfolioValue, initialMargin, availableMargin, totalUnrealized,
  pnl } } }`. Nexow reads the multi-collateral **flex** wallet: `balanceValue` →
  balance, `portfolioValue` → NAV, `totalUnrealized` → unrealized P&L, `initialMargin`
  → margin used, `availableMargin` → margin available.
- **Positions:** `GET /derivatives/api/v3/openpositions` → `{ openPositions: [ { side,
  symbol, price, size } ] }`. Units are signed by side; `price` is the entry price.
- **Place order:** `POST /derivatives/api/v3/sendorder` with
  `{ orderType: 'mkt'|'lmt', symbol, side: 'buy'|'sell', size, limitPrice? }` →
  `{ sendStatus: { order_id, status, orderEvents } }`. Status maps `placed/
  untouched/partiallyFilled → pending`, `filled → filled`, `cancelled → cancelled`,
  otherwise `rejected`; fill price is averaged from EXECUTION events.
- **Close position:** Nexow reads the open position's size and sends a `reduceOnly`
  market order on the opposite side.

## External references

- [Futures REST API](https://docs.kraken.com/api/docs/futures-api/trading/get-instruments)
- [Futures authentication](https://docs.kraken.com/api/docs/guides/futures-rest-auth)
- [Futures charts (OHLC)](https://docs.kraken.com/api/docs/futures-api/charts/candles)
- [Futures WebSocket — candles](https://docs.kraken.com/api/docs/futures-api/websocket/candles-trade)
