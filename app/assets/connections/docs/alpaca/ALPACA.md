# Alpaca

Local reference for the Alpaca APIs used in Nexow. Derived from the official documentation and cleaned for offline use.

## API surfaces

| Surface | Base URL | Description |
| --- | --- | --- |
| **Trading API** | `paper-api.alpaca.markets` (paper) / `api.alpaca.markets` (live) | Account, positions, order placement and position close (`/v2/`). |
| **Market Data API** | `data.alpaca.markets` (paper *and* live) | Historical bars for US equities and crypto (`/v2/stocks/`, `/v1beta3/crypto/`). |

All requests authenticate with two headers — `APCA-API-KEY-ID` and `APCA-API-SECRET-KEY` — generated from the Alpaca dashboard. Paper and live keys are distinct; paper keys only reach the paper trading host.

**Routing:** proxy by default (`/api/connections/alpaca`, which allows GET/POST/DELETE/PATCH on `/v2/` and `/v1beta3/` paths only). Alpaca is also **browser-direct capable** (`ACAO: *`, both APCA headers whitelisted) behind the `nexow:alpaca-direct` flag; in that mode `Content-Type` is sent only on writes, because the data host's preflight rejects it.

**Capabilities:** `ctx.data.history(...)`, `subscribe(...)`, `account(...)`, `positions(...)`, `order(...)`, `closePosition(...)`. There is no raw-REST surface, so widgets can only reach the endpoints below. Live candles **poll** the bars endpoint (2s for `1Min`/`2Min`, 5s for other minute frames, 15s otherwise) — Alpaca's streaming API is not used. One key = one account, so there is no `account` selector.

> ⚠️ **Field caveats.** Alpaca exposes no aggregate P/L, so `account().unrealizedPL` is the **equity delta vs the prior close** (`equity - last_equity`) and `realizedPL`, `openPositionCount`, `openTradeCount` are **always 0**; every position's `realizedPL` and `marginUsed` are 0 too. `takeProfit`/`stopLoss` become bracket/OTO legs on **equities only** — on crypto they are **silently dropped**. Equity bars are always the free **`iex`** feed.

## Symbols

- **Equities** — plain ticker, e.g. `AAPL`, `SPY`, `TSLA`.
- **Crypto** — `BASE/QUOTE`, e.g. `BTC/USD`, `ETH/USD` (a `/` marks a crypto symbol; `BTC-USD` is also accepted).

## Bars (market data)

- **Equities:** `GET /v2/stocks/{symbol}/bars?timeframe={tf}&limit={n}&feed=iex` → `{ bars: [ { t, o, h, l, c, v } ] }`. Nexow **always** sends `feed=iex` (free plans; `sip` requires a paid subscription), so bars are IEX-only.
- **Crypto:** `GET /v1beta3/crypto/us/bars?symbols={BASE/QUOTE}&timeframe={tf}&limit={n}` → `{ bars: { "BTC/USD": [ { t, o, h, l, c, v } ] } }`.
- **Timeframe** units: `1Min`…`59Min`, `1Hour`…`23Hour`, `1Day`, `1Week`, `1Month`. Nexow maps `1m→1Min, 2m→2Min, 5m→5Min, 10m→10Min, 15m→15Min, 30m→30Min, 1h→1Hour, 2h→2Hour, 4h→4Hour, 6h→6Hour, 8h→8Hour, 12h→12Hour, 1d→1Day, 1w→1Week, 1M→1Month`. **Anything unmapped falls back to `1Min`**, and an omitted interval defaults to `1m`. Bar `t` is an RFC3339 timestamp.
- `limit` is clamped to 1…5000 (default 300); only one page is fetched — `next_page_token` is not followed.

## Trading (Trading API, `/v2/`)

- **Account:** `GET /v2/account` → `{ account_number, currency, cash, equity, last_equity, buying_power, … }`. One key reaches exactly one account. Nexow maps `cash → balance`, `equity → nav`, `buying_power → marginAvailable`, `maintenance_margin ?? initial_margin → marginUsed`. Alpaca exposes no aggregate P/L, so **`unrealizedPL` is the equity delta vs the prior close** (`equity - last_equity`) and **`realizedPL`, `openPositionCount`, `openTradeCount` are always 0** — don't present them as real figures.
- **Positions:** `GET /v2/positions` → `[ { symbol, qty, side, avg_entry_price, unrealized_pl, … } ]` (`qty` is negative for shorts). Per-position **`realizedPL` and `marginUsed` are always 0** (Alpaca doesn't return them here).
- **Place order:** `POST /v2/orders` with `{ symbol, qty, side: 'buy'|'sell', type: 'market'|'limit', time_in_force, limit_price? }`. `units` are signed (positive = buy) and `qty` is their absolute value. Default `time_in_force` is `gtc` for crypto and `day` for equities. Equity orders may add `take_profit`/`stop_loss` legs (`order_class: 'bracket'|'oto'`); **crypto silently drops `takeProfit`/`stopLoss`** because Alpaca rejects bracket orders there.
- **Close position:** `DELETE /v2/positions/{symbol}` liquidates the whole position and returns the closing order. A position is one-sided, so `side` is ignored.
- **Order status** maps `filled→filled`, `canceled`/`expired`→`cancelled`, `rejected→rejected`, everything else (`new`/`accepted`/`partially_filled`/…) → `pending`.

## External references

- [Alpaca Trading API](https://docs.alpaca.markets/reference/)
- [Alpaca Market Data API](https://docs.alpaca.markets/reference/stockbars)
- [Authentication](https://docs.alpaca.markets/docs/getting-started)
