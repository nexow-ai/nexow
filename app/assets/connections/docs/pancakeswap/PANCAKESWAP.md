# PancakeSwap

Token prices and OHLC charts across PancakeSwap-indexed chains (BNB Chain,
Ethereum, Base, …), keyless, via the explorer API behind pancakeswap.finance's
own info pages.

## Auth

**Keyless.** No fields at all. `validate()` just proves the explorer API is
reachable by charting one real day-bar for CAKE on BSC.

## Routing — open-HTTP proxy in a browser, direct off one, keyless, **undocumented**

`explorer.pancakeswap.com/api/cached/*` sends **no** `Access-Control-Allow-Origin`
(re-probed 2026-09-17: absent on a Cloudflare cache HIT *and* on a forced MISS),
so a **browser** cannot read it. From a page every call rides the generic
open-HTTP proxy at `/api/connections/http` — the PredictIt shape: still keyless,
no venue-specific Nitro route, SSRF guards and a short response cache for free. It
WAS browser-direct until the venue closed CORS (the 2026-07-29 probe echoed our
origin).

**Server-side (a bot or agent tick) still calls the explorer directly**: there is
no CORS off a page, and a *relative* proxy URL has no origin to resolve against
there. PancakeSwap stays in `app/bots/keylessProviders.ts` because of that split.

This is **not** a published/documented API — it's PancakeSwap's own frontend
backend, reused because the alternatives are dead: the legacy
`api.pancakeswap.info` returns HTTP 500 (its subgraph is gone) and
`open-api.pancakeswap.finance` no longer resolves at all. Because it's
undocumented, upstream errors are surfaced verbatim rather than translated —
expect terser failure messages than a documented API would give.

## Endpoint used

```
GET https://explorer.pancakeswap.com/api/cached/tokens/chart/{chain}/{address}/{protocol}/price?period={P}
→ [ { bucket: "2026-08-01T00:00:00Z", open, high, low, close }, … ]
```

- `bucket` is ISO-8601 → parsed to unix seconds.
- `open`/`high`/`low`/`close` are **USD prices as strings**.
- **No volume field at all** — candles always carry `volume: 0`.
- The endpoint itself picks the bucket width per `period`, not the caller:

| `period` | Bucket width | Nexow interval mapped to it |
| --- | --- | --- |
| `1H` | 1 minute | `1m` |
| `1D` | 5 minutes | `5m`, `15m`, `30m` |
| `1W` | 1 hour | `1h` |
| `1M` | 4 hours | `4h` |
| `1Y` | 1 day | `1d` |

(`4H` and `ALL` periods are rejected by the upstream — not used here.)
Because bucket width is fixed per period, a requested interval maps to the
**closest available bucket**, not an exact one — `5m`/`15m`/`30m` all land on
the same `1D`→5-minute series.

## Symbol addressing

`[chain:]0xTOKEN[@protocol]` — segment order is `{chainName}/{address}/{protocol}`
in the URL, pinned down by triggering the endpoint's own
`{"type":"validation"}` error on bad segments.

| You type | Means |
| --- | --- |
| `0x0e09…ce82` | CAKE on `bsc` (default chain), protocol `v3` (default, deepest liquidity) |
| `ethereum:0xC02a…6Cc2` | WETH on Ethereum, protocol `v3` |
| `0x0e09…ce82@v2` | CAKE on `bsc`, protocol `v2` |

Chain names pass through lower-cased and are validated upstream (a bad chain
segment triggers the same `{"type":"validation"}` error, translated into a
readable message naming the chain/address/protocol that failed). Protocol
must be one of `v2 v3 stable infinityCl infinityBin` — checked **client-side**
before any network call; `stable` legitimately answers `[]` (not an error) for
tokens with no stable-pool liquidity.

Native chain coins (BNB, ETH, …) are charted via their **wrapped token
address** — there's no separate native-coin symbol form.

## Gotchas

- **Undocumented endpoint** — no upstream stability guarantee; if it changes
  shape, expect raw upstream errors rather than a graceful translation
  (deliberate, per the header comment — errors surface verbatim).
- **No volume, ever** — every candle here carries `volume: 0`; don't build a
  volume-dependent widget against PancakeSwap.
- **No order placement.** A PancakeSwap swap is an on-chain transaction
  signed with the wallet's secp256k1 private key — the key-downgrade this
  codebase refuses (Polymarket precedent). Data-only; catalog marks
  `trading: false`.
- An unindexed `chain`/`address`/`protocol` combination (e.g. a token that
  genuinely has no `v3` pool) throws a readable error rather than returning
  an empty series — try another `@protocol` suffix (e.g. `@v2`) before
  assuming the token isn't tracked at all.
