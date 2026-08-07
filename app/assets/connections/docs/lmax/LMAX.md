# LMAX Exchange

FX, metals and equity-index venue (LMAX Group). Two surfaces:

- **Public market data** via the **LMAX Public Data API** — a free, **keyless** JSON
  REST + WebSocket surface called **straight from the browser** (CORS `*`, no key, no
  Nexow server).
- **Trading + account state** via the **LMAX Account API** — add an API key (client
  key id + secret) to place/close orders and read positions and balances.

True historical candles are only available over FIX / LMAX's legacy Java/.NET API
(neither browser-reachable), so charts are built from the live trade stream:
**`history()` returns a single seed bar**, and live candles are synthesized from
ticks so their **`volume` is always 0**.

`account()` reports the **largest wallet only** and leaves **`unrealizedPL`,
`realizedPL` and `marginUsed` at 0**, as does every position; `order()` ignores
`takeProfit`/`stopLoss`.

## Hosts

- **Public data:** `https://public-data-api.london-demo.lmax.com` (LMAX's FX / metals
  / index instruments, live prices). Crypto lives on a separate venue — see **LMAX Digital**.
- **Account API:** `https://account-api.london-demo.lmax.com` (demo) /
  `https://account-api.london.lmax.com` (live).

## Symbols

`instrument_id` is a lowercase, hyphenated slug; the human `symbol` field is the
slash form. This connector accepts either (and `eurusd` / `EUR_USD` too — a bare
6-letter token is split 3/3; anything else is lower-cased with separators collapsed
to hyphens).

> ⚠️ **The public-data host carries exactly FIVE instruments — nothing else.**
> Any other id (`gbp-usd`, `usd-chf`, `ger30`, …) 404s and the widget charts
> nothing. Verified live against `/v1/instruments`.

| You type | instrument_id | symbol |
| --- | --- | --- |
| `eur-usd`, `EUR/USD`, `eurusd` | `eur-usd` | EUR/USD |
| `usd-jpy` | `usd-jpy` | USD/JPY |
| `xau-usd` | `xau-usd` | XAU/USD (gold) |
| `xti-usd` | `xti-usd` | XTI/USD (WTI crude) |
| `uk100` | `uk100` | UK100 (FTSE index) |

> ⚠️ **All five are SESSION-BOUND.** Outside their trading session (weekends
> especially) `/v1/ticker/{id}` answers **`204 No Content`** and the TICKER stream is
> silent, so there is nothing to chart at all. `history()` **throws** a
> "trading session is closed" error in that case rather than returning an empty
> series, and `subscribe()` reports it through `onError`. For a demo that must show
> data at any hour, use **LMAX Digital** (crypto, 24/7).

Use `GET /v1/instruments` for the authoritative list (each carries `security_id`,
`asset_class`, `price_increment`, `quantity_increment`).

## REST endpoints (all GET, JSON, no auth)

- `/v1/instruments` — list all instruments
- `/v1/instruments/{instrument_id}` — one instrument's reference data
- `/v1/ticker/{instrument_id}` — `{best_bid, best_ask, last_price, last_quantity, session_open, session_low, session_high, timestamp}` (all numbers are **strings**)
- `/v1/orderbook/{instrument_id}` — top-of-book snapshot `{bids[], asks[]}`
- `/v1/time` — server time

**Rate limit:** ~1 request per IP per second (a burst can return `429` and block the
IP for up to an hour). This connector coalesces concurrent reads and prefers the
WebSocket for live data to avoid it.

## WebSocket (live)

`wss://public-data-api.london-demo.lmax.com/v1/web-socket`. Subscribe with
`{"type":"SUBSCRIBE","channels":[{"name":"TICKER","instruments":["eur-usd"]}]}`
(also `ORDER_BOOK`). The server pings every ~3s; the browser auto-replies.

## Candles in Nexow

There is **no OHLC/candle endpoint**. This connector:

- **History** returns a **single seed bar** from the current ticker — never a real
  series. For a `1d`+ bucket it uses `session_open`/`session_high`/`session_low`
  (a genuine bar); for intraday it seeds flat at the current price with
  **`volume: 0`**. A transient failure (429/network) degrades to an empty series; a
  terminal one (closed session, unknown instrument) is thrown.
- **Live** synthesizes candles from the TICKER trade stream at the requested
  interval — the chart builds forward from connect time. Synthesized candles also
  carry **`volume: 0`** (the ticker has no per-bucket volume).
- Price is `last_price`, falling back to the `best_bid`/`best_ask` mid when the
  session has had no trades.

Intervals accepted: `1m, 5m, 15m, 30m, 1h, 4h, 1d` (they only size the live bucket —
LMAX has no native granularity). **Anything else falls back to `1h`**, as does an
omitted interval.

## Trading & account (LMAX Account API)

Add an API key (client key id + secret) to enable trading and account reads. Auth:
HMAC-SHA256 (base64-decoded secret) over `client_key_id + nonce + timestamp`, base64
the digest, `POST /v1/authenticate` → a bearer token (cached, refreshed on 401).

- Place order: `POST /v1/account/place-order` with `{ instrument_id, type:
  'MARKET'|'LIMIT', side: 'BID'|'ASK', quantity, instruction_id, time_in_force,
  price? }`. `side` comes from the sign of `units` (BID = buy) and `quantity` is
  `|units|`. Default `time_in_force` is `IMMEDIATE_OR_CANCEL` for market orders and
  `GOOD_TIL_CANCELLED` for limits (`FOK`/`IOC`/`GTC`/`GFD`/`DAY` map through;
  unmapped → `IMMEDIATE_OR_CANCEL`). **`takeProfit`/`stopLoss` are ignored.**
- Close position: `POST /v1/account/close-order` with `{ instrument_id,
  closing_instruction_id, side, quantity }`. Nexow first reads `/v1/account/positions`
  to size and side the closing order, and **throws** if nothing is open (or if
  `params.side` disagrees with the held side).
- Read: `GET /v1/account/positions`, `GET /v1/account/wallets`.
- **Order result:** a non-zero `matched_quantity` → `filled` (with
  `price = |matched_cost| / matched_quantity`), fully-cancelled → `cancelled`, any
  `unfilled_quantity` → `pending`, else `unknown`; `units` are signed by `side`
  (`ASK` negative).
- **Field caveats:** `account()` reports the **largest wallet only** —
  `cash → balance`, `balance → nav` *and* `marginAvailable` — while
  **`unrealizedPL`, `realizedPL` and `marginUsed` are always 0**;
  `openPositionCount`/`openTradeCount` are both the open-position count.
  `positions()` derives `averagePrice` as `|open_cost / open_quantity|` and leaves
  **`unrealizedPL`, `realizedPL`, `marginUsed` at 0**.

**Routing:** keyed calls **always** go through the Nexow server (`/api/connections/lmax`,
which only accepts `/v1/account/` paths), which HMAC-signs the auth challenge so your
secret is never held in browser JS. There is **no browser-direct flag** for LMAX — the
**"connect from your browser"** toggle is shown **locked off** (like Binance/Coinbase).
Public market data needs no key and is always browser-direct.

## External references

- [LMAX Public Data API](https://docs.lmax.com/public-data-api/)
- [LMAX developer docs](https://docs.lmax.com/)
