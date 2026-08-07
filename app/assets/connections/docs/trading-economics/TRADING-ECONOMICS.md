# Trading Economics

Local reference for the Trading Economics market-data APIs used in Nexow. Derived from the [official documentation](https://docs.tradingeconomics.com/) and cleaned for offline use.

## Overview

Trading Economics is a **data-only** provider (no trading) covering global macro and financial markets — equities, indices, currencies, commodities, and government bonds for 196 countries. Endpoints share a single base URL and are addressed by REST path. Authentication is a plain API key passed as the `c` query parameter — no OAuth, no token exchange. A key is the pair `client:secret` (passed verbatim as `c=client:secret`).

| Property        | Value                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| **Base URL**    | `https://api.tradingeconomics.com`                                                                                           |
| **Auth**        | `?c=client:secret` query parameter                                                                                           |
| **Output**      | JSON (`&f=json`)                                                                                                             |
| **CORS**        | reflects the request `Origin` in `Access-Control-Allow-Origin` (browser-direct capable)                                      |
| **Errors**      | HTTP status codes (401 invalid key, 409/410 plan issues) with an HTML/text body. A non-array JSON response is treated as an error. |
| **Volume**      | Market data carries **no volume** — every candle's volume is 0.                                                              |

Because Trading Economics reflects the origin in its CORS headers and the key rides as a query param (no custom headers), it works either through the Nexow proxy (default) or **browser-direct** — the same flag-gated transport as OANDA / Alpaca / Alpha Vantage / Intrinio / Massive (`localStorage['nexow:te-direct'] = '1'`). The proxy only forwards paths under `/markets/`; anything else is rejected with "Invalid Trading Economics path".

## What a widget can actually call

**Only `ctx.data.history()` / `ctx.data.subscribe()`.** The adapter implements no `restGet`, so there is **no `ctx.data.venueGet()`** for this venue — Trading Economics' macro-indicator, calendar and forecast endpoints are not reachable from generated widget code.

## Symbol format

A Trading Economics symbol is `ticker` + `:` + a market suffix:

- **Stocks:** `AAPL:US`, `MSFT:US`, `VOD:LN`
- **Indices:** `SPX:IND`, `INDU:IND`, `UKX:IND`
- **Currencies:** `EURUSD:CUR`, `GBPUSD:CUR`
- **Commodities:** `XAUUSD:CUR` (gold), `CL1:COM` (WTI crude)

The symbol is a path segment: `/markets/historical/{symbol}` (the `:` is kept un-escaped). Up to 5 comma-separated symbols are accepted per request; Nexow requests one symbol at a time.

## Nexow interval mapping

Intraday bars come from the `intraday` endpoint with an `agr` aggregation; daily bars from the `historical` endpoint (no aggregation parameter, daily granularity only).

| Nexow interval | Endpoint              | Parameter   |
| -------------- | --------------------- | ----------- |
| `1m`           | `markets/intraday`    | `agr=1m`    |
| `5m`           | `markets/intraday`    | `agr=5m`    |
| `15m`          | `markets/intraday`    | `agr=15m`   |
| `30m`          | `markets/intraday`    | `agr=30m`   |
| `1h`           | `markets/intraday`    | `agr=1h`    |
| `4h`           | `markets/intraday`    | `agr=4h`    |
| `1d`           | `markets/historical`  | —           |

`1d` is the coarsest granularity: `1w` / `1M` are **not** supported and silently fall back to daily bars, as does any other unrecognised interval. Aggregate weekly/monthly client-side from the daily series if you need them.

## Core endpoints (chart data)

### Intraday bars

```
GET /markets/intraday/{symbol}?c=client:secret&agr=15m&d1=yyyy-mm-dd&d2=yyyy-mm-dd&f=json
```

| Parameter | Required | Values / notes                                                  |
| --------- | -------- | --------------------------------------------------------------- |
| `c`       | yes      | API key (`client:secret`)                                       |
| `agr`     | no       | Aggregation: `1m`, `5m`, `10m`, `15m`, `30m`, `1h`, `2h`, `4h`  |
| `d1`/`d2` | no       | Window bounds — `yyyy-mm-dd` (or `yyyy-mm-dd HH:MM`). `d2` is limited to the **last 30 days**. |
| `f`       | no       | `json` (default), `csv`, or `html`                              |

### Historical daily bars

```
GET /markets/historical/{symbol}?c=client:secret&d1=yyyy-mm-dd&d2=yyyy-mm-dd&f=json
```

Same shape, daily granularity, no `agr`.

Both endpoints return a JSON array of OHLC rows:

| Field    | Meaning                                            |
| -------- | -------------------------------------------------- |
| `Symbol` | The TE symbol                                      |
| `Date`   | Session timestamp, **UTC** (zone suffix may be omitted) |
| `Open`   | Opening price                                      |
| `High`   | High price                                         |
| `Low`    | Low price                                          |
| `Close`  | Closing price                                      |

There is no volume field.

### Symbol quote (used for validation)

```
GET /markets/symbol/{symbol}?c=client:secret&f=json
```

Returns the current quote(s) for a symbol as a JSON array. A cheap authenticated read — `validate()` calls it for `aapl:us` and treats any JSON array (even empty) as a working key; a 401 means the key is invalid.

## Nexow adapter notes

- The adapter picks the intraday or historical endpoint from the requested interval, maps each `{Date, Open, High, Low, Close}` row onto the common Candle shape (UTC `Date` → unix seconds, volume → 0), then sorts ascending and slices to the requested limit.
- History window: `d1` is computed as `now − spanMs × limit × K` so enough bars exist despite weekends, holidays, and market-hours gaps; the intraday window is additionally clamped to the last ~29 days (TE's 30-day intraday cap). `d2` is now.
- `Date` strings are normalized to UTC before parsing — TE often omits the zone suffix, which would otherwise be read as local time.
- `validate()` reads the symbol quote for `aapl:us`; an invalid key returns HTTP 401, surfaced as a human-readable error. A non-array body (e.g. an HTML plan/error page) is also treated as invalid.
- `history()` clamps `limit` to 1…10000. `d1`/`d2` are sent date-only (`yyyy-mm-dd`), so an intraday request always covers whole days and is then sliced to the last `limit` bars.
- Live updates use polling (`pollingSubscribe`): ~60s for intraday bars, ~5m for daily — matching how slowly macro/market data refreshes.
- Scope is **data only** — no account, positions, or trading methods.
