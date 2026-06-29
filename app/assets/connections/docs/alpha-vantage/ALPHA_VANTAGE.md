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

Rate-limit violations return a polite JSON `"Note"` or `"Information"` field (HTTP 200), not an error status code. The adapter checks for these fields and surfaces the message.

## Symbol format

- **US stocks/ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **International:** ticker + exchange suffix — `TSCO.LON` (London), `SHOP.TRT` (Toronto), `MBG.DEX` (XETRA), `RELIANCE.BSE` (Bombay)
- **Forex (FX_* functions):** ISO currency codes — `from_currency=EUR&to_currency=USD`
- **Crypto (CRYPTO_* functions):** crypto symbol + market — `symbol=BTC&market=USD`

Use the `SYMBOL_SEARCH` function to look up any ticker: `&function=SYMBOL_SEARCH&keywords=microsoft`.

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
| `outputsize` | no       | `compact` (last 100) or `full` (20+ years; premium keys only)     |

Response nests under `"Time Series (Daily)"` with the same `"1. open"` field pattern.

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

| Category               | Example functions                                                |
| ---------------------- | ---------------------------------------------------------------- |
| Fundamentals           | `OVERVIEW`, `INCOME_STATEMENT`, `BALANCE_SHEET`, `CASH_FLOW`, `EARNINGS` |
| Technical Indicators   | `SMA`, `EMA`, `RSI`, `MACD`, `BBANDS`, `STOCH`, `ADX`, `ATR`, `VWAP` (50+ total) |
| Alpha Intelligence     | `NEWS_SENTIMENT`, `TOP_GAINERS_LOSERS`, `INSIDER_TRANSACTIONS`   |
| Commodities            | `WTI`, `BRENT`, `NATURAL_GAS`, `COPPER`, `WHEAT`, `CORN`, `COFFEE` |
| Economic Indicators    | `REAL_GDP`, `CPI`, `INFLATION`, `UNEMPLOYMENT`, `TREASURY_YIELD` |
| Index Data             | `DJIA`, `SPX`, `IXIC`, `NDX`, `VIX`, `RUT`                     |
| Options                | `REALTIME_OPTIONS`, `HISTORICAL_OPTIONS`                         |

## External references

- [Official documentation](https://www.alphavantage.co/documentation/)
- [Get a free API key](https://www.alphavantage.co/support/#api-key)
- [Premium pricing](https://www.alphavantage.co/premium/)
