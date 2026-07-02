# LMAX Exchange

FX, metals and equity-index venue (LMAX Group). Two surfaces:

- **Public market data** via the **LMAX Public Data API** — a free, **keyless** JSON
  REST + WebSocket surface called **straight from the browser** (CORS `*`, no key, no
  Nexow server).
- **Trading + account state** via the **LMAX Account API** — add an API key (client
  key id + secret) to place/close orders and read positions and balances.

True historical candles are only available over FIX / LMAX's legacy Java/.NET API
(neither browser-reachable), so charts are built from the live trade stream.

## Hosts

- **Public data:** `https://public-data-api.london-demo.lmax.com` (LMAX's FX / metals
  / index instruments, live prices). Crypto lives on a separate venue — see **LMAX Digital**.
- **Account API:** `https://account-api.london-demo.lmax.com` (demo) /
  `https://account-api.london.lmax.com` (live).

## Symbols

`instrument_id` is a lowercase, hyphenated slug; the human `symbol` field is the
slash form. This connector accepts either (and `eurusd` / `EUR_USD` too).

| You type | instrument_id | symbol |
| --- | --- | --- |
| `eur-usd`, `EUR/USD`, `eurusd` | `eur-usd` | EUR/USD |
| `gbp-usd` | `gbp-usd` | GBP/USD |
| `usd-jpy` | `usd-jpy` | USD/JPY |
| `xau-usd` | `xau-usd` | XAU/USD (gold) |

Use `GET /v1/instruments` for the full, authoritative list (each carries
`security_id`, `asset_class`, `price_increment`, `quantity_increment`).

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

- **History** returns a single seed bar from the current ticker.
- **Live** synthesizes candles from the TICKER trade stream at the requested
  interval — the chart builds forward from connect time.

Intervals accepted: `1m, 5m, 15m, 30m, 1h, 4h, 1d` (they size the live bucket).

## Trading & account (LMAX Account API)

Add an API key (client key id + secret) to enable trading and account reads. Auth:
HMAC-SHA256 (base64-decoded secret) over `client_key_id + nonce + timestamp`, base64
the digest, `POST /v1/authenticate` → a bearer token (cached, refreshed on 401).

- Place order: `POST /v1/account/place-order` (`type` MARKET/LIMIT, `side` BID/ASK,
  `quantity`, `time_in_force`).
- Close position: `POST /v1/account/close-order`.
- Read: `GET /v1/account/positions`, `GET /v1/account/wallets`.

**Routing:** keyed calls always go through the Nexow server, which HMAC-signs the auth
challenge so your secret is never held in browser JS. The **"connect from your browser"**
toggle is shown **locked off** for this reason (like Binance/Coinbase). Public market
data needs no key and is always browser-direct.

## External references

- [LMAX Public Data API](https://docs.lmax.com/public-data-api/)
- [LMAX developer docs](https://docs.lmax.com/)
