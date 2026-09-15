# Bybit

Local reference for the Bybit V5 (unified) API used in Nexow. Covers crypto
**Spot** and **linear derivatives** (USDT/USDC perpetuals) for market data,
account data and trading, with a **Demo trading** environment. Derived from
the official docs at
[bybit-exchange.github.io/docs/v5](https://bybit-exchange.github.io/docs/v5/intro)
and trimmed for offline use.

## How Nexow exposes Bybit (read this first)

- **Symbols** are concatenated, uppercase, no separator: `BTCUSDT`, `ETHUSDT`.
  USDC perpetuals end in `PERP` (`BTCPERP`).
- **Category routing for charts**: a `PERP`-suffixed symbol charts from the
  `linear` kline category; every other symbol charts as `spot` — including a
  USDT-perp-style symbol like `BTCUSDT`, because on Bybit that string is
  identical to the spot pair and spot is the honest keyless default. There is
  **no way to chart USDT-margined perpetual candles** through this adapter;
  only `spot` or USDC-`PERP` `linear` candles.
- **Intervals** are bare minute numbers as strings, plus `D`/`W`/`M` — the
  same tokens name the WS kline topic: `1,3,5,15,30,60,120,240,360,720,D,W,M`.
  Nexow maps `1m→1, 3m→3, 5m→5, 15m→15, 30m→30, 1h→60, 2h→120, 4h→240,
  6h→360, 12h→720, 1d→D, 1w→W, 1M→M`; anything else falls back to `60` (1h).
- **Market data is keyless** — `ctx.data.history({ provider:'bybit', symbol:'BTCUSDT' })`
  and `subscribe(...)` work with no connection (live public data).
- **Account data + trading need an API key** (key + secret). One Bybit
  credential reaches **one UNIFIED account** — no `account` selector.
- Use `ctx.data.account({ provider:'bybit' })`, `positions(...)`, `order(...)`
  and `closePosition(...)` exactly as for any broker — **but read the
  spot-vs-linear split below before generating trading widgets.**

## Spot-vs-linear split (important)

`fetchAccount`/`fetchPositions`/`closePosition` all read/act on the unified
account's **`linear`** book (`category: 'linear', settleCoin: 'USDT'`) — that
is where Bybit's perpetual positions and margin live. `placeOrder` routes on
the **same symbol rule as charts** (`bybitCategoryForSymbol`): a `PERP`-suffixed
symbol (`BTCPERP`) opens/closes a `linear` position; every other symbol
(`BTCUSDT`) trades `category: 'spot'`. In other words: to open a derivatives
position through `ctx.data.order()`, pass a `*PERP` symbol — a plain
`BTCUSDT`-style symbol places a spot buy/sell, which won't show up in
`fetchPositions`/`closePosition` (spot holdings aren't a "position" on Bybit).

## Routing & CORS

Bybit's public REST is CORS-friendly for GET (`/v5/market/kline` echoes our
origin, `Access-Control-Allow-Origin` present on GET-only allow-methods), so
**candle history and the live WebSocket stream run browser-direct**, no
proxy, no key. History tries `https://api.bybit.com` first and falls back to
Bybit's alternate `https://api.bytick.com` when the primary returns 403/451
(restricted cloud / US egress, including GitHub-hosted runners). Signed
account/position/order calls (`X-BAPI-SIGN` HMAC) route through the Nitro
proxy `/api/connections/bybit` (allow-listed to `/v5/account/`,
`/v5/position/`, `/v5/order/`, `/v5/execution/`) so the secret never signs in
the browser.

## Environments (demo vs live)

Demo trading is a **separate host** with its own dedicated API keys (not the
same as Bybit's testnet — testnet keys don't work here):

| Network | REST base                  |
| ------- | --------------------------- |
| Demo trading | `https://api-demo.bybit.com` |
| Live         | `https://api.bybit.com`      |

Charts/history always use live public data. Create a demo key from a live
Bybit account: switch to **Demo Trading** in the app, then API management —
keys must be created **from that host**, a testnet-website key is rejected.

## Authentication

Every signed request carries four headers, computed server-side in the proxy:

- `X-BAPI-API-KEY` — the API key id.
- `X-BAPI-TIMESTAMP` — ms epoch.
- `X-BAPI-RECV-WINDOW` — fixed at `5000`.
- `X-BAPI-SIGN` — `hex(HMAC-SHA256(secret, timestamp + apiKey + recvWindow + payload))`,
  where `payload` is the **urlencoded query string** for GET or the **exact
  raw JSON body string** for POST.

The secret transits the proxy and is never persisted or logged.

## Key REST endpoints

| Purpose          | Endpoint                     | Auth   |
| ----------------- | ----------------------------- | ------ |
| Candles/history     | `GET /v5/market/kline`        | public |
| Wallet balance       | `GET /v5/account/wallet-balance` | signed |
| Positions (linear)     | `GET /v5/position/list`       | signed |
| Place order (spot or linear, by symbol) | `POST /v5/order/create` | signed |

`/market/kline` params: `category` (`spot`/`linear`, chosen by symbol per the
routing rule above), `symbol`, `interval`, `limit` (Nexow clamps to 1–1000,
default 300). Response `result.list[]` is **newest-first** strings
`[start(ms), o, h, l, c, vol, turnover]` — Nexow reverses to ascending.

`wallet-balance` is called with `accountType: 'UNIFIED'`; `position/list`
with `category: 'linear', settleCoin: 'USDT'` (account/positions reads) or
`category: 'linear', symbol` (closePosition lookup).

Order params (`/order/create`, `category` from `bybitCategoryForSymbol(symbol)`
— `PERP` symbols get `linear`, everything else `spot`): `symbol`, `side`
(`Buy`/`Sell`, from the sign of `units`), `orderType` (`Limit`/`Market`),
`qty` (absolute `units`, string). Limit orders add `price` + `timeInForce`
(default `GTC`); **spot** market orders add `marketUnit: 'baseCoin'` — Bybit
otherwise sizes spot market buys in the **quote** currency (`marketUnit` is a
spot-only field, omitted for linear — `qty` is unambiguous there). The ack
carries just `orderId` (no fill detail), so a successful order is `'pending'`.

`closePosition`: reads `/v5/position/list` for the linear symbol, finds the
open leg, and sends a reduce-only `category:'linear'` market order on the
opposite side, echoing back `positionIdx` (0 one-way, 1/2 hedge-mode legs) so
hedge-mode positions close correctly.

Account mapping: `balance = totalWalletBalance`, `nav = totalEquity`,
`unrealizedPL = totalPerpUPL`, `marginUsed = totalInitialMargin`,
`marginAvailable = totalAvailableBalance`. Position mapping: `size` is
unsigned; `side` (`Buy`/`Sell`) carries the sign; `averagePrice = avgPrice`,
`unrealizedPL = unrealisedPnl`, `realizedPL = curRealisedPnl`, `marginUsed =
positionIM`.

## Rate limits

Per-key/IP request budget; see Bybit's rate-limit docs for the current
per-endpoint numbers. A non-zero `retCode` in the `{ retCode, retMsg, result }`
envelope (including throttling) is thrown as an error by the proxy.

## Gotchas

- `placeOrder`'s spot-vs-linear category follows the symbol, same as charts —
  see the split above. There is no cancel-order method in this adapter either.
- Charting a USDT-margined perp (e.g. wanting `BTCUSDT` linear candles) isn't
  possible — that symbol charts as spot. Only `*PERP` (USDC) symbols chart as
  `linear`.
- `recvWindow` is hardcoded to `5000` — a slow client clock can cause
  `10002`-style timestamp errors.
- Demo trading requires keys minted **on the demo host specifically**;
  testnet-website keys don't work against `api-demo.bybit.com`.

## Reference

- API reference: <https://bybit-exchange.github.io/docs/v5/intro>
- Demo trading service: <https://bybit-exchange.github.io/docs/v5/demo>
