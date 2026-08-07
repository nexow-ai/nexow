# Finnhub

Local reference for the Finnhub market-data APIs used in Nexow. Derived from the [official documentation](https://finnhub.io/docs/api) and cleaned for offline use.

## Overview

Finnhub is a **data-only** provider (no trading) covering global stocks, forex, and crypto. All endpoints share a single base URL and are addressed by REST path. Authentication is a plain API key passed as the `token` query parameter — no OAuth, no bearer token.

| Property        | Value                                                                 |
| --------------- | ---------------------------------------------------------------------- |
| **Base URL**    | `https://finnhub.io/api/v1`                                          |
| **Auth**        | `?token=YOUR_KEY` query parameter                                    |
| **Output**      | JSON                                                                  |
| **CORS**        | `Access-Control-Allow-Origin: *` on preflight + actual (verified 2026-07-28) — a simple GET with a query-param key triggers no preflight at all |
| **Errors**      | Some failures arrive as `{ error: "..." }` JSON (HTTP 200 or an error status); rate limits ride HTTP 429 |
| **Rate limit**  | Free tier: 60 API calls/minute                                        |

Because Finnhub sends permissive CORS and the key rides as a query param (no custom headers), it works either through the Nexow proxy (default) or **browser-direct** — the same flag-gated transport as Alpha Vantage / Massive (`localStorage['nexow:finnhub-direct'] = '1'`).

**Plan caveat:** since 2025 Finnhub gates the candle endpoints (`/stock/candle`, `/crypto/candle`, `/forex/candle`) behind paid plans — a free key gets HTTP 403 on all three. `/quote` stays free on every plan, so Nexow's `validate()` reads that instead of a candle, meaning a free key still connects even though chart data will fail until upgraded. The adapter translates a candle 403 into a clear "requires a paid Finnhub subscription" error rather than surfacing the bare upstream body.

## Symbol format

- **US stocks/ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **Forex:** `BROKER:PAIR` — the broker prefix must be one Finnhub actually quotes FX through: `OANDA:EUR_USD`, `FXCM:EUR_USD`, `FOREX.COM:EUR_USD`, `FXPRO:EUR_USD`, `PEPPERSTONE:EUR_USD`, `ICMTRADER:EUR_USD`
- **Crypto:** `EXCHANGE:PAIR` — any other prefix before the `:` is treated as a crypto exchange, e.g. `BINANCE:BTCUSDT`, `COINBASE:BTC-USD`

The Nexow adapter decides which candle endpoint to call purely from the symbol shape: no `:` → `/stock/candle`; a `:`-prefixed symbol whose prefix is one of the six FX brokers above → `/forex/candle`; any other `:`-prefixed symbol → `/crypto/candle`. Use Finnhub's own `/forex/symbol` and `/crypto/symbol` lookups (not wired in Nexow) to discover valid pairs per exchange/broker.

## Nexow interval mapping

| Nexow interval | Finnhub `resolution` |
| --------------- | -------------------- |
| `1m`            | `1`                   |
| `5m`            | `5`                   |
| `15m`           | `15`                  |
| `30m`           | `30`                  |
| `1h`            | `60`                  |
| `1d`            | `D`                   |
| `1w`            | `W`                   |
| `1M`            | `M`                   |

## Core endpoints (chart data)

### Candles

```
GET /stock/candle?symbol=AAPL&resolution=D&from=1700000000&to=1700600000&token=KEY
GET /forex/candle?symbol=OANDA:EUR_USD&resolution=60&from=...&to=...&token=KEY
GET /crypto/candle?symbol=BINANCE:BTCUSDT&resolution=5&from=...&to=...&token=KEY
```

| Parameter    | Required | Values / notes                                          |
| ------------ | -------- | -------------------------------------------------------- |
| `symbol`     | yes      | Per the symbol format above                               |
| `resolution` | yes      | `1`, `5`, `15`, `30`, `60`, `D`, `W`, `M`                 |
| `from`/`to`  | yes      | UNIX timestamps (seconds), interval bounds                |

Response is **parallel arrays** plus a status flag, not row objects:

```json
{
  "s": "ok",
  "t": [1700000000, 1700000060],
  "o": [185.20, 185.25],
  "h": [185.45, 185.40],
  "l": [185.10, 185.20],
  "c": [185.32, 185.30],
  "v": [1234567, 45000]
}
```

| Field | Meaning                                             |
| ----- | ---------------------------------------------------- |
| `s`   | `"ok"` or `"no_data"` — Nexow treats `no_data` (or a missing `t` array) as an empty result |
| `t`   | Bar-open time, unix **seconds** (already UTC, no conversion needed) |
| `o`/`h`/`l`/`c` | OHLC, indexed parallel to `t`                  |
| `v`   | Volume, indexed parallel to `t`                      |

Nexow zips the arrays index-by-index into Candle rows, drops non-finite rows, and sorts ascending.

### Quote (used for validation)

```
GET /quote?symbol=AAPL&token=KEY
```

Returns `{ c, h, l, o, pc, t, ... }` (`c` = current price). `validate()` checks `c` is a number; this endpoint stays free on every plan, unlike the candle endpoints.

## Gotchas

- **Candle endpoints require a paid plan.** A free key gets HTTP 403 on `/stock/candle`, `/crypto/candle`, and `/forex/candle`; `fetchHistory` surfaces this as "Finnhub candles are not included in this API key's plan" rather than the bare 403.
- **`validate()` deliberately avoids candles** — it reads `/quote` so a free key still shows as connected, even though chart widgets will fail with the message above until upgraded.
- Some failures arrive as `{ error: "..." }` JSON rather than (or in addition to) a non-2xx status; the adapter checks for this field on every response.
- Free tier is capped at 60 calls/minute — a widget fanning out across many symbols can hit this quickly.
- Live updates poll rather than stream: ~15s for intraday resolutions (`1`/`5`/`15`/`30`/`60`), ~60s for `D`/`W`/`M`.
- Browser-direct is a simple GET (key as a query param, no custom headers) — no CORS preflight is triggered at all when the `nexow:finnhub-direct` flag is on.
- Scope is **data only** — no account, positions, or trading methods.
