# LMAX Digital

LMAX Group's institutional **crypto spot** exchange. Market data comes from the same
**LMAX Public Data API** as LMAX Exchange — a free, **keyless** JSON REST + WebSocket
surface this connector calls **straight from the browser** (CORS `*`, no API key, no
Nexow server) — pointed at the crypto host.

This is a **data-only** connection. LMAX Digital trading and true historical candles
are only available over FIX or the authenticated Account API.

## Host

`https://public-data-api.london-digital.lmax.com` (LMAX Digital crypto, live prices).

## Symbols

`instrument_id` is a lowercase, hyphenated slug; the human `symbol` field is the
slash form. This connector accepts either (and `btcusd` / `BTC_USD` too).

| You type | instrument_id | symbol |
| --- | --- | --- |
| `btc-usd`, `BTC/USD`, `btcusd` | `btc-usd` | BTC/USD |
| `eth-usd` | `eth-usd` | ETH/USD |
| `eth-btc` | `eth-btc` | ETH/BTC |
| `aave-usd` | `aave-usd` | AAVE/USD |

Pairs settle against USD/EUR/GBP/JPY (and BTC). Crypto instruments report
`asset_class` `CURRENCY` in LMAX's own taxonomy. Use `GET /v1/instruments` for the
full, authoritative list with `security_id`, `price_increment`, `quantity_increment`.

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

- **History** returns a single seed bar from the current ticker.
- **Live** synthesizes candles from the TICKER trade stream at the requested
  interval — the chart builds forward from connect time.

Intervals accepted: `1m, 5m, 15m, 30m, 1h, 4h, 1d` (they size the live bucket).

## External references

- [LMAX Public Data API](https://docs.lmax.com/public-data-api/)
- [LMAX developer docs](https://docs.lmax.com/)
