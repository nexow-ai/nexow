# MetaApi (MT4/MT5)

Reaches **MetaTrader 4/5** accounts — the platform of most forex/CFD prop firms
(FTMO, FundedNext, The5ers, FundingPips, Alpha Capital, FXIFY…) — through the
**MetaApi** cloud (metaapi.cloud). MetaTrader has no client REST API; MetaApi
runs a cloud terminal logged into the account. **Account-only, read-only.**

## Auth

- **MetaApi API token** (`apiKey`) — app.metaapi.cloud → API access.
- Accounts are added by the user **in MetaApi** (MT login, the read-only
  **investor password** is enough, broker server). MetaApi bills per account.

Header `auth-token: <token>` on every call. Proxy-only: `/api/connections/metaapi`.

## Endpoints used

| Purpose | Endpoint |
| --- | --- |
| Accounts | `GET https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai/users/current/accounts` → `[{ _id, name, login, server, region, state, version }]` |
| Account | `GET https://mt-client-api-v1.<region>.agiliumtrade.ai/users/current/accounts/<id>/account-information` → `{ balance, equity, margin, freeMargin, currency }` |
| Positions | `GET …/accounts/<id>/positions` → `[{ symbol, type, volume (lots), openPrice, profit, unrealizedProfit }]` |

Account ids are stored as `"<region>|<metaapi id>"`.

## Widget usage

```js
const acct = await ctx.data.account({ provider: 'metaapi' })  // balance, nav (= equity), unrealizedPL, marginUsed
const pos  = await ctx.data.positions({ provider: 'metaapi' }) // units = signed LOTS
```

## Gotchas

- 404 "not found / not provisioned" = the account is **not deployed** in MetaApi.
- `units` are **lots**, not contract units.
- Equity changes tick by tick; poll every 10–30 s, not faster.
- Prop-firm limits (daily loss, max drawdown) are not in the API.

## External references

- [MetaApi REST API](https://metaapi.cloud/docs/client/restApi/)
- [Provisioning API](https://metaapi.cloud/docs/provisioning/)
