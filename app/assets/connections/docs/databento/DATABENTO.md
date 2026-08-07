# Databento

Local reference for the Databento historical market-data API used in Nexow. Derived from the [official documentation](https://databento.com/docs) and cleaned for offline use.

## Overview

Databento is a **data-only** provider (no trading) serving historical tick/bar data straight from exchange feeds, organized into per-source **datasets** (e.g. Nasdaq ITCH, CME Globex). Nexow only calls the historical HTTP API's timeseries and metadata endpoints. Authentication is HTTP **Basic**, with the API key as the username and an empty password.

| Property        | Value                                                                 |
| --------------- | ---------------------------------------------------------------------- |
| **Base URL**    | `https://hist.databento.com`                                         |
| **Auth**        | `Authorization: Basic base64(API_KEY:)` — key format starts with `db-` |
| **Output**      | JSON **lines** for `timeseries.get_range` (one record per line, NOT a JSON document); a plain JSON array for `metadata.list_datasets` |
| **CORS**        | None at all (probed 2026-07-28) — no `Access-Control-Allow-Origin` on any response |
| **Errors**      | HTTP status codes; HTTP 422 means the requested window falls outside the dataset's currently available range |
| **Billing**     | Usage-billed **per record returned** — every bar in a response costs money, not just the call |

**PROXY-ONLY, no browser-direct flag.** Two independent reasons: (1) auth is a hand-built `Authorization: Basic ...` header holding the raw API key — exactly the credential-in-browser-JS shape the browser-direct experiment excludes by design; (2) Databento serves no CORS headers at all, so even a credential-free probe couldn't be read by the browser. `databento` is listed in `DIRECT_BLOCKED_VENUES`, shown locked-off in the connect UI. Every call routes through `/api/connections/databento`, which holds the Basic-auth header server-side and forwards the response as raw text (parsing JSON lines is the adapter's job, not the proxy's).

## Symbol format

`DATASET:SYMBOL` — an optional dataset prefix before the raw venue symbol. A bare symbol (no `:`) defaults to `XNAS.ITCH` (Nasdaq TotalView-ITCH).

- **Default dataset (Nasdaq):** `AAPL` (same as `XNAS.ITCH:AAPL`)
- **CME futures:** `GLBX.MDP3:ESZ6`
- **Other equity feeds:** `DBEQ.BASIC:TSLA`

## Nexow interval mapping

Databento's `schema` parameter selects the bar granularity. Nexow only wires the three OHLCV schemas below — no `5m`/`15m`/`30m`/`4h`/`1w`/`1M` (Databento does offer other schemas, e.g. `ohlcv-1s`, `trades`, `mbp-1`, but Nexow's adapter doesn't request them).

| Nexow interval | Databento `schema` |
| --------------- | -------------------- |
| `1m`            | `ohlcv-1m`             |
| `1h`            | `ohlcv-1h`             |
| `1d`            | `ohlcv-1d`             |

## Core endpoints (chart data)

### Timeseries range

```
GET /v0/timeseries.get_range?dataset=XNAS.ITCH&schema=ohlcv-1d&symbols=AAPL&start=2026-01-01T00:00:00.000Z&encoding=json
Authorization: Basic <base64(API_KEY:)>
```

| Parameter | Required | Values / notes                                                                 |
| --------- | -------- | ------------------------------------------------------------------------------- |
| `dataset` | yes      | The dataset code, e.g. `XNAS.ITCH`, `GLBX.MDP3`                                  |
| `schema`  | yes      | `ohlcv-1m`, `ohlcv-1h`, or `ohlcv-1d`                                            |
| `symbols` | yes      | Comma-separated raw symbols within that dataset (Nexow sends one)               |
| `start`   | yes      | ISO 8601 window start                                                            |
| `encoding`| yes      | `json` — Nexow always requests this                                             |

Nexow deliberately **omits both `end` and `limit`**:
- No `end` — the venue serves up to its own currently-available end (a historical dataset trails the live feed by minutes to a day); pinning an `end` risks requesting past that boundary, which errors.
- No `limit` — `get_range`'s own `limit` truncates from the **start** of the range, which would pin the read to the oldest bars in the window rather than the newest. Instead, Nexow widens `start` generously (`spanMs * limit * 5` lookback) and slices to the newest `limit` bars client-side.

Response body is **JSON lines**, not a JSON array — one record object per line:

```
{"hd":{"ts_event":"1700000000000000000"},"open":"185200000000","high":"185450000000","low":"185100000000","close":"185320000000","volume":"1234567"}
{"hd":{"ts_event":"1700086400000000000"},"open":"185300000000", ...}
```

| Field              | Meaning                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------- |
| `hd.ts_event`       | Bar-open time, **nanoseconds since epoch**, serialized as a string. Nexow floors it to unix seconds. |
| `open`/`high`/`low`/`close` | Fixed-precision **int64 prices scaled by 1e-9**, serialized as strings — e.g. `"185200000000"` → `185.2`. The sentinel `"9223372036854775807"` (int64 max) means "no price" and decodes to `undefined`. |
| `volume`            | Plain integer count, serialized as a string                                                    |

A **HTTP 422** response means the requested `start`/dataset window falls outside what's currently available (e.g. a tight poll window while the feed still lags) — Nexow treats this as "no data yet" and returns an empty result rather than an error.

### Dataset listing (used for validation)

```
GET /v0/metadata.list_datasets
Authorization: Basic <base64(API_KEY:)>
```

Returns a plain JSON array of dataset id strings. This is Databento's cheapest authenticated read — a metadata call, not billed as data usage — so `validate()` uses it instead of spending a billed record fetch. A bad key returns HTTP 401.

## Gotchas

- **Prices are 1e-9-scaled fixed-point int64 strings**, not floats — always divide by 1e9 (or multiply by `1e-9`) and watch for the `9223372036854775807` "no price" sentinel before trusting a value.
- **Timestamps are nanoseconds**, not milliseconds or seconds, and arrive as strings under `hd.ts_event` — floor-divide by `1e9` for unix seconds.
- **The response is JSON Lines, not a JSON document** — a bare `JSON.parse()` on the whole body throws; split on `\n` and parse each line, tolerating a torn/blank final line (a truncated stream shouldn't sink the whole read).
- **Every record returned is billed usage.** Nexow caps `limit` at 2000 (tighter than most other venues' 5000–10000) and never fetches past the computed lookback window.
- The hist API **trails the live feed** — most datasets publish minutes to a day behind, so polling only surfaces a new bar once the dataset's available end has actually advanced past it.
- A 422 on `get_range` is a normal "not available yet" condition, not a fatal error — don't classify it as an auth/plan failure.
- No CORS at all and Basic-auth-in-a-header auth — this venue can **never** go browser-direct; don't try to add a `nexow:databento-direct` flag.
- Live updates poll rather than stream: ~30s for `ohlcv-1m`/`ohlcv-1h`, ~60s for `ohlcv-1d`.
- Scope is **data only** — no account, positions, or trading methods.
