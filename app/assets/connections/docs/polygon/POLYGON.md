# Polygon.io

Local reference for the Polygon.io APIs used in Nexow. Derived from the [official documentation](https://polygon.io/docs/rest/quickstart) and cleaned for offline use.

## Overview

Polygon.io is a **data-only** provider (no trading) covering US stocks, options, indices, forex, and crypto. All endpoints share a single base URL and are addressed by REST path. Authentication is a plain API key passed as the `apiKey` query parameter (a `Authorization: Bearer KEY` header is also accepted) — no OAuth, no token exchange.

| Property        | Value                                       |
| --------------- | ------------------------------------------- |
| **Base URL**    | `https://api.polygon.io`                    |
| **Auth**        | `?apiKey=YOUR_KEY` query parameter          |
| **Output**      | JSON                                        |
| **CORS**        | `Access-Control-Allow-Origin: *` (browser-direct capable) |
| **Errors**      | HTTP status codes (401 invalid key, 403 not authorized for the plan, 429 rate limited) with a JSON `{ status, request_id, message }` body. Some plan/permission failures also arrive as HTTP 200 with `status: "ERROR"`. |

Because Polygon sends permissive CORS and the key rides as a query param (no custom headers), it works either through the Nexow proxy (default) or **browser-direct** — the same flag-gated transport as OANDA / Alpaca / Alpha Vantage / Intrinio (`localStorage['nexow:polygon-direct'] = '1'`).

## Symbol format

Polygon prefixes the ticker by asset class:

- **US stocks / ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **Crypto:** `X:` prefix — `X:BTCUSD`, `X:ETHUSD`
- **Forex:** `C:` prefix — `C:EURUSD`, `C:GBPUSD`
- **Indices:** `I:` prefix — `I:SPX`, `I:NDX`
- **Options:** `O:` prefix — `O:SPY251219C00650000`

The ticker is a path segment: `/v2/aggs/ticker/{ticker}/...`.

## Nexow interval mapping

Bars (aggregates) are addressed by a `{multiplier}/{timespan}` pair in the path.

| Nexow interval | multiplier | timespan |
| -------------- | ---------- | -------- |
| `1m`           | 1          | minute   |
| `5m`           | 5          | minute   |
| `15m`          | 15         | minute   |
| `30m`          | 30         | minute   |
| `1h`           | 1          | hour     |
| `4h`           | 4          | hour     |
| `1d`           | 1          | day      |
| `1w`           | 1          | week     |
| `1M`           | 1          | month    |

## Core endpoint (chart data)

### Aggregate bars

```
GET /v2/aggs/ticker/{ticker}/range/{multiplier}/{timespan}/{from}/{to}?adjusted=true&sort=desc&limit=300&apiKey=KEY
```

| Parameter    | Required | Values / notes                                                  |
| ------------ | -------- | --------------------------------------------------------------- |
| `ticker`     | yes      | Asset-prefixed symbol (path segment), e.g. `AAPL`, `X:BTCUSD`   |
| `multiplier` | yes      | Size of the timespan multiplier (path segment)                  |
| `timespan`   | yes      | `minute`, `hour`, `day`, `week`, `month`, `quarter`, `year`     |
| `from` / `to`| yes      | Window bounds — epoch **milliseconds** or `YYYY-MM-DD` (path segments) |
| `adjusted`   | no       | `true` (default) splits/dividends adjusted                      |
| `sort`       | no       | `asc` (oldest first) or `desc` (newest first)                   |
| `limit`      | no       | Max bars returned (default 5000, max 50000)                     |

Response: `{ ticker, queryCount, resultsCount, adjusted, results: [{ t, o, h, l, c, v, vw, n }], status, request_id, next_url }`.

| Field | Meaning                                   |
| ----- | ----------------------------------------- |
| `t`   | Window-start timestamp, **epoch ms**      |
| `o`   | Open price                                |
| `h`   | High price                                |
| `l`   | Low price                                 |
| `c`   | Close price                               |
| `v`   | Volume                                    |
| `vw`  | Volume-weighted average price (unused)    |
| `n`   | Number of trades in the window (unused)   |

### Previous close (used for validation)

```
GET /v2/aggs/ticker/{ticker}/prev?adjusted=true&apiKey=KEY
```

Returns the prior trading day's single aggregate (same `results[]` shape). A cheap authenticated read — `validate()` calls it for `AAPL` and treats `status` `OK`/`DELAYED` (or a `results` array) as a working key.

## Nexow adapter notes

- The adapter requests bars with `sort=desc` + `limit`, mapping `results[]` onto the common Candle shape (`t/1000` → seconds, `o/h/l/c/v` direct), then sorting ascending for charting and slicing to the requested limit.
- History window: `from` is computed as `now − spanMs × limit × 5` so enough bars exist despite weekends, holidays, and market-hours gaps; `to` is now.
- `validate()` reads the previous-close aggregate for `AAPL`; an invalid key returns HTTP 401/403, surfaced as a human-readable error. Polygon also signals plan/permission errors with a `status: "ERROR"` body on HTTP 200, which the adapter detects.
- Live updates use polling (`pollingSubscribe`): ~15s for intraday (minute/hour) bars, ~60s for daily and coarser.
- Scope is **data only** — no account, positions, or trading methods.
- The free tier is rate-limited (5 requests/minute) and end-of-day delayed; the polling cadence and fatal-error classification stop hammering an exhausted quota.
