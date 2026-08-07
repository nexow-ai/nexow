# PredictIt

US political **prediction market** — keyless, read-only market data. Every
contract is a binary YES/NO event outcome (elections, nominations, policy
outcomes) priced **$0–1**, the implied probability, same shape as Polymarket.

## Auth

**Keyless.** No account, no API key. The public `marketdata` API is read-only —
there is no order-entry surface at all, so this connector is **data-only
forever**, not a v1 limitation.

## Routing — proxy-only (generic HTTP proxy, not a venue-specific route)

PredictIt's API sends **no `Access-Control-Allow-Origin`** for our origin
(probed live: both GET and OPTIONS lack ACAO), so the browser can't read a
direct response. There is no dedicated `/api/connections/predictit` route
either — every call rides the **generic open-HTTP proxy** at
`/api/connections/http` (the same SSRF-guarded, cached transport behind
`ctx.data.http()`), which keeps this connector real with zero venue-specific
server code. Responses are cached server-side for 55s.

**Respect the 60-second poll floor.** PredictIt's API terms require a minimum
60-second polling cadence per market plus attribution; `subscribe` polls at
exactly `PREDICTIT_POLL_MS` (60,000ms) — do not poll faster from widget code.

## Endpoints used

| Call | Endpoint | Used for |
| --- | --- | --- |
| `validate()` | `GET /api/marketdata/all/` | id-independent liveness probe (market ids churn as markets resolve) |
| `subscribe()` | `GET /api/marketdata/markets/{marketId}` | polled snapshot → the live contract price |

Base: `https://www.predictit.org/api/marketdata`.

**There is no history endpoint anywhere in this API.** `fetchHistory` always
throws (`"PredictIt exposes only current prices..."`) — a widget must use
`subscribe`, which builds a chart forward from connect time by bucketing
polled snapshots into flat candles (open=high=low=close=price), the same
seed-forward-without-seed model as LMAX. For a one-off raw snapshot outside
the candle shape, use `ctx.data.http("https://www.predictit.org/api/marketdata/markets/<id>")`.

## Price resolution

Each market snapshot returns a `contracts[]` array; a picked contract's price
resolves as: `lastTradePrice` if positive, else the `bestBuyYesCost` /
`bestSellYesCost` midpoint (nullish-guarded — `null` on a one-sided book must
not drag the mid to 0), else whichever single side quotes. `undefined` when
nothing quotes at all (no candle emitted that tick).

## Symbol addressing

`marketId[:contract]` or `marketId#index` — the market id is the numeric id
from a PredictIt market URL or the `/all` feed.

| You type | Means |
| --- | --- |
| `7589` | market 7589, first contract |
| `7589:Republican` | contract matched by name/shortName (exact match first, then substring, case-insensitive) |
| `7589:28361` | contract matched by numeric id |
| `7589#1` | contract at index 1 |

## Gotchas

- **No history, ever.** Charts only exist from the moment a widget subscribes
  — there is no way to backfill a PredictIt series.
- **Flat candles only.** Every bar is a single polled price point (o=h=l=c);
  `volume` is always 0.
- **60s floor is enforced in code**, not just documented — do not add a
  faster custom poll around this provider.
- Interval buckets (`1m`…`1d`) only size how polled points are grouped into
  bars; they do not change how often PredictIt is actually polled (still 60s).
