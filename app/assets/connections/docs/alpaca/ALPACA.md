# Alpaca

Local reference for the Alpaca APIs used in Nexow. Derived from the official documentation and cleaned for offline use.

## API surfaces

| Surface | Base URL | Description |
| --- | --- | --- |
| **Trading API** | `paper-api.alpaca.markets` (paper) / `api.alpaca.markets` (live) | Account, positions, order placement and position close (`/v2/`). |
| **Market Data API** | `data.alpaca.markets` (paper *and* live) | Historical bars for US equities and crypto (`/v2/stocks/`, `/v1beta3/crypto/`). |

All requests authenticate with two headers — `APCA-API-KEY-ID` and `APCA-API-SECRET-KEY` — generated from the Alpaca dashboard. Paper and live keys are distinct; paper keys only reach the paper trading host.

## Symbols

- **Equities** — plain ticker, e.g. `AAPL`, `SPY`, `TSLA`.
- **Crypto** — `BASE/QUOTE`, e.g. `BTC/USD`, `ETH/USD` (a `/` marks a crypto symbol; `BTC-USD` is also accepted).

## Bars (market data)

- **Equities:** `GET /v2/stocks/{symbol}/bars?timeframe={tf}&limit={n}&feed=iex` → `{ bars: [ { t, o, h, l, c, v } ] }`. Free plans use the `iex` feed (`sip` requires a paid subscription).
- **Crypto:** `GET /v1beta3/crypto/us/bars?symbols={BASE/QUOTE}&timeframe={tf}&limit={n}` → `{ bars: { "BTC/USD": [ { t, o, h, l, c, v } ] } }`.
- **Timeframe** units: `1Min`…`59Min`, `1Hour`…`23Hour`, `1Day`, `1Week`, `1Month`. Nexow maps `1m→1Min`, `5m→5Min`, `15m→15Min`, `1h→1Hour`, `4h→4Hour`, `1d→1Day`. Bar `t` is an RFC3339 timestamp.

## Trading (Trading API, `/v2/`)

- **Account:** `GET /v2/account` → `{ account_number, currency, cash, equity, last_equity, buying_power, … }`. One key reaches exactly one account.
- **Positions:** `GET /v2/positions` → `[ { symbol, qty, side, avg_entry_price, unrealized_pl, … } ]` (`qty` is negative for shorts).
- **Place order:** `POST /v2/orders` with `{ symbol, qty, side: 'buy'|'sell', type: 'market'|'limit', time_in_force, limit_price? }`. Equity orders may add `take_profit`/`stop_loss` legs (`order_class: 'bracket'|'oto'`); crypto does not support bracket orders.
- **Close position:** `DELETE /v2/positions/{symbol}` liquidates the whole position and returns the closing order.

## External references

- [Alpaca Trading API](https://docs.alpaca.markets/reference/)
- [Alpaca Market Data API](https://docs.alpaca.markets/reference/stockbars)
- [Authentication](https://docs.alpaca.markets/docs/getting-started)
