# IQFeed (DTN)

Local reference for the IQFeed Historical data feed used in Nexow. Derived from the [IQFeed developer docs](http://www.iqfeed.net/dev/main.cfm) and trimmed for offline use.

## Overview

IQFeed is a **data-only** provider (no trading) from DTN. Unlike a REST API, it is reached through **DTN's IQConnect client running on your own machine** — `IQConnect.exe` logs in with your DTN account and exposes a set of raw TCP sockets on loopback:

| Port (default) | Purpose                          | Used by Nexow |
| -------------- | -------------------------------- | ------------- |
| 5009           | Level 1 streaming quotes         | no            |
| **9100**       | **Lookup / Historical data**     | **yes**       |
| 9200           | Level 2 market depth             | no            |
| 9300           | Admin / connection stats         | no            |

| Property     | Value                                                        |
| ------------ | ----------------------------------------------------------- |
| **Transport**| Raw TCP socket to the local IQConnect Lookup port (9100)    |
| **Auth**     | None on the socket — IQConnect holds your DTN login         |
| **Output**   | Line-oriented CSV terminated by `!ENDMSG!`                   |
| **CORS**     | n/a — local socket, no public host                          |
| **Errors**   | An `E,<message>` line (e.g. `E,!NO_DATA!`)                   |

Because a browser cannot open raw TCP sockets, every call funnels through the Nexow server (`/api/connectors/iqfeed`), which reaches the loopback socket server-side. The host is restricted to loopback (`127.0.0.1` / `localhost`) and only `H…` Historical commands are relayed. This is the same "local" model as Interactive Brokers — **self-host Nexow alongside IQConnect.**

## Connection

- **IQConnect host** — stored as the connection's key; defaults to `127.0.0.1`. Must be a loopback address.
- **Lookup port** — defaults to `9100`.

Start and log into IQConnect before connecting. `validate()` proves the client is up by requesting one daily `AAPL` bar.

## Symbol format

- **US equities / ETFs:** plain ticker — `AAPL`, `MSFT`, `SPY`
- **Futures:** IQFeed codes — `@ES#` (continuous front-month E-mini S&P), `@NQ#`, or a dated month like `@ESU24`
- **Indices / FX / options:** per DTN symbology (see the developer docs)

## Nexow interval mapping

Intraday intervals use the `HIX` interval-bars command with a **seconds** bar size; daily and coarser use the dedicated `HDX` / `HWX` / `HMX` commands.

| Nexow interval | Command | Bar size      |
| -------------- | ------- | ------------- |
| `1m`           | `HIX`   | `60` seconds  |
| `5m`           | `HIX`   | `300` seconds |
| `15m`          | `HIX`   | `900` seconds |
| `30m`          | `HIX`   | `1800` seconds|
| `1h`           | `HIX`   | `3600` seconds|
| `4h`           | `HIX`   | `14400` seconds|
| `1d`           | `HDX`   | daily         |
| `1w`           | `HWX`   | weekly        |
| `1M`           | `HMX`   | monthly       |

## Historical commands

```
HIX,[Symbol],[Interval],[MaxDatapoints],[DataDirection],[RequestID],[DatapointsPerSend]<CR><LF>
HDX,[Symbol],[MaxDatapoints],[DataDirection],[RequestID],[DatapointsPerSend]<CR><LF>
```

- **DataDirection** `0` = newest→oldest (Nexow uses this so `MaxDatapoints` yields the most recent N bars), `1` = oldest→newest.
- **RequestID** — echoed as a prefix on every response line; the stream ends with `[RequestID],!ENDMSG!`.

### Response row layouts

Note IQFeed's **High, Low, Open, Close** column order.

- **Interval (`HIX`)**: `YYYY-MM-DD HH:MM:SS,High,Low,Open,Close,TotalVolume,PeriodVolume,NumberOfTrades`
- **Daily/weekly/monthly (`HDX`/`HWX`/`HMX`)**: `YYYY-MM-DD,High,Low,Open,Close,PeriodVolume,OpenInterest`

## Nexow adapter notes

- The adapter maps both layouts onto the common Candle shape, reading the period volume (interval field 6, daily field 5) and sorting ascending for charting.
- Timestamps are IQFeed's bare Eastern-time stamps, read as UTC for a deterministic result (the same pragmatic choice the Alpha Vantage adapter makes).
- Live updates use polling (`pollingSubscribe`): ~5s for fast intraday bars, ~15s for slower intraday, ~60s for daily+.
- Scope is **data only** — no account, positions, or trading methods.
- There is **no browser-direct path**: the socket is local and browsers can't open raw TCP, so calls always hop through the Nexow server to your local IQConnect.
