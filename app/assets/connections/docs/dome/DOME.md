# Dome

Keyed cross-platform **prediction-market data aggregator** ([docs.domeapi.io](https://docs.domeapi.io/))
over Polymarket + Kalshi: one API key covers real Polymarket candlesticks
(with volume) and live Kalshi prices. Prices are dollars **0–1** (implied
probability, the Polymarket shape).

## Auth

**Keyed.** One field: `apiKey`, sent as the `x-api-key` header (probed live:
no key → 403 "Authentication required"; a wrong key → 401 — the header IS the
auth surface). `validate()` does the cheapest authenticated read: one market
row from `/polymarket/markets`.

## Routing — proxy-only (`/api/connections/dome`)

Every call routes through the Nitro proxy by default (the alpha-vantage
pattern: the key transits the server per request, never persisted). **No
browser-direct flag** is offered yet: Dome's *error* responses carry
`Access-Control-Allow-Origin: *`, but CORS on an authenticated *success*
response can't be proven without burning a live key to test it, and shipping
an unproven direct path is how keys get stranded.

The proxy (`server/api/connections/dome.post.ts`) enforces a **path
allow-list** — only these upstream paths are reachable, regardless of what a
compromised client asks for:

```
/polymarket/candlesticks/0x{64 hex}
/polymarket/markets
/polymarket/market-price/{numeric}
/kalshi/market-price/{ticker}
/kalshi/markets
```

Notably **Dome's order-router is not reachable through this proxy at all** —
see Gotchas.

## Endpoints used

Base: `https://api.domeapi.io/v1`.

| Call | Endpoint | Used for |
| --- | --- | --- |
| slug resolution | `GET /polymarket/markets?market_slug={slug}&limit=1` | resolve a market slug → `condition_id` (cached 5 min in-memory) |
| candles | `GET /polymarket/candlesticks/{conditionId}?start_time&end_time&interval` | real OHLC bars with volume, per outcome token |
| live price | `GET /kalshi/market-price/{ticker}` | polled into a flat candle — **Dome has no Kalshi candlestick history** |

`interval` is **minutes**: Dome grants `1m`→1, `1h`→60, `1d`→1440, with a
**max lookback window per granularity** the upstream enforces (requests beyond
it 400): 1m→7 days, 1h→30 days, 1d→365 days. Other Nexow intervals snap to the
nearest of these three buckets.

### Candlestick field mapping

Each row carries `price` (traded OHLC) and optionally `yes_bid`/`yes_ask`
(quote OHLC), each with both bare numeric fields and `*_dollars` string
fields. **The `*_dollars` strings win when present** — the bare numbers can
arrive floored to 0 for sub-cent prices (seen in Dome's own docs examples).
Resolution order per OHLC field: `price.{f}_dollars` → `price.{f}` (if > 0) →
`yes_bid`/`yes_ask` midpoint (dollars-first per side) → whichever single side
quotes. `end_period_ts` (unix seconds) → `Candle.time`; `volume` is contract
count, passed through.

## Symbol addressing

| You type | Means |
| --- | --- |
| `0x6876ac2b…fb` | Polymarket condition id (64 hex chars after `0x`) — candles |
| `presidential-election-winner-2028:Yes` | Polymarket slug + outcome selector — resolved to a condition id via `/polymarket/markets` |
| `slug#1` | Polymarket slug + outcome index |
| `kalshi:KXBTCD-25JUN3017-T100000` | Kalshi ticker — **live price only, no candle history** |

A market has multiple outcome tuples in the candlesticks response; the
selector after `:`/`#` picks one — by index, by side label (case-insensitive),
or `Yes`/`No` falling back to tuple 0/1 when no side label matches.

## Gotchas

- **Calling `dome:kalshi:TICKER` through `fetchHistory` throws** — Dome
  serves candlesticks for Polymarket only. For real Kalshi bars use the
  **kalshi** connector directly (keyless); Dome only gives you Kalshi's live
  yes-price, polled into a flat candle via `subscribe`.
- **`*_dollars` vs bare-number drift** is a real payload quirk worth checking
  before trusting a bare numeric OHLC field for sub-cent markets.
- **No trading through this connector, period.** Dome's order-router places
  real Polymarket orders, but linking it needs an on-chain wallet signature —
  the key-downgrade this codebase refuses (Polymarket precedent) — and the
  proxy's path allow-list wouldn't forward those calls even if the adapter
  tried. Data-only.
- Slug→condition-id resolution is cached 5 minutes client-side so a
  slug-addressed chart doesn't re-hit `/polymarket/markets` on every poll.
