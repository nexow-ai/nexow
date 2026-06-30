# FXCM

Local reference for the FXCM Socket REST API as used in Nexow. Derived from the official documentation and cleaned for offline use.

## API surfaces

| Surface | Base URL | Description |
| --- | --- | --- |
| **REST API** | `api-demo.fxcm.com` (demo) / `api.fxcm.com` (live) | Candles, trading tables (account, positions, orders) and order execution. |

Authentication uses a **persistent access token** generated from [Trading Station Web](https://tradingstation.fxcm.com/) → User Account → Token Management. Every request carries `Authorization: Bearer <socket_id><token>`, where `socket_id` is the session id from a socket.io (engine.io) handshake. Nexow's proxy performs the handshake per request, so callers only supply the token. Demo and live tokens are distinct.

## Symbols

- **FX** — `BASE/QUOTE`, e.g. `EUR/USD`, `GBP/JPY`, `XAU/USD` (a `/` separates the pair; `EURUSD`/`EUR_USD` are also accepted).
- **Index / commodity CFDs** — bare tickers, e.g. `US30`, `GER30`, `USOil`.

Candles are addressed internally by an integer `offer_id`, resolved from the Offers table (`get_model?models=Offer`) — Nexow handles this mapping; callers pass the symbol.

## Candles (historical data)

- `GET /candles/{offer_id}/{period}?num={n}` → `{ candles: [ [time, bidOpen, bidClose, bidHigh, bidLow, askOpen, askClose, askHigh, askLow, tickQty] ] }`.
- Nexow charts the **mid price** (bid/ask average) per OHLC field, with `tickQty` as volume; `time` is an epoch (seconds).
- **Period** ids: `m1`, `m5`, `m15`, `m30`, `H1`, `H2`, `H3`, `H4`, `H6`, `H8`, `D1`, `W1`, `M1`. Nexow maps `1m→m1`, `5m→m5`, `15m→m15`, `30m→m30`, `1h→H1`, `4h→H4`, `1d→D1`, `1w→W1`.
- `num` may range from 1 to 10,000.

## Trading tables (`get_model`)

`GET /trading/get_model?models=Account&models=OpenPosition&…` returns each requested table as a top-level array (`accounts`, `open_positions`, `offers`, …).

- **Account:** `accounts[]` → `{ accountId, accountName, balance, equity, usableMargin, usdMr, grossPL, dayPL, … }`. `equity` is NAV, `usdMr` is margin used, `usableMargin` is available margin, `grossPL` is floating P/L. One token may reach several accounts (`multiAccount`).
- **Open positions:** `open_positions[]` → `{ tradeId, currency, isBuy, amountK, open, grossPL, usedMargin }`. `amountK` is the size in thousands of base units; Nexow reports signed `units = amountK × 1000` (negative for sells).

## Trading (order execution)

Amounts are in **lots of 1K base units**. Nexow converts the contract's signed `units` to `amount` (= `round(|units| / 1000)`).

- **Market order:** `POST /trading/open_trade` with `{ account_id, symbol, is_buy: 'true'|'false', amount, order_type: 'AtMarket', time_in_force: 'FOK', is_in_pips: 'false', stop?, limit? }`. Optional `stop`/`limit` attach protective exits as absolute rates.
- **Limit (entry) order:** `POST /trading/create_entry_order` with `{ account_id, symbol, is_buy, amount, rate: price, order_type: 'Entry', time_in_force: 'GTC', is_in_pips: 'false' }`.
- **Close position:** `POST /trading/close_all_for_symbol` with `{ account_id, forSymbol: 'true', symbol, order_type: 'AtMarket', time_in_force: 'GTC' }` closes every open trade for the symbol.

Responses are shaped `{ response: { executed, error }, data }`; `executed: false` signals a rejected request (Nexow surfaces `error`).

## External references

- [FXCM Socket REST API specification](https://fxcm-rest.readthedocs.io/en/latest/socketrestapispecs.html)
- [FXCM RestAPI on GitHub](https://github.com/fxcm/RestAPI)
