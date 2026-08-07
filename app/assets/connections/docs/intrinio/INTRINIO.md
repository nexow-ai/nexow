# Intrinio

Local reference for the Intrinio APIs used in Nexow. Derived from the [official documentation](https://docs.intrinio.com/documentation/web_api) and cleaned for offline use.

## Overview

Intrinio is a **data-only** provider (no trading). All endpoints share a single base URL and are addressed by REST path. Authentication is a plain API key passed as the `api_key` query parameter — no OAuth, no bearer token.

| Property        | Value                                       |
| --------------- | ------------------------------------------- |
| **Base URL**    | `https://api-v2.intrinio.com`               |
| **Auth**        | `?api_key=YOUR_KEY` query parameter         |
| **Output**      | JSON                                        |
| **CORS**        | `Access-Control-Allow-Origin: *` (browser-direct capable) |
| **Errors**      | HTTP status codes (401 invalid key, 404 unknown security) with a JSON `{ error, message }` body |

Because Intrinio sends permissive CORS and the key rides as a query param (no custom headers), it works either through the Nexow proxy (default) or **browser-direct** — the same flag-gated transport as OANDA / Alpaca / Alpha Vantage (`localStorage['nexow:intrinio-direct'] = '1'`). The proxy only forwards paths under `/securities/`; anything else is rejected with "Invalid Intrinio path".

## What a widget can actually call

**Only `ctx.data.history()` / `ctx.data.subscribe()`.** The adapter implements no `restGet`, so there is **no `ctx.data.venueGet()`** for this venue — the realtime-price endpoint below (and the rest of Intrinio's API) is documented for reference, not reachable from generated widget code.

## Symbol format

- **US equities / ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`, `NVDA`
- The path segment is the security identifier: `/securities/{identifier}/...`

## Nexow interval mapping

Intraday intervals use the `prices/intervals` endpoint; daily and coarser use the EOD `prices` endpoint with a `frequency`.

| Nexow interval | Endpoint             | Parameter             |
| -------------- | -------------------- | --------------------- |
| `1m`           | `prices/intervals`   | `interval_size=1m`    |
| `5m`           | `prices/intervals`   | `interval_size=5m`    |
| `15m`          | `prices/intervals`   | `interval_size=15m`   |
| `30m`          | `prices/intervals`   | `interval_size=30m`   |
| `1h`           | `prices/intervals`   | `interval_size=1h`    |
| `1d`           | `prices`             | `frequency=daily`     |
| `1w`           | `prices`             | `frequency=weekly`    |
| `1M`           | `prices`             | `frequency=monthly`   |

## Core endpoints (chart data)

### EOD stock prices

```
GET /securities/{identifier}/prices?frequency=daily&page_size=300&api_key=KEY
```

| Parameter    | Required | Values / notes                                       |
| ------------ | -------- | ---------------------------------------------------- |
| `identifier` | yes      | Ticker (path segment), e.g. `AAPL`                   |
| `frequency`  | no       | `daily` (default), `weekly`, `monthly`, `quarterly`, `yearly` |
| `page_size`  | no       | Rows per page (max 10000)                            |
| `start_date` | no       | `YYYY-MM-DD`                                         |
| `end_date`   | no       | `YYYY-MM-DD`                                         |

Response: `{ security: {...}, stock_prices: [{ date, open, high, low, close, volume, adj_open, adj_high, adj_low, adj_close, adj_volume }], next_page }`. Rows are returned **most-recent-first**.

### Intraday price intervals

```
GET /securities/{identifier}/prices/intervals?interval_size=1h&page_size=300&api_key=KEY
```

| Parameter       | Required | Values / notes                                   |
| --------------- | -------- | ------------------------------------------------ |
| `identifier`    | yes      | Ticker (path segment)                            |
| `interval_size` | yes      | `1m`, `5m`, `10m`, `15m`, `30m`, `60m`, `1h`     |
| `page_size`     | no       | Rows per page                                    |
| `start_date` / `start_time` | no | Window start                                |
| `end_date` / `end_time`     | no | Window end                                  |

Response: `{ intervals: [{ time, open, high, low, close, volume, average, change }], next_page }`. Rows are returned **most-recent-first**.

### Realtime price (reference only — not wired)

```
GET /securities/{identifier}/prices/realtime?api_key=KEY
```

Response includes `last_price`, `last_time`, `bid_price`, `ask_price`, etc. Real-time access depends on your subscription tier (delayed otherwise). The Nexow adapter never calls this endpoint and offers no way for a widget to reach it.

## Nexow adapter notes

- The adapter maps both `stock_prices[]` (EOD) and `intervals[]` (intraday) rows onto the common Candle shape, reading time from `date` / `time` / `open_time` and OHLCV from either the bare (`open`) or suffixed (`open_price`, `close_price`, `last_price`) field names — Intrinio has shifted these across versions, so the mapper reads tolerantly.
- `history()` clamps `limit` to 1…10000 and passes it straight through as `page_size` (single page — no `next_page` following).
- `validate()` reads one daily bar for `AAPL`; an invalid key returns HTTP 401, surfaced as a human-readable error.
- Live updates use polling (`pollingSubscribe`): ~15s for intraday intervals, ~60s for EOD bars.
- Scope is **data only** — no account, positions, or trading methods.
