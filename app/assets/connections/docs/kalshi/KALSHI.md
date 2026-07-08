# Kalshi

Local reference for the Kalshi Trade API v2 used in Nexow: event-contract
candlesticks, account balance, positions and trading. Kalshi is a CFTC-regulated
**prediction market** — binary YES/NO contracts on real-world outcomes
(elections, economic prints, weather, sports, crypto price levels). Each contract
trades **1–99 ¢** and settles at **0 ¢ (NO)** or **100 ¢ (YES)**, so a price is
the market-implied **probability**.

## API surface

| Surface | Base URL | Description |
| --- | --- | --- |
| **REST (live)** | `api.elections.kalshi.com/trade-api/v2` | Markets, candlesticks, portfolio, orders. |
| **REST (demo)** | `demo-api.kalshi.co/trade-api/v2` | Mock-funds sandbox (separate account at demo.kalshi.co). |

Kalshi's REST sends **no CORS headers** for our origin, so every call — even
keyless market data — routes through the Nexow Nitro proxy
(`/api/connections/kalshi`). There is **no browser-direct mode**: private calls are
signed with your RSA private key, which is held only server-side per request.

## Auth (API key)

A Kalshi API key has two parts, both collected at connect:

- **API key id** — a UUID identifying the key (`KALSHI-ACCESS-KEY`).
- **RSA private key** — the PEM private key generated alongside it.

Private requests (everything under `/portfolio`) are signed by building the string
`timestamp_ms + METHOD + path` — where `path` includes the `/trade-api/v2` prefix
and **excludes** the query string — and signing it with **RSA-PSS** (SHA-256, MGF1
SHA-256, salt length = digest length), base64-encoded. Three headers carry the
proof: `KALSHI-ACCESS-KEY`, `KALSHI-ACCESS-TIMESTAMP` (the ms epoch signed) and
`KALSHI-ACCESS-SIGNATURE`. Public market-data endpoints accept these headers but
**don't require them**, so charts work with no key.

## Symbols

A symbol is a **market ticker** in the form `SERIES-EVENT-STRIKE`, e.g.
`KXBTCD-25JUN3017-T100000`. The **series ticker** (the prefix before the first
dash, `KXBTCD`) is derived automatically — a widget only ever passes the market
ticker. Tickers are upper-cased.

## Candles (market data)

`GET /series/{series}/markets/{ticker}/candlesticks?start_ts={s}&end_ts={s}&period_interval={m}`
→ `{ candlesticks: [ { end_period_ts, price: {open,high,low,close}, yes_bid: {…}, yes_ask: {…}, volume } ] }`.

- **Prices are in cents** (1–99). Nexow charts a Kalshi candle in cents, so the
  axis reads as implied probability (0–100).
- `end_period_ts` is unix **seconds**; `start_ts`/`end_ts` are unix seconds.
- **period_interval** is in **minutes** and accepts only `1`, `60`, `1440`. Nexow
  maps `1m→1, 1h→60, 1d→1440` and snaps other intervals to the nearest.
- In a period with no trades, `price` is null; Nexow falls back to the
  **yes_bid / yes_ask midpoint** per field so the series stays continuous.
- Live updates are **polled** off this same endpoint (Kalshi's WebSocket needs a
  signed auth handshake even for public channels).

## Trading & account (`/portfolio`)

- **Balance:** `GET /portfolio/balance` → `{ balance }` (cents). Nexow reports it
  in dollars.
- **Positions:** `GET /portfolio/positions` → `{ market_positions: [ { ticker,
  position, market_exposure, realized_pnl } ] }`. `position` is net contracts,
  signed: **positive = long YES, negative = long NO**. `market_exposure` /
  `realized_pnl` are in cents.
- **Place order:** `POST /portfolio/orders` with
  `{ ticker, action: 'buy'|'sell', side: 'yes'|'no', count, type: 'market'|'limit',
  client_order_id, yes_price?|no_price? }` → `{ order: { order_id, status } }`.
  Nexow maps the generic signed `units`: **units > 0 → buy YES, units < 0 → buy
  NO**; a limit `price` (cents) lands on `yes_price`/`no_price` by side. Status
  `executed`→filled, `resting`/`pending`→pending, `canceled`→cancelled.
- **Close position:** Nexow reads the open position and **sells the held side**
  (yes if long, no if short) as a market order.

## External references

- [Authentication / API keys](https://docs.kalshi.com/getting_started/api_keys)
- [API documentation](https://docs.kalshi.com/)
