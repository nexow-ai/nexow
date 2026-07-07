# TradeStation

Local reference for the TradeStation **v3 API** used in Nexow: bars, account
balances, positions and order routing for US equities, options and listed
futures. Derived from the official documentation and cleaned for offline use.

## API surface

| Surface | Base URL | Description |
| --- | --- | --- |
| **Live** | `api.tradestation.com/v3` | Real accounts and order routing. |
| **Simulator (paper)** | `sim-api.tradestation.com/v3` | Identical API on fake accounts with instant simulated fills. |
| **OAuth token** | `signin.tradestation.com/oauth/token` | Mints the access token from a refresh token. |

TradeStation's REST API is CORS-friendly, but **every** call is authenticated, so
all requests — even market-data bars — route through the Nexow Nitro proxy
(`/api/connections/tradestation`). The proxy exchanges the refresh token for a
short-lived access token server-side, keeping the long-lived secret + refresh
token off the wire to anyone but TradeStation (see `DIRECT_BLOCKED_VENUES`).

## Auth (OAuth2)

A TradeStation connection collects three secrets at connect:

- **API key** — the OAuth **client id**.
- **API secret** — the OAuth **client secret**.
- **Refresh token** — a long-lived token minted once via the authorization-code
  flow with the `offline_access` scope (plus `marketdata readaccount trade`).

Each request first mints an access token:

```
POST https://signin.tradestation.com/oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&client_id=<API key>&client_secret=<API secret>&refresh_token=<refresh token>
```

→ `{ "access_token": "...", "expires_in": 1200, "token_type": "Bearer" }`. The
access token is then sent as `Authorization: Bearer <access_token>` on the v3
call. Access tokens last 20 minutes; Nexow mints a fresh one per request rather
than caching it.

## Symbols

TradeStation symbols are plain and passed through uppercased: equities are bare
tickers (`MSFT`, `AAPL`, `TLT`), futures use an `@`-prefixed root or a contract
month (`@ES`, `ESH25`), and options are space-delimited strings
(`MSFT 240119C400`). A widget always passes one symbol.

## Candles (market data)

`GET /v3/marketdata/barcharts/{symbol}?interval={n}&unit={unit}&barsback={count}` →
`{ "Bars": [ { TimeStamp, Open, High, Low, Close, TotalVolume, … } ] }`.

- **unit** is `Minute`, `Daily`, `Weekly` or `Monthly`; for Daily/Weekly/Monthly
  the `interval` must be `1`. Intraday intervals map e.g. `1h → interval=60 unit=Minute`,
  `4h → 240 Minute`.
- **TimeStamp** is ISO 8601 (UTC); Nexow converts to unix seconds.
- A single intraday request returns at most 57,600 bars.

## Accounts, balances & positions (`/v3/brokerage/`)

- **Accounts:** `GET /v3/brokerage/accounts` → `{ Accounts: [{ AccountID, AccountType, Currency }] }`.
  One credential reaches several accounts (equities, futures, …); each is exposed
  as a targetable account.
- **Balances:** `GET /v3/brokerage/accounts/{accountIDs}/balances` →
  `{ Balances: [{ AccountID, CashBalance, Equity, MarketValue, BuyingPower, BalanceDetail: { UnrealizedProfitLoss, RealizedProfitLoss, MarginRequirement } }] }`.
- **Positions:** `GET /v3/brokerage/accounts/{accountIDs}/positions` →
  `{ Positions: [{ Symbol, Quantity, LongShort, AveragePrice, MarketValue, UnrealizedProfitLoss }] }`.
  `Quantity` is unsigned; `LongShort` (`Long`/`Short`) carries the sign.

## Trading (`/v3/orderexecution/orders`)

`POST /v3/orderexecution/orders` with
`{ AccountID, Symbol, Quantity, OrderType, TradeAction, TimeInForce: { Duration }, Route, LimitPrice? }`.

- **TradeAction:** `BUY` / `SELL` (equity shorting uses `SELLSHORT` to open and
  `BUYTOCOVER` to close). `Quantity` is the absolute size; direction is the action.
- **OrderType:** `Market`, `Limit`, `StopMarket`, `StopLimit`.
- **Duration:** `DAY`, `GTC`, `IOC`, `FOK`, `GTD`, `OPG`, `CLO`.
- **Route:** `Intelligent` (TradeStation's smart router) unless a venue is named.
- Response: `{ Orders: [{ OrderID, Message }], Errors?: [{ Message }] }`. An
  `OrderID` with no error means accepted (fills arrive asynchronously).
- **Closing a position:** TradeStation has no flatten endpoint — Nexow reads the
  open position and routes the opposing market order (`SELL` to close a long,
  `BUYTOCOVER` to close a short) for the held quantity.

## External references

- [TradeStation API docs](https://api.tradestation.com/docs/)
- [API specification](https://api.tradestation.com/docs/specification/)
- [SIM vs. LIVE](https://api.tradestation.com/docs/fundamentals/sim-vs-live/)
- [Refresh tokens](https://api.tradestation.com/docs/fundamentals/authentication/refresh-tokens/)
