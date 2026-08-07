# EODHD

Local reference for the EODHD market-data API used in Nexow. Derived from the [official documentation](https://eodhd.com/financial-apis/api-docs/) and cleaned for offline use.

## Overview

EODHD is a **data-only** provider (no trading) covering global stocks, ETFs, indices, forex, and crypto — end-of-day and intraday. Endpoints share a single base URL and are addressed by REST path. Authentication is a plain API key (EODHD calls it an "API token") passed as the `api_token` query parameter — no OAuth, no bearer token.

| Property        | Value                                                                 |
| --------------- | ---------------------------------------------------------------------- |
| **Base URL**    | `https://eodhd.com/api`                                              |
| **Auth**        | `?api_token=YOUR_TOKEN` query parameter                              |
| **Output**      | JSON (`&fmt=json` — EODHD defaults to CSV otherwise)                  |
| **CORS**        | Sends `Access-Control-Allow-Methods`/`-Headers` but **no** `Access-Control-Allow-Origin`, on preflight or the actual response (probed 2026-07-28) — the same half-CORS shape as Coinbase REST |
| **Errors**      | HTTP status codes (401 invalid token, bare `"Unauthenticated"` text body) |

**PROXY-ONLY.** Because EODHD never sends `Access-Control-Allow-Origin`, a browser can never read a direct response regardless of the key's transport shape — there is no browser-direct flag for this venue (`eodhd` is listed in `DIRECT_BLOCKED_VENUES`, shown locked-off in the connect UI with that explanation). Every call routes through `/api/connections/eodhd`, which appends `api_token`, forces `fmt=json`, and allow-lists only the `/eod/`, `/intraday/`, and `/real-time/` path prefixes.

## Symbol format

`TICKER.EXCHANGE` — a ticker plus a dot-separated exchange/asset-class code:

- **US stocks/ETFs:** `AAPL.US`, `MSFT.US`
- **Other exchanges:** `TSCO.LSE` (London), and similarly per EODHD's exchange code list
- **Forex:** `EURUSD.FOREX`, `GBPUSD.FOREX`
- **Crypto:** `BTC-USD.CC`, `ETH-USD.CC`
- **Indices:** `GSPC.INDX`

## Nexow interval mapping

Two endpoints back the chart, split by granularity: `/eod/{symbol}` serves daily/weekly/monthly rows keyed by a date-only trading day, and `/intraday/{symbol}` serves minute/hour rows keyed by a unix-second timestamp. EODHD's intraday endpoint only steps in `1m`/`5m`/`1h` — there is no `15m`/`30m` upstream, so Nexow doesn't expose them for this venue either.

| Nexow interval | Endpoint     | Parameter        |
| --------------- | ------------ | ----------------- |
| `1m`            | `/intraday/` | `interval=1m`      |
| `5m`            | `/intraday/` | `interval=5m`      |
| `1h`            | `/intraday/` | `interval=1h`      |
| `1d`            | `/eod/`      | `period=d`          |
| `1w`            | `/eod/`      | `period=w`          |
| `1M`            | `/eod/`      | `period=m`          |

## Core endpoints (chart data)

### End-of-day bars

```
GET /eod/AAPL.US?period=d&from=2026-01-01&to=2026-07-28&fmt=json&api_token=KEY
```

| Parameter | Required | Values / notes                                    |
| --------- | -------- | ---------------------------------------------------- |
| `period`  | no       | `d` (daily, default), `w` (weekly), `m` (monthly)    |
| `from`/`to` | no     | `yyyy-mm-dd` window bounds                            |
| `order`   | no       | `a` (ascending, default) or `d` (descending) — Nexow doesn't set this and sorts client-side |

Response is a JSON array:

```json
[{ "date": "2026-07-28", "open": 185.20, "high": 185.45, "low": 185.10, "close": 185.32, "adjusted_close": 185.32, "volume": 1234567 }]
```

`date` is a plain `yyyy-mm-dd`, read as UTC midnight. Nexow maps `open`/`high`/`low`/`close`/`volume` directly and **ignores `adjusted_close`** — charts plot the raw close like every other venue here.

### Intraday bars

```
GET /intraday/AAPL.US?interval=1h&from=1700000000&to=1700600000&fmt=json&api_token=KEY
```

| Parameter | Required | Values / notes                                        |
| --------- | -------- | ---------------------------------------------------------- |
| `interval`| yes      | `1m`, `5m`, `1h`                                            |
| `from`/`to` | no     | Unix **seconds** (UTC) window bounds                        |

Response is a JSON array:

```json
[{ "timestamp": 1700596800, "gmtoffset": 0, "datetime": "2026-07-28 12:00:00", "open": 185.20, "high": 185.45, "low": 185.10, "close": 185.32, "volume": 45000 }]
```

Nexow reads `timestamp` (already unix seconds UTC) directly and ignores the redundant `datetime` string.

### Real-time quote (used for validation)

```
GET /real-time/AAPL.US?fmt=json&api_token=KEY
```

Returns a single object; `validate()` checks `code === "AAPL.US"` in the response to confirm the token works. A bad token returns bare HTTP 401 with an `"Unauthenticated"` text body (no JSON), which the adapter translates to a clearer message.

## Gotchas

- **No browser-direct path exists.** EODHD never returns `Access-Control-Allow-Origin`, so this venue is proxy-only with no toggle — unlike Finnhub/Twelve Data/Alpha Vantage which share the same query-param-key shape but *do* send CORS headers.
- The proxy forces `fmt=json` and re-appends `api_token` itself, stripping any `fmt`/`api_token` a caller tries to pass in `params` — EODHD defaults to CSV output otherwise.
- Intraday history depth is limited upstream by interval (per EODHD's docs: roughly 120 days for `1m`, 600 days for `5m`, 7200 days for `1h`) — a request for a large `limit` at fine granularity can return fewer bars than asked for once the venue's own retention window is exhausted.
- `adjusted_close` exists on `/eod` rows but is not used — Nexow charts the unadjusted `close`.
- Live updates poll rather than stream: ~30s for intraday granularities, ~60s for daily and coarser.
- Scope is **data only** — no account, positions, or trading methods.
