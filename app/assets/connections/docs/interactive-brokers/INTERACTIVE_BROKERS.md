# Interactive Brokers

Local reference for the Interactive Brokers **Client Portal Web API** as exposed
through Nexow. Covers multi-asset market data, account data and trading. Derived
from IBKR's [Client Portal API docs](https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/)
and trimmed for offline use.

## How Nexow exposes IB (read this first)

- **Symbols** resolve to an IB contract id (`conid`) for you via
  `/iserver/secdef/search`, so widgets just pass `symbol`. Format by asset class:
  - **Stocks / ETFs** — a plain ticker (the default): `AAPL`, `SPY`, `MSFT`.
  - **FX** — a 3+3 currency pair: `EUR.USD`, `GBP/JPY` (inferred as FX, secType
    `CASH`).
  - **Other types** — prefix with the IB security type: `FUT:ES` (front-month
    future), `CRYPTO:BTC`, `IND:SPX`, `CFD:IBUS500`.
  - **Exact contract** — `conid:265598` uses the contract id verbatim. This is the
    deterministic escape hatch for options or a specific futures expiry; FX and
    futures search resolution otherwise targets the **primary listing / front
    month**.
- **Intervals** map to IB `bar` sizes: `1m→1min, 2m→2min, 3m→3min, 5m→5min,
  10m→10min, 15m→15min, 30m→30min, 1h→1h, 2h→2h, 3h→3h, 4h→4h, 8h→8h, 1d→1d,
  1w→1w, 1M→1m` (IB writes a *month* as `1m` and a *minute* as `1min`). **Anything
  unmapped falls back to `1h`**, and an omitted interval defaults to `1h`.
- Use the standard widget surface with `provider: 'interactive_brokers'`:
  `ctx.data.history(...)`, `subscribe(...)`, `account(...)`, `positions(...)`,
  `order(...)`, `closePosition(...)`. There is no raw-REST surface, so widgets can
  only reach the endpoints listed below. Live candles **poll** the history endpoint
  (3s ≤2min bars, 5s ≤30min, 15s otherwise).
- **No demo/live selector.** IB has no environment field — a paper login simply
  surfaces its paper account(s) (`DU…`) in the discovered account list.
- **Always-0 fields:** `account().openPositionCount` / `.openTradeCount` and every
  position's `marginUsed`. Positions come from **page 0 only** (~30 rows), so a
  larger portfolio is silently truncated.
- **Multi-account:** one IB login can reach several accounts (e.g. a paper `DU…`
  and a live `U…`). They are discovered at connect; target one with the optional
  `account` field, or omit it for the default.

## Connection model (no API key)

IB has **no API key**. The user runs IB's **Client Portal Gateway** on their own
machine (default `https://localhost:5000/v1/api`) and logs in through its web UI;
the gateway holds the authenticated brokerage session. The Nexow connection stores
only that gateway URL. Because the gateway is on `localhost` with a self-signed
certificate and no CORS, the browser can't call it directly — every request routes
through the Nitro proxy `/api/connections/interactive-brokers`, which reaches the
loopback gateway server-side (so run Nexow self-hosted alongside the gateway). The
gateway session must be kept alive (`/tickle`) and re-authenticated periodically.

## Key REST endpoints (under the gateway's `/v1/api`)

| Purpose            | Endpoint                                        |
| ------------------ | ----------------------------------------------- |
| Auth + accounts    | `GET /iserver/accounts`                         |
| Account list/meta  | `GET /portfolio/accounts`                       |
| Resolve symbol     | `GET /iserver/secdef/search?symbol=&secType=`   |
| Future expiries    | `GET /iserver/secdef/info?conid=&secType=FUT&month=` |
| Candles/history    | `GET /iserver/marketdata/history?conid=&period=&bar=` |
| Account summary    | `GET /portfolio/{accountId}/summary`            |
| Positions          | `GET /portfolio/{accountId}/positions/0`        |
| Place order        | `POST /iserver/account/{accountId}/orders`      |
| Confirm order      | `POST /iserver/reply/{replyId}` `{ confirmed }` |
| Order fill status  | `GET /iserver/account/order/status/{orderId}`   |

- **History** is requested as `?conid=&period=&bar=&outsideRth=true` (extended hours
  **included**) and returns `{ data: [{ t, o, h, l, c, v }] }` where `t` is epoch
  **ms**; Nexow keeps the most recent `limit` bars (clamped 1…5000, default 300).
  `period` is sized from the requested interval × limit (`{n}d`, `{n}m`, `{n}y`).
- **Orders:** body `{ orders: [{ conid, orderType: 'MKT'|'LMT', side: 'BUY'|'SELL',
  quantity, tif, price? }] }`. The first POST may return confirmation **replies**
  (margin/size warnings); Nexow auto-confirms them via `/iserver/reply/{id}`.
  `units` are signed (positive = buy/long, negative = sell/short).
- **Protective exits:** passing `takeProfit` / `stopLoss` to `ctx.data.order(...)`
  attaches them as **bracket children** (LMT for the profit target, STP for the
  stop), linked to the parent via `cOID`/`parentId` so the gateway runs them OCA
  and contingent on the parent fill.
- **Fill resolution:** a fresh ack is usually `Submitted` with no price, so for
  market orders Nexow briefly polls `GET /iserver/account/order/status/{orderId}`
  to return the real fill status, average price and filled quantity. Resting
  limit/stop orders return their `pending` state immediately.
- **Summary** fields are `{ amount, currency }` keyed lowercase: `netliquidation`
  (NAV), `totalcashvalue` (cash), `unrealizedpnl`, `realizedpnl`,
  `maintmarginreq` (falling back to `initmarginreq`), `availablefunds` (falling
  back to `buyingpower`). `currency` is read from the first of
  `netliquidation`/`totalcashvalue`/`availablefunds` that carries one, else `USD`.
  **`openPositionCount` and `openTradeCount` are always 0** — IB's summary has no
  such field, so don't present them.
- **Positions** come from `/portfolio/{accountId}/positions/**0**` — **page 0 only**
  (~30 rows). An account with more positions is silently truncated. Rows with
  `position: 0` are dropped; `averagePrice` prefers `avgPrice` and falls back to
  `avgCost`; **`marginUsed` is always 0** (not returned per position).
- **Close position:** Nexow places a market order for the opposite side of the
  full net position (IB has no dedicated close endpoint). It first re-reads the
  positions page and **throws** if the symbol has no open position. `side` is
  ignored — an IB net position is one-sided.

## Reference

- Client Portal API: <https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/>
- Gateway download + setup: <https://www.interactivebrokers.com/en/trading/ib-api.php>
