# Kraken (Spot)

Local reference for the Kraken spot API used in Nexow: candles, account balances
and trading. Derived from the official documentation and cleaned for offline use.
Kraken **Futures** (perpetual + dated) is a separate platform with its own host,
symbols and signing — see `kraken/futures/KRAKEN_FUTURES.md`. Data is routed by
symbol: a Futures-prefixed symbol (`PI_`/`PF_`/`FI_`/`FF_`) uses the Futures path,
everything else is spot.

## API surface

| Surface | Base URL | Description |
| --- | --- | --- |
| **REST** | `api.kraken.com` | Candle history (`/0/public/`), account + trading (`/0/private/`). |
| **WebSocket v2** | `ws.kraken.com/v2` | Live `ohlc` candle stream (public, keyless). |

Kraken's REST API sends **no CORS headers** for our origin, so every REST call —
even keyless public market data — routes through the Nexow Nitro proxy
(`/api/connections/kraken`). The live chart, by contrast, streams **browser-direct**
over the public WebSocket (a WebSocket has no CORS preflight). Private calls are
signed server-side, keeping the secret off the wire to anyone but Kraken.

## Auth (API key)

A Kraken API key has two parts, both collected at connect:

- **API key** — the public key id.
- **Private key** — the base64 secret paired with it.

Private requests are signed with
`API-Sign = base64(HMAC-SHA512(base64decode(secret), path + SHA256(nonce + postData)))`,
sent as the `API-Sign` header alongside `API-Key`; the `nonce` is a strictly
increasing integer minted per call. These keys are **live only** — Kraken spot has
no sandbox/paper environment. Public market data needs **no key**.

## Symbols

Kraken writes Bitcoin as **XBT**. Nexow accepts the concatenated REST altname form
(`XBTUSD`, `ETHUSD`, `SOLUSD`) as well as `BTC/USD`, `BTC-USD` and `BTCUSD`
(`BTC` is mapped to `XBT`). Over WebSocket v2 the same instrument is addressed as
`BASE/QUOTE` using `BTC` (e.g. `BTC/USD`) — the adapter bridges the two
conventions, so a widget always passes one symbol.

## Candles (market data)

`GET /0/public/OHLC?pair={pair}&interval={minutes}` →
`{ result: { "<INTERNAL_PAIR>": [ [time, open, high, low, close, vwap, volume, count] ], last } }`.

- `time` is unix **seconds**; **volume is index 6** (index 5 is VWAP). Candles come
  oldest-first.
- The result is keyed by Kraken's internal pair name (e.g. `XXBTZUSD`), which is
  **not** the requested string — the adapter reads the first non-`last` key.
- **interval** is in **minutes**: `1, 5, 15, 30, 60, 240, 1440, 10080`. Nexow maps
  `1m→1, 5m→5, 15m→15, 30m→30, 1h→60, 4h→240, 1d→1440, 1w→10080`.
- Kraken returns a fixed window (≤720 candles); Nexow trims to the requested count.

Live stream: subscribe to the v2 `ohlc` channel
(`{ method: "subscribe", params: { channel: "ohlc", symbol: ["BTC/USD"], interval } }`).
Each `data[]` entry carries `open/high/low/close/volume` and `interval_begin` (ISO
candle-start), which Nexow normalizes to the candle time.

## Trading (`/0/private/`)

- **Balance:** `POST /0/private/Balance` → `{ "<ASSET>": "<amount>" }` (asset codes
  carry an X/Z class prefix on legacy assets — `XXBT`→`XBT`, `ZUSD`→`USD`). Fiat /
  stablecoin balances are treated as cash; other holdings as long pseudo-positions
  (entry price unknown), mirroring Binance/Coinbase spot.
- **TradeBalance:** `POST /0/private/TradeBalance?asset=ZUSD` → `{ eb, tb, m, n, e, mf }`
  (USD-equivalent). Nexow uses `eb` as NAV, `n` as unrealized P&L, `m` as margin used.
- **Place order:** `POST /0/private/AddOrder` with
  `{ pair, type: 'buy'|'sell', ordertype: 'market'|'limit', volume, price? }` →
  `{ descr: { order }, txid: [ ... ] }`. The ack carries no fill detail, so Nexow
  reports the order as `pending` with `txid[0]` as the order id.
- **Close position:** spot has no position; Nexow market-sells the full base balance.

## External references

- [REST API](https://docs.kraken.com/api/docs/rest-api/get-ohlc-data)
- [Authentication (API-Sign)](https://docs.kraken.com/api/docs/guides/spot-rest-auth)
- [WebSocket v2 — OHLC](https://docs.kraken.com/api/docs/websocket-v2/ohlc)
