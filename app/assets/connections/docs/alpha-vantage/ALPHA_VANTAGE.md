# Alpha Vantage

Local reference for the Alpha Vantage APIs used in Nexow. Derived from the [official documentation](https://www.alphavantage.co/documentation/) and cleaned for offline use.

## Overview

Alpha Vantage is a **data-only** provider (no trading). All endpoints share a single base URL, differentiated by the `function` query parameter. Authentication is a plain API key passed as a query parameter — no OAuth, no bearer token.

| Property        | Value                                    |
| --------------- | ---------------------------------------- |
| **Base URL**    | `https://www.alphavantage.co/query`      |
| **Auth**        | `&apikey=YOUR_KEY` query parameter       |
| **Output**      | JSON (default) or CSV (`&datatype=csv`)  |
| **Free tier**   | 25 requests/day, 5 requests/minute       |
| **Premium**     | Up to 1,200 requests/minute              |

Rate-limit violations **and premium-only requests** return a polite JSON `"Note"` or `"Information"` field (HTTP 200), not an error status code. The adapter checks for these fields and throws the message.

Transport: through the Nexow proxy (`/api/connections/alpha-vantage`) by default, or **browser-direct** under the flag-gated experiment shared with OANDA / Alpaca / Intrinio (`localStorage['nexow:av-direct'] = '1'`) — AV serves `ACAO: *` and the key rides as a query param with no custom headers, so the direct call is a "simple" CORS request with no preflight.

## What a widget can actually call

**Only `ctx.data.history()` / `ctx.data.subscribe()` — nothing else.** The adapter implements no `restGet`, so there is **no `ctx.data.venueGet()`** for this venue: the fundamentals / technical-indicator / news / commodity / economic functions listed further down are reachable only from the adapter's own code, not from generated widget code. If a widget needs those, use a venue whose card lists `venue REST` (e.g. Massive), or a keyless endpoint via `ctx.data.http()`.

`history()`/`subscribe()` chart **equities only**. The adapter maps every interval onto the `TIME_SERIES_*` family and passes the requested symbol as `symbol=` — it never calls `FX_*`, `CRYPTO_*`, `DIGITAL_CURRENCY_*` or the commodity functions. An FX or crypto pair passed as a symbol will not chart here; use a dedicated FX/crypto venue instead.

## Symbol format

- **US stocks/ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **International:** ticker + exchange suffix — `TSCO.LON` (London), `SHOP.TRT` (Toronto), `MBG.DEX` (XETRA), `RELIANCE.BSE` (Bombay)

The forms below are how *Alpha Vantage* addresses non-equity data. They are **not** usable as a Nexow `symbol` (see above) — they belong to functions the adapter never calls:

- **Forex (FX_* functions):** ISO currency codes — `from_symbol=EUR&to_symbol=USD`
- **Crypto (CRYPTO_* / DIGITAL_CURRENCY_* functions):** crypto symbol + market — `symbol=BTC&market=USD`

To look a ticker up by hand (not from widget code — see above), AV offers `SYMBOL_SEARCH`: `&function=SYMBOL_SEARCH&keywords=microsoft`.

## Nexow interval mapping

| Nexow interval | Alpha Vantage function     | AV `interval` param |
| -------------- | -------------------------- | ------------------- |
| `1m`           | `TIME_SERIES_INTRADAY`     | `1min`              |
| `5m`           | `TIME_SERIES_INTRADAY`     | `5min`              |
| `15m`          | `TIME_SERIES_INTRADAY`     | `15min`             |
| `30m`          | `TIME_SERIES_INTRADAY`     | `30min`             |
| `1h`           | `TIME_SERIES_INTRADAY`     | `60min`             |
| `1d`           | `TIME_SERIES_DAILY`        | —                   |
| `1w`           | `TIME_SERIES_WEEKLY`       | —                   |
| `1M`           | `TIME_SERIES_MONTHLY`      | —                   |

There is no `4h`: any interval outside this table (including `4h`) silently falls back to `TIME_SERIES_DAILY`.

## Core endpoints (chart data)

### TIME_SERIES_INTRADAY

```
GET /query?function=TIME_SERIES_INTRADAY&symbol=IBM&interval=5min&apikey=KEY
```

| Parameter    | Required | Values / notes                                |
| ------------ | -------- | --------------------------------------------- |
| `symbol`     | yes      | Equity ticker                                 |
| `interval`   | yes      | `1min`, `5min`, `15min`, `30min`, `60min`      |
| `outputsize` | no       | `compact` (last 100, default) or `full` (30d)  |
| `adjusted`   | no       | `true` (default) or `false`                    |
| `month`      | no       | `YYYY-MM` to query a specific historical month |

Response nests candles under `"Time Series (Xmin)"`:

```json
{
  "Time Series (5min)": {
    "2024-01-15 16:00:00": {
      "1. open": "185.2300",
      "2. high": "185.4500",
      "3. low": "185.1000",
      "4. close": "185.3200",
      "5. volume": "1234567"
    }
  }
}
```

### TIME_SERIES_DAILY

```
GET /query?function=TIME_SERIES_DAILY&symbol=IBM&apikey=KEY
```

| Parameter    | Required | Values / notes                                                    |
| ------------ | -------- | ----------------------------------------------------------------- |
| `symbol`     | yes      | Equity ticker                                                     |
| `outputsize` | no       | `compact` (last 100) or `full` (20+ years; **premium keys only**) |

Response nests under `"Time Series (Daily)"` with the same `"1. open"` field pattern.

> **Free-key gotcha (daily and coarser).** The adapter sends `outputsize=full` whenever the requested `limit` exceeds 100 — and `history()`'s default limit is **300**. On a FREE key `full` is refused with an `"Information"` note, which the adapter throws, so a default daily/weekly/monthly `history()` call fails outright. Pass `limit: 100` (or less) for a free key; `full` only works on a premium key.

`TIME_SERIES_DAILY_ADJUSTED` adds `"5. adjusted close"`, `"6. volume"`, `"7. dividend amount"`, `"8. split coefficient"` (premium).

### TIME_SERIES_WEEKLY / MONTHLY

```
GET /query?function=TIME_SERIES_WEEKLY&symbol=IBM&apikey=KEY
GET /query?function=TIME_SERIES_MONTHLY&symbol=IBM&apikey=KEY
```

Response keys: `"Weekly Time Series"` / `"Monthly Time Series"`. Same OHLCV field pattern.

### GLOBAL_QUOTE

Real-time quote for a single ticker. Used by the adapter for key validation.

```
GET /query?function=GLOBAL_QUOTE&symbol=IBM&apikey=KEY
```

Returns `"Global Quote"` with fields `"01. symbol"`, `"02. open"`, `"05. price"`, `"06. volume"`, `"08. previous close"`, etc.

## Forex endpoints

| Function       | Description                | Key params                              |
| -------------- | -------------------------- | --------------------------------------- |
| `FX_INTRADAY`  | Intraday FX candles        | `from_symbol`, `to_symbol`, `interval`  |
| `FX_DAILY`     | Daily FX candles           | `from_symbol`, `to_symbol`              |
| `FX_WEEKLY`    | Weekly FX candles          | `from_symbol`, `to_symbol`              |
| `FX_MONTHLY`   | Monthly FX candles         | `from_symbol`, `to_symbol`              |

FX response nests under `"Time Series FX (Xmin)"` / `"Time Series FX (Daily)"` etc. with the same numbered-key OHLC pattern.

## Crypto endpoints

| Function                  | Description               | Key params            |
| ------------------------- | ------------------------- | --------------------- |
| `CRYPTO_INTRADAY`         | Intraday crypto candles   | `symbol`, `market`, `interval` |
| `DIGITAL_CURRENCY_DAILY`  | Daily crypto candles      | `symbol`, `market`    |
| `DIGITAL_CURRENCY_WEEKLY` | Weekly crypto candles     | `symbol`, `market`    |
| `DIGITAL_CURRENCY_MONTHLY`| Monthly crypto candles    | `symbol`, `market`    |

## Other data categories

These are documented for reference only — **none of them is reachable from widget code** (no `venueGet` on this venue; see "What a widget can actually call" above). The proxy's function allow-list covers them because the adapter is the only caller.

| Category               | Example functions                                                |
| ---------------------- | ---------------------------------------------------------------- |
| Fundamentals           | `OVERVIEW`, `INCOME_STATEMENT`, `BALANCE_SHEET`, `CASH_FLOW`, `EARNINGS` |
| Technical Indicators   | `SMA`, `EMA`, `RSI`, `MACD`, `BBANDS`, `STOCH`, `ADX`, `ATR`, `VWAP` (50+ total) |
| Alpha Intelligence     | `NEWS_SENTIMENT`, `TOP_GAINERS_LOSERS`, `INSIDER_TRANSACTIONS`   |
| Commodities            | `WTI`, `BRENT`, `NATURAL_GAS`, `COPPER`, `WHEAT`, `CORN`, `COFFEE` |
| Economic Indicators    | `REAL_GDP`, `CPI`, `INFLATION`, `UNEMPLOYMENT`, `TREASURY_YIELD` |
| Index Data             | `DJIA`, `SPX`, `IXIC`, `NDX`, `VIX`, `RUT`                     |
| Options                | `REALTIME_OPTIONS`, `HISTORICAL_OPTIONS`                         |

## Nexow adapter notes

- `history()` clamps `limit` to 1…5000, maps the AV date-keyed `{"1. open": "…"}` objects onto the common Candle shape, sorts ascending, and slices to the last `limit` bars. `outputsize` is `full` when `limit > 100`, else `compact` (see the free-key gotcha above).
- Timestamps: AV's intraday keys carry no zone; they are parsed with `Date.parse` as given.
- Live updates use polling (`pollingSubscribe`): ~30s for intraday, ~60s for daily and coarser — deliberately slow, because the free tier is heavily rate-limited.
- `validate()` calls `GLOBAL_QUOTE` for `IBM` and requires `"Global Quote"."01. symbol"`; a rate-limited or invalid key surfaces AV's own `Note`/`Information`/`Error Message` text.
- Scope is **data only** — no account, positions, or trading methods.

## External references

- [Official documentation](https://www.alphavantage.co/documentation/)
- [Get a free API key](https://www.alphavantage.co/support/#api-key)
- [Premium pricing](https://www.alphavantage.co/premium/)
