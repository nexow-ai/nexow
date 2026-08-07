# Twelve Data

Local reference for the Twelve Data market-data API used in Nexow. Derived from the [official documentation](https://twelvedata.com/docs) and cleaned for offline use.

## Overview

Twelve Data is a **data-only** provider (no trading) covering stocks, ETFs, indices, forex, and crypto. Nexow uses a single endpoint (`/time_series`) and addresses every asset class through it. Authentication is a plain API key passed as the `apikey` query parameter — no OAuth, no bearer token.

| Property        | Value                                                                 |
| --------------- | ---------------------------------------------------------------------- |
| **Base URL**    | `https://api.twelvedata.com`                                         |
| **Auth**        | `?apikey=YOUR_KEY` query parameter                                   |
| **Output**      | JSON (`format=JSON`, the default)                                    |
| **CORS**        | `Access-Control-Allow-Origin: *` on preflight + actual (verified 2026-07-28); key-as-query-param + no custom headers is a simple GET, no preflight triggered |
| **Errors**      | Failures arrive EMBEDDED as `{ code, message, status: "error" }` JSON, typically with HTTP 200 (like Alpha Vantage's `Note` field) |
| **Rate limit**  | Free tier: 8 API credits/minute, 800 credits/day                      |

Because Twelve Data sends permissive CORS and the key rides as a query param (no custom headers), it works either through the Nexow proxy (default) or **browser-direct** — the same flag-gated transport as Alpha Vantage / Massive (`localStorage['nexow:td-direct'] = '1'`).

## Symbol format

- **US stocks/ETFs/indices:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **Forex:** `BASE/QUOTE` slash pair — `EUR/USD`, `GBP/USD`
- **Crypto:** `BASE/QUOTE` slash pair — `BTC/USD`, `ETH/BTC`

## Nexow interval mapping

Twelve Data's `/time_series` accepts more granularities than Nexow exposes (`45min`, `2h`, `8h` also exist upstream); only the subset below is wired.

| Nexow interval | Twelve Data `interval` |
| --------------- | ----------------------- |
| `1m`            | `1min`                   |
| `5m`            | `5min`                   |
| `15m`           | `15min`                  |
| `30m`           | `30min`                  |
| `1h`            | `1h`                     |
| `4h`            | `4h`                     |
| `1d`            | `1day`                   |
| `1w`            | `1week`                  |
| `1M`            | `1month`                 |

## Core endpoint (chart data)

### Time series

```
GET /time_series?symbol=AAPL&interval=1day&outputsize=300&timezone=UTC&apikey=KEY
```

| Parameter    | Required | Values / notes                                                          |
| ------------ | -------- | -------------------------------------------------------------------------- |
| `symbol`     | yes      | Per the symbol format above                                                |
| `interval`   | yes      | Per the mapping table (plus upstream-only values Nexow doesn't use)        |
| `outputsize` | no       | Bar **count** ending at the most recent bar, 1–5000 (default 30). Nexow always passes its requested `limit` directly — no lookback-window math needed, unlike venues addressed by date range. |
| `timezone`   | no       | `Exchange`, `UTC`, or an IANA name. Nexow always pins `UTC` so `datetime` values are unambiguous. |
| `start_date`/`end_date` | no | Alternative to `outputsize` — Nexow doesn't use these                 |

Response:

```json
{
  "meta": { "symbol": "AAPL", "interval": "1day", "currency": "USD", "exchange": "NASDAQ", "exchange_timezone": "America/New_York" },
  "values": [
    { "datetime": "2026-07-28", "open": "185.20", "high": "185.45", "low": "185.10", "close": "185.32", "volume": "1234567" }
  ],
  "status": "ok"
}
```

| Field           | Meaning                                                                 |
| --------------- | -------------------------------------------------------------------------- |
| `values[].datetime` | `yyyy-mm-dd` (daily+) or `yyyy-mm-dd HH:MM:SS` (intraday) — **zone-less**, even with `timezone=UTC` requested. Nexow appends `Z` before parsing when a time part is present so it's never misread as local time; a date-only string already parses as UTC midnight. |
| `open`/`high`/`low`/`close`/`volume` | Decimal **strings**, not numbers                          |

`values[]` is returned **most-recent-first**; the adapter sorts ascending before charting. Forex rows carry no `volume` field — it defaults to 0.

## Gotchas

- **Errors ride HTTP 200.** A bad key, bad symbol, or exhausted credits comes back as `{ status: "error", code, message }` with a 200 status — always check `status` before trusting a response; don't rely on the HTTP status code alone.
- **`datetime` is zone-less.** Even with `timezone=UTC` pinned, the string has no `Z`/offset suffix — treat a bare `yyyy-mm-dd HH:MM:SS` as UTC, not local time.
- `values[]` is newest-first; anything consuming it directly (rather than through `fetchHistory`) must reverse/sort before charting.
- Free tier is credit-metered per minute (8/min, 800/day) — every `/time_series` call, including polling ticks, spends a credit.
- Live updates poll rather than stream: ~30s for intraday intervals, ~60s for `1day`/`1week`/`1month` — deliberately conservative given the per-minute credit cap.
- Scope is **data only** — no account, positions, or trading methods.
