# Curve Finance

Stablecoin / pegged-asset **DEX** — keyless USD price history for any
Curve-tracked token, plus real pair OHLC inside a chosen pool.

## Auth

**Keyless.** No fields at all. `validate()` proves `prices.curve.finance` is
reachable with the cheapest real read: DAI's USD price history on Ethereum.

## Routing — browser-direct, keyless

`prices.curve.finance` is probed live with `Access-Control-Allow-Origin: *`
on GETs from our origin, so every call runs straight from the browser — no
key, no Nitro proxy (the Polymarket shape). This adapter only reaches
`prices.curve.finance`; Curve's separate pool/volume/APY catalog host,
`api.curve.finance` (`/api/getPools/{chain}/{type}`, `/api/getVolumes/{chain}`),
is intentionally **not** wired as a typed capability — widgets reach it via
`ctx.data.http()` instead, which is also where you'd look up a pool's address
to build a Curve symbol (see below).

## Two chart endpoints — token mode vs. pool mode

The venue supports **two different addressing modes**, which return
structurally different data:

### Token mode — USD price history (flat candles)

```
GET https://prices.curve.finance/v1/usd_price/{chain}/{token}/history?interval=minute|hour|day&start={unixSec}&end={unixSec}
→ { data: [ { price, timestamp }, … ] }
```

One `{ price, timestamp }` point per row — a **sampled USD price series, not
OHLC** — so each point becomes a flat candle (`open=high=low=close=price`,
`volume: 0`), the same honest rendering Polymarket/Kalshi use for
probability lines. `interval` here has **no multiplier** — only
`minute`/`hour`/`day` — so a Nexow interval snaps to the nearest of those
three units (`curveTokenInterval`). `timestamp` is **naive UTC** (no zone
suffix in the API response) — the adapter appends `Z` before parsing so it
isn't misread in the browser's local zone.

### Pool mode — real pair OHLC (no volume)

```
GET https://prices.curve.finance/v1/ohlc/{chain}/{pool}?main_token={0x…}&reference_token={0x…}&agg_number={n}&agg_units=minute|hour|day&start={unixSec}&end={unixSec}
→ { data: [ { time, open, high, low, close }, … ] }
```

Real OHLC for the `main_token`/`reference_token` pair **inside that specific
pool** — `time` is already unix seconds. **No volume field** — pool-mode
candles always carry `volume: 0` too (same as token mode, just for a
different reason: the endpoint doesn't serve it). `agg_number`/`agg_units`
is Curve's own aggregation vocabulary (documented via its OpenAPI at
`/feeds-docs`):

| Nexow interval | `agg_number` | `agg_units` |
| --- | --- | --- |
| `1m`/`5m`/`15m`/`30m` | 1/5/15/30 | `minute` |
| `1h`/`4h` | 1/4 | `hour` |
| `1d`/`1w` | 1/7 | `day` |

Unrecognized intervals default to the `1h` row. Unlike token mode, pool mode
keeps the multiplier (`agg_number`), so its interval resolution is exact, not
snapped.

## Symbol addressing

Segments split on `:` or `/`; a leading non-address segment names the chain
(default `ethereum`). Address count decides the mode — **1 address = token
mode, 3 addresses = pool mode**; any other count throws.

| You type | Mode | Means |
| --- | --- | --- |
| `0x6b17…271d0f` | token | DAI USD price history on `ethereum` (default chain) |
| `arbitrum:0xaf88…e5831` | token | USDC price history on Arbitrum |
| `0xbebc…ff1c7:0x6b17…271d0f/0xa0b8…06eb48` | pool | pair OHLC for that main/reference token pair inside pool `0xbebc…ff1c7` on `ethereum` |

Pool/token addresses aren't looked up by this adapter — get them from
`/api/getPools/{chain}/{type}` on `api.curve.finance` via `ctx.data.http()`.

## Gotchas

- **Token mode and pool mode return structurally different series** — a flat
  probability-style line (token) vs. real OHLC (pool) — pick the mode
  deliberately, don't assume one symbol shape covers both use cases for the
  same asset.
- **Neither mode ever has volume.** Don't build a volume-dependent Curve
  widget.
- **No order placement.** A Curve swap is an on-chain transaction signed
  with the wallet's secp256k1 private key — the key-downgrade this codebase
  refuses (Polymarket precedent). Data-only; catalog marks `trading: false`.
- Token-mode timestamps are naive UTC strings — if you ever call the raw API
  yourself (outside this adapter, e.g. via `ctx.data.http()`), remember to
  treat them as UTC, not local time.
