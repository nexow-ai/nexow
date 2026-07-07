# IQFeed (DTN)

Local reference for the IQFeed Historical data feed used in Nexow. Derived from the [IQFeed developer docs](http://www.iqfeed.net/dev/main.cfm) and trimmed for offline use.

## Overview

IQFeed is a **data-only** provider (no trading) from DTN. Unlike a REST API, it is reached through **DTN's IQConnect client running on your own machine** — `IQConnect.exe` logs in with your DTN account and exposes a set of raw TCP sockets on loopback:

| Port (default) | Purpose                            | Used by Nexow |
| -------------- | ---------------------------------- | ------------- |
| 5009           | Level 1 streaming quotes (ticks)   | no            |
| **9100**       | **Lookup / Historical data**       | **yes** (history) |
| 9200           | Level 2 market depth               | no            |
| 9300           | Admin / connection stats           | no            |
| **9400**       | **Derivative / streaming interval bars** | **yes** (live) |

| Property     | Value                                                        |
| ------------ | ----------------------------------------------------------- |
| **Transport**| Raw TCP socket to the local IQConnect Lookup port (9100)    |
| **Auth**     | None on the socket — IQConnect holds your DTN login         |
| **Output**   | Line-oriented CSV terminated by `!ENDMSG!`                   |
| **CORS**     | n/a — local socket, no public host                          |
| **Errors**   | An `E,<message>` line (e.g. `E,!NO_DATA!`)                   |

Because a browser cannot open raw TCP sockets, every call funnels through the Nexow server (`/api/connections/iqfeed`), which reaches the loopback socket server-side. The host is restricted to loopback (`127.0.0.1` / `localhost`) and only `H…` Historical commands are relayed. This is the same "local" model as Interactive Brokers — **self-host Nexow alongside IQConnect.**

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

### Response row layouts (historical)

Note IQFeed's **High, Low, Open, Close** column order here.

- **Interval (`HIX`)**: `YYYY-MM-DD HH:MM:SS,High,Low,Open,Close,TotalVolume,PeriodVolume,NumberOfTrades`
- **Daily/weekly/monthly (`HDX`/`HWX`/`HMX`)**: `YYYY-MM-DD,High,Low,Open,Close,PeriodVolume,OpenInterest`

## Live streaming (interval bars)

Live candles come from the **Derivative Data** port (9400), not by re-polling history. A `BW` watch streams the forming and completed bars:

```
BW,[Symbol],[Interval],[BeginDateTime],[MaxDays],[MaxDatapoints],[BeginFilter],[EndFilter],[RequestID],[IntervalType],[Reserved],[UpdateInterval]<CR><LF>
```

Bar messages are prefixed with the bar type and stream until you `BR,[Symbol]` (unwatch):

- `BH` — backfill history bar · `BC` — a just-completed bar · `BU` — the current forming bar (pushed every `UpdateInterval` seconds)
- Layout (note **Open, High, Low, Close** here — the *opposite* of the historical HLOC order):
  `[ReqID,]B{H,C,U},Symbol,YYYY-MM-DD HH:MM:SS,Open,High,Low,Close,TotalVolume,PeriodVolume,NumberOfTrades`
- `n,[Symbol]` signals an invalid symbol.

Because a browser can't hold a raw TCP socket, the adapter opens a **Server-Sent Events** stream to `/api/connections/iqfeed/stream`; the Nexow server holds the 9400 socket, issues the `BW` watch (and the `BR` unwatch on disconnect), and forwards each bar line.

## Nexow adapter notes

- **History** maps both HLOC layouts onto the common Candle shape, reading the period volume (interval field 6, daily field 5) and sorting ascending for charting.
- **Live updates stream** intraday candles in real time over SSE (`BW`/`BU`/`BC`). Daily/weekly/monthly intervals have no streaming bar type, so they — and any stream failure (route unavailable, socket dropped) — fall back to polling (`pollingSubscribe`).
- Timestamps are IQFeed's bare Eastern-time stamps, read as UTC for a deterministic result (the same pragmatic choice the Alpha Vantage adapter makes).
- Scope is **data only** — no account, positions, or trading methods.
- There is **no browser-direct path**: the sockets are local and browsers can't open raw TCP, so both history and the live stream hop through the Nexow server to your local IQConnect.
