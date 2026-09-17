# BitMEX

Local reference for the BitMEX API used in Nexow. Covers crypto **spot pairs** for
market data, account data and trading, with a full **Testnet (demo)** environment.
Derived from the official docs at
[bitmex.com/app/apiOverview](https://www.bitmex.com/app/apiOverview) and trimmed
for offline use.

> **The derivatives are settled.** Probed 2026-09-17 against `/api/v1/instrument`:
> 489 `Settled`, 7 `Delisted`, and only **spot** pairs still `Open` — `XBT_USDT`,
> `ETH_USDT`, `SOL_USDT`, `BMEX_USDT`, `XRP_USDT`, `RLUSD_USDT`, `XAUT_USDT`.
> `XBTUSD`, the inverse perpetual this connector was built around, last traded
> 2026-09-16T12:00Z. **Build on spot.** A settled symbol still answers
> `/trade/bucketed` with its history, so an existing chart keeps rendering — it
> just stops moving, and nothing can be traded on it.

## How Nexow exposes BitMEX (read this first)

- **Symbols** are **underscored pairs**, uppercase — and **Bitcoin is `XBT`, not
  BTC**: `XBT_USDT`, `ETH_USDT`, `SOL_USDT`. Nexow maps a typed `BTC` to `XBT` and
  normalises whatever separator you write, so `BTC/USDT`, `btc-usdt` and `XBT_USDT`
  all resolve to `XBT_USDT`. A symbol written with **no** separator is left exactly
  as typed — that is the settled derivatives' shape (`XBTUSD`, `ETHUSD`), kept
  reachable for history.
- **Intervals:** `1m, 5m, 1h, 1d` — the only bucket sizes BitMEX serves (both for
  history and the live `tradeBin` stream). **Anything else (`15m`, `4h`, `1w`, …)
  silently falls back to `1m`** — no error, just far finer bars than asked for — as
  does an omitted interval. Only offer users those four.
- **Market data is keyless** — `ctx.data.history({ provider:'bitmex', symbol:'XBT_USDT' })`
  and `subscribe(...)` work with no connection (live public data).
- **Account data + trading need an API key** (key + secret). One BitMEX key reaches
  a single trading account, so there is no `account` selector.
- Use `ctx.data.account({ provider:'bitmex' })`, `positions(...)`, `order(...)` and
  `closePosition(...)` exactly as for any broker. There is **no raw-REST surface** —
  the endpoint table below is reference for what the proxy *routes*; a widget cannot
  cancel orders or read `/instrument`.
- **Trading gotchas:** `order()` sends a **signed `orderQty`** (no `side` field) and
  **ignores `takeProfit`/`stopLoss`** — no bracket legs. `closePosition()` sends a
  `Market` order with `execInst: 'Close'`, which BitMEX sizes from the open position
  itself, so `params.side` is ignored and there is **no pre-read** — calling it on a
  symbol with nothing open just returns BitMEX's own response.
- **Always-0 fields:** `account().openPositionCount` and `.openTradeCount`.

## Sizing, settlement & P/L (important)

- **`units` are the instrument's own unit.** On a spot pair that is the BASE
  currency: `ctx.data.order({ provider:'bitmex', symbol:'XBT_USDT', units: 0.01 })`
  buys 0.01 XBT (positive = buy, negative = sell). On the settled derivatives it was
  contracts (1 = 1 USD on `XBTUSD`) — the same signed `orderQty` either way.
- Account **wallet, margin and P/L are reported in XBT** (converted from satoshis).
  On USDT-quoted spot pairs treat the XBT-scaled figures as indicative only.
- `averagePrice` / position entry prices are in the contract's quote price (USD).

## Routing & CORS

BitMEX serves **no CORS headers** for browser origins, so **every REST call routes
through the Nitro proxy** `/api/connections/bitmex` (the key/secret transit the
proxy, are signed there, and are never persisted). The one browser-direct path is
the **public WebSocket** `wss://www.bitmex.com/realtime`, which has no CORS
preflight — live candles (`tradeBin*`) stream straight from the browser with no
key on the wire. Charts/history always use **live** public data; testnet candles
are too thin to chart.

## Environments (demo vs live)

A connection is either **Testnet (demo)** or **Live**, with separate API keys.

| Network         | REST base                    | WebSocket                           |
| --------------- | ---------------------------- | ----------------------------------- |
| Testnet (demo)  | `https://testnet.bitmex.com` | `wss://testnet.bitmex.com/realtime` |
| Live            | `https://www.bitmex.com`     | `wss://www.bitmex.com/realtime`     |

- Testnet sign-up + keys: <https://testnet.bitmex.com/>

## Authentication

Signed REST requests carry three headers (computed server-side in the proxy):

- `api-key` — the API key id.
- `api-expires` — a UNIX timestamp (seconds) a short window in the future.
- `api-signature` — `HEX(HMAC_SHA256(secret, verb + path + expires + body))`, where
  `path` includes the query string and `body` is the JSON request body (empty for
  GET). The secret never reaches the widget.

## Key REST endpoints

| Purpose          | Endpoint                       | Auth   |
| ---------------- | ------------------------------ | ------ |
| Candles/history  | `GET /api/v1/trade/bucketed`   | public |
| Instruments      | `GET /api/v1/instrument`       | public |
| Account/margin   | `GET /api/v1/user/margin`      | signed |
| Positions        | `GET /api/v1/position`         | signed |
| Place order      | `POST /api/v1/order`           | signed |
| Cancel order     | `DELETE /api/v1/order`         | signed |

The proxy (`/api/connections/bitmex`) accepts GET/POST/DELETE and rejects any path
that doesn't start with `/api/v1/`.

`/trade/bucketed` params: `binSize` (1m/5m/1h/1d), `symbol`, `count` (clamped
1…1000, default 300), `reverse=true` (newest first), `partial=true` (include the
forming bucket). Bucket `timestamp` marks the **end** of the period — Nexow shifts
candles back one bin so they key by their open. **History is always fetched from the
LIVE host**, whatever the connection's environment.

`/position` is read with `filter={"isOpen":true}`, and rows with `currentQty === 0`
are dropped.

Order params: `symbol`, `orderQty` (signed contracts — BitMEX takes the sign
directly, no `side` field), `ordType` (Market/Limit), `price` + `timeInForce`
(GoodTillCancel/ImmediateOrCancel/FillOrKill/Day; unmapped → GoodTillCancel) for
limits. **`takeProfit`/`stopLoss` are ignored** — no bracket legs are sent. Close a
position with a `Market` order carrying `execInst: 'Close'`; BitMEX sizes it from the
open position itself, so `params.side` is ignored and no pre-read happens (closing a
symbol with nothing open returns BitMEX's own response).

Order status maps `Filled→filled`, `New`/`PartiallyFilled`→`pending`,
`Canceled→cancelled`, `Rejected→rejected`, anything else → `unknown`; `price` is
`avgPx` and stays `undefined` until a fill.

**Account field caveats:** `walletBalance→balance`, `marginBalance→nav`,
`unrealisedPnl`, `realisedPnl`, `maintMargin→marginUsed`,
`availableMargin→marginAvailable` — all satoshi-scaled to XBT — while
**`openPositionCount` and `openTradeCount` are always 0**.

## Live stream (WebSocket)

Subscribe to `tradeBin{1m|5m|1h|1d}:{symbol}` on `wss://www.bitmex.com/realtime`;
BitMEX emits one OHLCV row per completed bucket (`partial` snapshot, then `insert`).

## Rate limits

Per-key/IP budget; `429` responses carry `Retry-After`. Back off on `429`.

## Reference

- API overview: <https://www.bitmex.com/app/apiOverview>
- REST explorer: <https://www.bitmex.com/api/explorer/>
- WebSocket: <https://www.bitmex.com/app/wsAPI>
