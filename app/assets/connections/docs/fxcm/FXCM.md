# FXCM

Local reference for the FXCM Socket REST API as used in Nexow. Derived from the official documentation and cleaned for offline use.

## API surfaces

| Surface | Base URL | Description |
| --- | --- | --- |
| **REST API** | `api-demo.fxcm.com` (demo) / `api.fxcm.com` (live) | Candles, trading tables (account, positions, orders) and order execution. |

Authentication uses a **persistent access token** generated from [Trading Station Web](https://tradingstation.fxcm.com/) → User Account → Token Management. Every request carries `Authorization: Bearer <socket_id><token>`, where `socket_id` is the session id from a socket.io (engine.io) handshake. Nexow's proxy performs the handshake per request, so callers only supply the token. Demo and live tokens are distinct.

**Routing: FXCM is FULLY proxy-only.** There is no browser-direct path even for charts — FXCM's preflight doesn't whitelist `Authorization`, and the socket.io session must be minted server-side. Every call goes through `/api/connections/fxcm`, which accepts GET/POST and only paths beginning `/trading/` or `/candles/`; the browser-direct toggle is shown locked off.

**Capabilities:** `ctx.data.history(...)`, `subscribe(...)`, `account(...)`, `positions(...)`, `order(...)`, `closePosition(...)`. There is no raw-REST surface. Live candles **poll** the candles endpoint (3s for `m1`/`m5`, 8s for other minute periods, 15s otherwise). One token may reach several accounts (`multiAccount`); target one with the optional `account` field.

> ⚠️ **Trading gotchas.** (1) `closePosition` ignores `side` — `close_all_for_symbol` flattens *every* open trade on the symbol, both longs and shorts. (2) A market order's status is reported as `filled` unconditionally (FXCM returns no fill detail), and its `units` is the *requested* size, not a confirmed fill — re-read `positions()` for the truth. (3) Sizes round to whole 1K lots (`max(1, round(|units|/1000))`), so any `units` under 1500 becomes one 1,000-unit lot. (4) `takeProfit`/`stopLoss` ride as absolute `limit`/`stop` rates, not pips (`is_in_pips: 'false'`).

## Symbols

- **FX** — `BASE/QUOTE`, e.g. `EUR/USD`, `GBP/JPY`, `XAU/USD` (a `/` separates the pair; `EURUSD`/`EUR_USD` are also accepted).
- **Index / commodity CFDs** — bare tickers, e.g. `US30`, `GER30`, `USOil`.

Candles are addressed internally by an integer `offer_id`, resolved from the Offers table (`get_model?models=Offer`) — Nexow handles this mapping; callers pass the symbol.

## Candles (historical data)

- `GET /candles/{offer_id}/{period}?num={n}` → `{ candles: [ [time, bidOpen, bidClose, bidHigh, bidLow, askOpen, askClose, askHigh, askLow, tickQty] ] }`.
- Nexow charts the **mid price** (bid/ask average) per OHLC field, with `tickQty` as volume; `time` is an epoch (seconds).
- **Period** ids: `m1`, `m5`, `m15`, `m30`, `H1`, `H2`, `H3`, `H4`, `H6`, `H8`, `D1`, `W1`, `M1`. Nexow maps `1m→m1, 5m→m5, 15m→m15, 30m→m30, 1h→H1, 2h→H2, 3h→H3, 4h→H4, 6h→H6, 8h→H8, 1d→D1, 1w→W1, 1M→M1`. **Anything unmapped falls back to `H1`**, and an omitted interval defaults to `1h`.
- `num` is clamped to 1…10,000 (default 300).

## Trading tables (`get_model`)

`GET /trading/get_model?models=Account&models=OpenPosition&…` returns each requested table as a top-level array (`accounts`, `open_positions`, `offers`, …).

- **Account:** `accounts[]` → `{ accountId, accountName, balance, equity, usableMargin, usdMr, grossPL, dayPL, … }`. `equity` is NAV, `usdMr` is margin used, `usableMargin` is available margin, `grossPL` is floating P/L. One token may reach several accounts (`multiAccount`). Nexow reports **`currency` as a hardcoded `'USD'`** (FXCM's table carries no currency field) and **`realizedPL` as always 0**; `openPositionCount`/`openTradeCount` are both the open-position count.
- **Open positions:** `open_positions[]` → `{ tradeId, currency, isBuy, amountK, open, grossPL, usedMargin }`. `amountK` is the size in thousands of base units; Nexow reports signed `units = amountK × 1000` (negative for sells).

## Trading (order execution)

Amounts are in **lots of 1K base units**. Nexow converts the contract's signed `units` to `amount` (= `max(1, round(|units| / 1000))`) and puts the direction in `is_buy`.

- **Market order:** `POST /trading/open_trade` with `{ account_id, symbol, is_buy: 'true'|'false', amount, order_type: 'AtMarket', time_in_force: 'FOK', is_in_pips: 'false', stop?, limit? }`. Optional `stop`/`limit` attach protective exits as absolute rates.
- **Limit (entry) order:** `POST /trading/create_entry_order` with `{ account_id, symbol, is_buy, amount, rate: price, order_type: 'Entry', time_in_force: 'GTC', is_in_pips: 'false' }`.
- **Close position:** `POST /trading/close_all_for_symbol` with `{ account_id, forSymbol: 'true', symbol, order_type: 'AtMarket', time_in_force: 'GTC' }` closes every open trade for the symbol.

Responses are shaped `{ response: { executed, error }, data }`; `executed: false` signals a rejected request (Nexow surfaces `error`).

### Gotchas

- **`closePosition` ignores `side`.** `close_all_for_symbol` flattens *every* open trade on the symbol — both longs and shorts — so a hedged book is fully closed even when only one side was requested. The returned `units` is the NET size read from `OpenPosition` just before the call, and `price` is the first matching trade's entry (not a fill price).
- **A market order's status is reported as `filled` unconditionally.** `open_trade` returns no fill detail, so Nexow assumes an `AtMarket`/`FOK` order filled; entry (limit) orders report `pending`. The returned `units` is the *requested* size rounded to whole 1K lots, not a confirmed fill. Re-read `positions()` if you need the truth.
- **Sizes are rounded to whole lots**: `amount = max(1, round(|units| / 1000))`, so `units` below 1500 all become 1 lot (1,000 base units).
- Per-position `realizedPL` is always 0.

## External references

- [FXCM Socket REST API specification](https://fxcm-rest.readthedocs.io/en/latest/socketrestapispecs.html)
- [FXCM RestAPI on GitHub](https://github.com/fxcm/RestAPI)
