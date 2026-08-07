# LMAX Digital

LMAX Group's institutional **crypto spot** exchange. Two surfaces, same as LMAX
Exchange but on the crypto hosts:

- **Public market data** via the **LMAX Public Data API** — a free, **keyless** JSON
  REST + WebSocket surface called **straight from the browser** (CORS `*`, no key, no
  Nexow server).
- **Trading + account state** via the **LMAX Account API** — add an API key (client
  key id + secret) to place/close orders and read positions and balances.

True historical candles are only available over FIX / the legacy Java/.NET API
(neither browser-reachable), so charts are built from the live trade stream:
**`history()` returns a single seed bar**, and live candles are synthesized from
ticks so their **`volume` is always 0**.

`account()` reports the **largest wallet only** and leaves **`unrealizedPL`,
`realizedPL` and `marginUsed` at 0**, as does every position; `order()` ignores
`takeProfit`/`stopLoss`.

## Hosts

- **Public data:** `https://public-data-api.london-digital.lmax.com` (LMAX Digital
  crypto, live prices).
- **Account API:** `https://account-api.digital-uat.lmax.com` (demo) /
  `https://account-api.london-digital.lmax.com` (live).

## Symbols

`instrument_id` is a lowercase, hyphenated slug; the human `symbol` field is the
slash form. This connector accepts either (and `btcusd` / `BTC_USD` too — a bare
6-letter token is split 3/3; anything else is lower-cased with separators collapsed
to hyphens).

| You type | instrument_id | symbol |
| --- | --- | --- |
| `btc-usd`, `BTC/USD`, `btcusd` | `btc-usd` | BTC/USD |
| `eth-usd` | `eth-usd` | ETH/USD |
| `eth-btc` | `eth-btc` | ETH/BTC |
| `aave-usd` | `aave-usd` | AAVE/USD |

The public-data host carries **~35 instruments** (BTC, ETH, XRP, LTC, BCH, SOL, DOGE,
LINK, UNI, AAVE, PAXG, PYTH, USDC, USDT, RLUSD, …) settling against USD/EUR/GBP/JPY
(and BTC/RLUSD). Unlike LMAX Exchange's session-bound FX book, these quote **24/7**,
so this is the venue to reach for when a demo must show data at any hour. An id the
host doesn't carry 404s and `history()` throws — use `GET /v1/instruments` for the
authoritative list with `security_id`, `price_increment`, `quantity_increment`.
Crypto instruments report `asset_class` `CURRENCY` in LMAX's own taxonomy.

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

`wss://public-data-api.london-digital.lmax.com/v1/web-socket`. Subscribe with
`{"type":"SUBSCRIBE","channels":[{"name":"TICKER","instruments":["btc-usd"]}]}`
(also `ORDER_BOOK`). The server pings every ~3s; the browser auto-replies.

## Candles in Nexow

There is **no OHLC/candle endpoint**. This connector:

- **History** returns a **single seed bar** from the current ticker — never a real
  series. For a `1d`+ bucket it uses `session_open`/`session_high`/`session_low`
  (a genuine bar); for intraday it seeds flat at the current price with
  **`volume: 0`**. A transient failure (429/network) degrades to an empty series; a
  terminal one (unknown instrument, or a `204 No Content` ticker) is thrown.
- **Live** synthesizes candles from the TICKER trade stream at the requested
  interval — the chart builds forward from connect time. Synthesized candles also
  carry **`volume: 0`** (the ticker has no per-bucket volume).
- Price is `last_price`, falling back to the `best_bid`/`best_ask` mid when there
  have been no trades.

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
