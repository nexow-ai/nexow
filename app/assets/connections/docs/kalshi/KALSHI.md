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

A Kalshi API key has two parts, both collected at connect: an **API key id**
(UUID, sent as `KALSHI-ACCESS-KEY`) and the **RSA private key** (PEM) generated
alongside it. `/portfolio` calls are signed RSA-PSS over
`timestamp_ms + METHOD + path` (path includes `/trade-api/v2`, excludes the query
string) and carry `KALSHI-ACCESS-KEY` / `-TIMESTAMP` / `-SIGNATURE`.

Signing happens server-side in the proxy, never in widget code. Public market-data
endpoints need no key at all, so **charts work unconnected**.

## Symbols

A symbol is a **market ticker** in the form `SERIES-EVENT-STRIKE`, e.g.
`KXBTCD-25JUN3017-T100000`. The **series ticker** (the prefix before the first
dash, `KXBTCD`) is derived automatically — a widget only ever passes the market
ticker. Tickers are upper-cased.

> **Market tickers EXPIRE**, and the widget surface has no discovery call: the
> adapter exposes `history`/`subscribe`/`account`/`positions`/`order`/`closePosition`
> only — there is **no `ctx.data.venueGet()`** for Kalshi, so `/markets` and
> `/events` are unreachable from generated code. Never hardcode a dated ticker as
> a widget's only symbol: take it from the user (or from a held position via
> `ctx.data.positions()`), and render a clear empty state when a ticker returns no
> candles.

## Candles (market data)

`GET /series/{series}/markets/{ticker}/candlesticks?start_ts={s}&end_ts={s}&period_interval={m}`
→ `{ candlesticks: [ { end_period_ts, price: {…}, yes_bid: {…}, yes_ask: {…}, volume_fp } ] }`.

**Payload shape (changed in 2026).** The OHLC sub-objects (`price`, `yes_bid`,
`yes_ask`) no longer carry the legacy integer-**cent** fields
`{open, high, low, close}` — they now carry **dollar STRINGS** under `*_dollars`,
e.g. `price: { open_dollars: "0.4400", close_dollars: "0.4900", … }`, and volume
arrives as `volume_fp: "14455.58"`. The adapter reads `*_dollars` (×100 → cents)
with the legacy fields as fallback, so **`ctx.data.history()` still returns cents
(0–100)** either way. Only raw-payload code needs to care; when it does, read
`close_dollars` (a string in 0…1), not `close`.

- **Nexow candles are in CENTS** (0–100). Chart them as-is and the axis reads as
  implied probability %. Divide by 100 for a 0–1 probability.
- `end_period_ts` is unix **seconds**; `start_ts`/`end_ts` are unix seconds.
- **period_interval** is in **minutes** and accepts only `1`, `60`, `1440`. Nexow
  maps `1m→1, 1h→60, 1d→1440` and snaps other intervals to the nearest bucket
  (anything ≤1 minute → 1, ≥1 day → 1440, everything between → 60).
- In a period with no trades, `price` is null; Nexow falls back to the
  **yes_bid / yes_ask midpoint** per field so the series stays continuous. A
  period with no price AND no quote on either side is dropped, so the returned
  candle count is often **less** than `limit`.
- Volume: the adapter prefers `volume_fp` (a fractional-contract **string**) over
  the legacy integer `volume`.
- Live updates are **polled** off this same endpoint (Kalshi's WebSocket needs a
  signed auth handshake even for public channels): ~15s for 1-minute candles,
  ~60s otherwise. Public unsigned GETs are additionally coalesced + briefly
  cached by the Nexow proxy.

### Two counter-intuitive things about candlesticks

Both were verified live and both make a perfectly healthy market look dead:

1. **A period only appears once it has COMPLETED.** Kalshi's most liquid markets
   (e.g. the hourly `KXBTCD` strikes) exist for only 60 minutes, so asking for
   `period_interval=60` (Nexow's `1h`) returns **zero rows** for exactly the
   markets people trade, while quiet day-long strikes return stale ones. Use
   `interval: '1m'` to read a live market live.
2. **`volume_fp` is `"0.00"` on every OPEN market.** Cumulative volume only lands
   after settlement. To rank markets by real trading use the **market** row's
   `volume_24h_fp` / `open_interest_fp` (from `GET /markets?status=open&series_ticker=…`),
   never `volume`/`volume_fp`.

## Trading & account (`/portfolio`)

- **Balance:** `GET /portfolio/balance` → `{ balance }` (cents). Nexow reports it
  in dollars.
- **Positions:** `GET /portfolio/positions` → `{ market_positions: [ { ticker,
  position, market_exposure, realized_pnl } ] }`. `position` is net contracts,
  signed: **positive = long YES, negative = long NO**. `market_exposure` /
  `realized_pnl` are in cents. Flat rows (`position === 0`) are dropped.

- **Place order:** `POST /portfolio/orders` with
  `{ ticker, action: 'buy'|'sell', side: 'yes'|'no', count, type: 'market'|'limit',
  client_order_id, yes_price?|no_price? }` → `{ order: { order_id, status } }`.
  Nexow maps the generic signed `units`: **units > 0 → buy YES, units < 0 → buy
  NO**; a limit `price` (cents) lands on `yes_price`/`no_price` by side. Status
  `executed`→filled, `resting`/`pending`→pending, `canceled`→cancelled.
- **Close position:** Nexow reads the open position and **sells the held side**
  (yes if long, no if short) as a market order.

### Normalized field semantics — MIND THE UNITS

Kalshi has no cost-basis or margin concept, so the shared `AccountSummary` /
`Position` fields are filled as follows. **Units are mixed on purpose** — do not
assume one currency scale across a row:

| Field | Meaning here |
| --- | --- |
| `account.currency` | always `'USD'` |
| `account.balance` / `marginAvailable` | cash, **dollars** (`balance / 100`) |
| `account.marginUsed` | summed market exposure, **dollars** |
| `account.nav` | `balance + exposure` — an approximation, not a Kalshi-reported NAV |
| `account.unrealizedPL` | **always 0** — Kalshi's positions payload carries no open P&L |
| `account.realizedPL` | summed `realized_pnl`, **dollars** |
| `account.openTradeCount` | **always 0** (`openPositionCount` is the real count) |
| `position.units` | net contracts, signed (+ YES / − NO) |
| `position.averagePrice` | **CENTS** per contract (`market_exposure` ÷ abs(contracts)) — the only cents field in the row |
| `position.marginUsed` | market exposure, **dollars** |
| `position.unrealizedPL` | **always 0** — never render as "break-even" |
| `position.realizedPL` | **dollars** |

## External references

- [Authentication / API keys](https://docs.kalshi.com/getting_started/api_keys)
- [API documentation](https://docs.kalshi.com/)
