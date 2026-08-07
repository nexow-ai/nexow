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
token off the wire to anyone but TradeStation (see `DIRECT_BLOCKED_VENUES`). The
proxy only accepts `/v3/` paths (GET/POST/PUT/DELETE).

**Capabilities:** `ctx.data.history(...)`, `subscribe(...)`, `account(...)`,
`positions(...)`, `order(...)`, `closePosition(...)`. There is no raw-REST surface,
so widgets can only reach the endpoints below. **Multi-account:** one credential
reaches several accounts; target one with the optional `account` field.

> ⚠️ **Trading gotchas.** (1) **`order()` cannot open an equity SHORT** — negative
> `units` always send `TradeAction: 'SELL'` (sell held shares), never `SELLSHORT`, so
> the broker rejects a short-open. `closePosition()` *does* use `BUYTOCOVER`
> correctly. (2) **`takeProfit`/`stopLoss` are silently ignored** — bracket
> (OSO/OCO) legs are not wired, so the order goes out naked. (3) An accepted order
> always reports `pending` with the *requested* units; fills are never polled.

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
  the `interval` must be `1`. Nexow maps `1m→1 Minute, 5m→5 Minute, 15m→15 Minute,
  30m→30 Minute, 1h→60 Minute, 2h→120 Minute, 4h→240 Minute, 1d→1 Daily,
  1w→1 Weekly, 1M→1 Monthly`. **Anything unmapped falls back to `60 Minute` (1h)**,
  and an omitted interval defaults to `1h`.
- **TimeStamp** is ISO 8601 (UTC); Nexow converts to unix seconds. `TotalVolume` is
  the volume field.
- `barsback` is clamped to 1…57,600 (default 300) — TradeStation's per-request cap.
- Live candles **poll** this endpoint (3s for 1-minute bars, 10s up to 15 minutes,
  20s for coarser intraday, 30s for daily+). TradeStation's streaming bar endpoint
  is not used.

## Accounts, balances & positions (`/v3/brokerage/`)

- **Accounts:** `GET /v3/brokerage/accounts` → `{ Accounts: [{ AccountID, AccountType, Currency }] }`.
  One credential reaches several accounts (equities, futures, …); each is exposed
  as a targetable account.
- **Balances:** `GET /v3/brokerage/accounts/{accountIDs}/balances` →
  `{ Balances: [{ AccountID, CashBalance, Equity, MarketValue, BuyingPower, BalanceDetail: { UnrealizedProfitLoss, RealizedProfitLoss, MarginRequirement } }] }`.
  Nexow maps `CashBalance → balance`, `Equity → nav`, `BuyingPower → marginAvailable`,
  `BalanceDetail.MarginRequirement → marginUsed`, and reads **only `Balances[0]`**.
  `currency` comes from the connection's stored account currency (default `USD`),
  and **`openPositionCount`/`openTradeCount` are always 0**.
- **Positions:** `GET /v3/brokerage/accounts/{accountIDs}/positions` →
  `{ Positions: [{ Symbol, Quantity, LongShort, AveragePrice, MarketValue, UnrealizedProfitLoss }] }`.
  `Quantity` is unsigned; `LongShort` (`Long`/`Short`) carries the sign. Nexow maps
  `InitialRequirement → marginUsed` and **`TodaysProfitLoss → realizedPL`** (it is
  today's P/L, not lifetime realized P/L).

## Trading (`/v3/orderexecution/orders`)

`POST /v3/orderexecution/orders` with
`{ AccountID, Symbol, Quantity, OrderType, TradeAction, TimeInForce: { Duration }, Route, LimitPrice? }`.

- **TradeAction:** the API's full vocabulary is `BUY` / `SELL` / `SELLSHORT` /
  `BUYTOCOVER`. **Nexow's `order()` only ever sends `BUY` (positive `units`) or
  `SELL` (negative `units`)** — see the gotcha below. `Quantity` is the absolute
  size; direction is the action. `units` are truncated to whole shares/contracts.
- **OrderType:** the API supports `Market`, `Limit`, `StopMarket`, `StopLimit`;
  Nexow's `order()` sends only `Market` or `Limit` (`type: 'limit'` + `price`).
- **Duration:** `DAY`, `GTC`, `IOC`, `FOK`, `GTD`, `OPG`, `CLO`. Nexow defaults to
  `GTC` for limits and `DAY` for market orders; an unrecognized `tif` falls back to
  the same default.
- **Route:** always `Intelligent` (TradeStation's smart router).
- Response: `{ Orders: [{ OrderID, Message }], Errors?: [{ Message }] }`. An
  `OrderID` with no error means accepted → Nexow reports **`pending`** (fills arrive
  asynchronously and are never polled); anything else is `rejected` with the venue's
  message. The returned `units` is the *requested* size, never a fill.
- **Closing a position:** TradeStation has no flatten endpoint — Nexow reads the
  open position and routes the opposing market order (`SELL` to close a long,
  `BUYTOCOVER` to close a short) for the held quantity, `DAY` duration. With no
  matching open position it returns `status: 'unknown'`, `units: 0`,
  `reason: 'No open position to close'` rather than throwing.

### Gotchas

- **`order()` cannot open an equity SHORT.** Negative `units` always send
  `TradeAction: 'SELL'`, which TradeStation treats as *selling held shares*; opening
  a new short requires `SELLSHORT`, which the adapter never emits. Selling more than
  you hold will be rejected by the broker. (`closePosition()` does use
  `BUYTOCOVER` correctly when flattening an existing short.)
- **`takeProfit` / `stopLoss` are silently ignored.** TradeStation bracket legs
  (OSO/OCO groups) are not wired — passing them places a naked order with no
  protective exits.

## External references

- [TradeStation API docs](https://api.tradestation.com/docs/)
- [API specification](https://api.tradestation.com/docs/specification/)
- [SIM vs. LIVE](https://api.tradestation.com/docs/fundamentals/sim-vs-live/)
- [Refresh tokens](https://api.tradestation.com/docs/fundamentals/authentication/refresh-tokens/)
