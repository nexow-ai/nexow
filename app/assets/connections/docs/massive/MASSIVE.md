# Massive (ex Polygon.io)

Local reference for the Massive APIs used in Nexow. Massive is the 2026 rebrand of Polygon.io — same REST API (paths, params, response shapes) on the new host. Derived from the [official documentation](https://massive.com/docs) and cleaned for offline use.

## Overview

Massive is a **data-only** provider (no trading) covering US stocks, options, indices, forex, and crypto. All endpoints share a single base URL and are addressed by REST path. Authentication is a plain API key passed as the `apiKey` query parameter (a `Authorization: Bearer KEY` header is also accepted) — no OAuth, no token exchange.

| Property        | Value                                       |
| --------------- | ------------------------------------------- |
| **Base URL**    | `https://api.massive.com`                   |
| **Auth**        | `?apiKey=YOUR_KEY` query parameter          |
| **Output**      | JSON                                        |
| **CORS**        | permissive (echoes the requesting origin — browser-direct capable) |
| **Errors**      | HTTP status codes (401 invalid key, 403 not authorized for the plan, 429 rate limited) with a JSON `{ status, request_id, message }` body. Some plan/permission failures also arrive as HTTP 200 with `status: "ERROR"`. |

Because Massive sends permissive CORS and the key rides as a query param (no custom headers), it works either through the Nexow proxy (default) or **browser-direct** — the same flag-gated transport as OANDA / Alpaca / Alpha Vantage / Intrinio (`localStorage['nexow:massive-direct'] = '1'`).

## Symbol format

Massive prefixes the ticker by asset class:

- **US stocks / ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **Crypto:** `X:` prefix — `X:BTCUSD`, `X:ETHUSD`
- **Forex:** `C:` prefix — `C:EURUSD`, `C:GBPUSD`
- **Indices:** `I:` prefix — `I:SPX`, `I:NDX`
- **Options:** `O:` prefix — `O:SPY251219C00650000`
- **Futures:** plain contract code — `GCJ5` (Gold Apr 2025), `ESZ25` — or an explicit `F:` prefix (`F:GCJ5`). Served by a SEPARATE endpoint family (see Futures bars below), which the Nexow adapter routes to automatically from the symbol shape.

The ticker is a path segment: `/v2/aggs/ticker/{ticker}/...` (futures excepted).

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

### Futures bars

```
GET /futures/v1/aggs/{ticker}?resolution=1session&window_start.gte=NS&sort=window_start.desc&limit=300&apiKey=KEY
```

Futures aggregates live under their own family, NOT `/v2/aggs`. `ticker` is the contract code (`GCJ5` — the adapter strips a leading `F:` before sending). `resolution` is `{n}{unit}`; the adapter emits `1min`, `5min`, `15min`, `30min`, `1hour`, `4hour`, `1session` (a trading day, for `1d`), `1week`, `1month`, defaulting to `1session`. `window_start` filters accept `YYYY-MM-DD` or **nanosecond** epochs (`.gte`/`.lte` suffixes). Bars use NAMED fields: `{ window_start (ns), open, high, low, close, volume, dollar_volume, transactions, settlement_price }`. The adapter maps `window_start / 1e9` → Candle seconds.

A symbol is routed here when it starts with `F:` **or** matches a bare CME-style contract code — 1–3 letters + a month letter (`FGHJKMNQUVXZ`) + 1–2 digits, e.g. `GCJ5`, `ESZ25`. Everything else goes to `/v2/aggs`.

### Economy series (`/fed/v1/*`)

```
GET /fed/v1/treasury-yields?date.gte=2024-01-01&sort=date.asc&limit=100&apiKey=KEY
```

Four macro series, all filtered by `date` (`.gte`/`.lte`), `limit` (max 50000), `sort` (`date.asc`/`date.desc`):

| Path | `results[]` fields besides `date` |
| ---- | --------------------------------- |
| `/fed/v1/treasury-yields` | `yield_1_month` … `yield_30_year` (11 maturities) |
| `/fed/v1/inflation` | `cpi`, `cpi_core`, `cpi_year_over_year`, `pce`, `pce_core`, `pce_spending` |
| `/fed/v1/inflation-expectations` | survey/market-based expectation fields |
| `/fed/v1/labor-market` | `unemployment_rate`, `job_openings`, `labor_force_participation_rate`, `avg_hourly_earnings` |

Exposed to widgets as `ctx.data.economy({ dataset })` with dataset ids `treasury_yields` / `inflation` / `inflation_expectations` / `labor_market`.

### Options contracts reference

```
GET /v3/reference/options/contracts?underlying_ticker=AAPL&limit=1000&apiKey=KEY
```

Lists options contracts (expirations, strikes) for an underlying. Filters: `underlying_ticker`, `expiration_date`, `contract_type` (`call`/`put`), `strike_price`, `expired` — `expiration_date` and `strike_price` accept `.gte`/`.gt`/`.lte`/`.lt` range suffixes. `limit` max 1000 (the typed `ctx.data.optionsChain` call clamps to it and does NOT follow `next_url` — one page only). Each `results[]` entry carries `ticker` (the `O:`-prefixed contract symbol), `underlying_ticker`, `contract_type`, `strike_price`, `expiration_date`, `shares_per_contract`, `exercise_style`. With no expiration filter at all the adapter adds `expired=false`, so the default is currently-listed contracts.

### Everything else (news, snapshots, fundamentals, reference…)

The rest of Massive's read-only surface — news, snapshots, last trade/quote,
tickers reference, corporate actions, fundamentals, market status, futures
products/contracts, partner datasets — is reachable from widgets with
`ctx.data.venueGet({ provider: 'massive', path, params })` (raw Massive JSON,
GET-only, key attached host-side). Endpoint paths, params and shapes:
[MASSIVE_REST_REFERENCE.md](MASSIVE_REST_REFERENCE.md).

The proxy's allow-list is by PATH PREFIX, not per endpoint — a `venueGet` path must start with one of
`/v1/`, `/v2/`, `/v3/`, `/stocks/`, `/futures/`, `/fed/`, `/benzinga/`, `/etf-global/`, `/tmx/`, `/alternative/`
(and must not contain `..`). Anything else is rejected with "Invalid Massive path" before any network call. Every forwarded request is a GET.

## Nexow adapter notes

- The adapter requests bars with `sort=desc` + `limit`, mapping `results[]` onto the common Candle shape (`t/1000` → seconds, `o/h/l/c/v` direct), then sorting ascending for charting and slicing to the requested limit.
- History window: `from` is computed as `now − spanMs × limit × 5` so enough bars exist despite weekends, holidays, and market-hours gaps; `to` is now.
- `validate()` reads the previous-close aggregate for `AAPL`; an invalid key returns HTTP 401/403, surfaced as a human-readable error. Massive also signals plan/permission errors with a `status: "ERROR"` body on HTTP 200, which the adapter detects.
- Live updates use polling (`pollingSubscribe`): ~15s for intraday (minute/hour) bars, ~60s for daily and coarser.
- Scope is **data only** — no account, positions, or trading methods.
- The free tier is rate-limited (5 requests/minute) and end-of-day delayed; the polling cadence and fatal-error classification stop hammering an exhausted quota. The adapter also runs every request through a shared gate (max 4 in flight, 429s retried twice with backoff) so a fan-out widget shapes its burst instead of burning the minute — but bulk reads should still prefer one snapshot call over N per-item calls.
