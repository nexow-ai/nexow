# TradeLocker

Web trading platform used by brokers and forex prop firms (FundingPips, E8
Markets, Alpha Capital, Blue Guardian…). Public REST API at
`demo|live.tradelocker.com/backend-api`. **Account-only, read-only.**

## Auth

- **E-mail** (`apiKey`), **password**, **server** — the server name shown on the
  TradeLocker login screen (the firm's server). Environment demo/live.
- `POST /auth/jwt/token { email, password, server }` → `{ accessToken, refreshToken }`.
- Every `/trade/*` call needs `Authorization: Bearer` **and** an `accNum` header
  (the account's position in the user's list, from `/auth/jwt/all-accounts`).

Proxy-only: `/api/connections/tradelocker` (ops `accounts`, `snapshot`).

## Endpoints used

| Purpose | Endpoint |
| --- | --- |
| Accounts | `GET /auth/jwt/all-accounts` → `{ accounts: [{ id, name, currency, accNum }] }` |
| Column names | `GET /trade/config` → `accountDetailsConfig.columns`, `positionsConfig.columns` |
| State | `GET /trade/accounts/{id}/state` → `{ d: { accountDetailsData: [...] } }` (zipped with config) |
| Positions | `GET /trade/accounts/{id}/positions` → `{ d: { positions: [[...]] } }` (zipped) |
| Names | `GET /trade/accounts/{id}/instruments` (instrument id → name, cached) |

State keys used: `balance`, `projectedBalance` (equity), `openNetPnL`,
`todayNet`, `initialMarginReq`, `availableFunds`, `positionsCount`.

## Widget usage

```js
const acct = await ctx.data.account({ provider: 'tradelocker' })
const pos  = await ctx.data.positions({ provider: 'tradelocker' }) // units = signed lots
```

## Gotchas

- Rate limits are per route (see `/trade/config`); poll every 15–30 s.
- `realizedPL` is TradeLocker's `todayNet` (today's net P/L).

## External references

- [TradeLocker public API](https://public-api.tradelocker.com/)
