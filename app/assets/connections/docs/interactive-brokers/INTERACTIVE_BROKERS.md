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
- **Intervals:** `1m, 5m, 15m, 30m, 1h, 4h, 1d, 1w` (mapped to IB `bar` sizes;
  unknown intervals fall back to `1h`).
- Use the standard widget surface with `provider: 'interactive_brokers'`:
  `ctx.data.history(...)`, `subscribe(...)`, `account(...)`, `positions(...)`,
  `order(...)`, `closePosition(...)`. Live candles poll the history endpoint.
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

- **History** returns `{ data: [{ t, o, h, l, c, v }] }` where `t` is epoch **ms**;
  Nexow keeps the most recent `limit` bars. `period` is sized from the requested
  interval × limit.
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
  `maintmarginreq`, `availablefunds`.
- **Close position:** Nexow places a market order for the opposite side of the
  full net position (IB has no dedicated close endpoint).

## Reference

- Client Portal API: <https://www.interactivebrokers.com/campus/ibkr-api-page/cpapi-v1/>
- Gateway download + setup: <https://www.interactivebrokers.com/en/trading/ib-api.php>
