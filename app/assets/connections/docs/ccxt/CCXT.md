# CCXT

Unified crypto **OHLCV** across many exchanges via the [ccxt](https://ccxt.com/)
npm library — one symbol/interval vocabulary for markets that would otherwise
need a bespoke adapter each. **v1 scope: keyless public candle data only.**

## Auth

**Keyless.** No API key field. The connection's only configuration is
`exchangeId` (a text field, e.g. `binance`), which selects which ccxt exchange
class handles the request — it is configuration, not a credential. Passing
`apiKey` / `meta.secret` / `meta.passphrase` is explicitly rejected by
`validate()` with guidance to use that exchange's dedicated Nexow connector
instead.

## Routing — browser-side, keyless, **allow-listed exchanges only**

The `ccxt` library normally assumes a server runtime, but this adapter runs it
**straight in the browser** (lazy `await import('ccxt')`, split into its own
chunk so it only loads when a CCXT connection is actually used — never a
top-level import). That only works for exchanges whose public kline endpoints
answer our origin's CORS preflight. The allow-list, curl-verified with an
`Origin` header (2026-07-29):

```
CCXT_BROWSER_EXCHANGES = ['binance', 'okx', 'bybit', 'bitget', 'cryptocom']
```

Any other `exchangeId` — including ones ccxt itself supports, like `kucoin`,
`gate`, `mexc`, which sent no ACAO to a browser-origin probe — is **rejected
client-side** before any network call, with the message pointing at Nexow's
dedicated connector for that venue if one exists. A node-side ccxt success is
never proof of browser CORS; extending this list requires a fresh curl probe.

## What it normalizes

Only `fetchOHLCV` → candles. That's it — no account balances, no order book,
no trading. Keys/trading for any of these exchanges belong to that exchange's
own dedicated Nexow connector (e.g. binance, okx, bybit), whose proxy keeps
HMAC secrets off the browser; wiring keys through browser-side ccxt would mean
holding raw exchange secrets in browser JS.

| ccxt OHLCV row | → Candle |
| --- | --- |
| `[0]` epoch ms | `time` (÷1000, unix seconds) |
| `[1..4]` open/high/low/close | passed through |
| `[5]` volume | passed through |

`fetchHistory` clamps `limit` to 1–1000 and calls `ex.fetchOHLCV(symbol, timeframe, undefined, limit)`
(no explicit `since` — most recent bars). Rows are deduped/sorted ascending by
the shared `toCandle` mapper.

## Symbol & interval addressing

- **Symbol**: ccxt's unified `BASE/QUOTE` form, e.g. `BTC/USDT`. `BTC-USDT`
  and `btc_usdt` are also accepted (`-`/`_` normalized to `/`, upper-cased).
  Defaults to `BTC/USDT` if empty. The exchange itself is picked by the
  connection's `exchangeId`, **not** by the symbol string.
- **Interval**: `1m 5m 15m 30m 1h 4h 1d 1w 1M` — these tokens are ccxt
  timeframes AND already match Nexow's own interval vocabulary 1:1, so no
  translation table is needed. Unrecognized intervals default to `1h`.

## Gotchas

- **One exchange instance per `exchangeId`, cached as a shared promise** — the
  first widget to use a given exchange pays the `import()` + `loadMarkets()`
  cost; concurrent widgets on the same exchange share that in-flight promise
  rather than racing separate loads. A failed boot is NOT cached (evicted on
  reject) so a transient failure doesn't poison later attempts.
- **Poll cadence**: live updates poll `fetchOHLCV` (ccxt has no unified
  browser WebSocket layer here) — 15s for `m`/`h` timeframes, 60s for `1d`/`1w`/`1M`
  (ccxt's own internal rate limiter also throttles).
- **No trading, no account data, ever, for this connector** — this is a
  deliberate v1 scope line, not a missing feature; connect the venue's own
  adapter for that.
