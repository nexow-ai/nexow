# TopstepX

Topstep's futures platform, built on the **ProjectX Gateway API**
(`https://api.topstepx.com`). Since Feb 2026 ProjectX is **exclusive to
Topstep** — other "X" platforms (Lucid, Tradeify, Alpha Futures, The Futures
Desk…) were shut down. **Account-only, read-only**: balance and open positions of
Trading Combine / Express Funded / Live Funded accounts. No candles, no orders.

## Auth

- **Username** (`apiKey` slot) — the TopstepX platform username, NOT the e-mail.
- **API key** (`secret`) — TopstepX → Settings → API (`topstepx.com/settings?tab=api`).
  Requires the paid ProjectX API subscription.

`POST /api/Auth/loginKey { userName, apiKey }` → `{ token, success, errorCode }`.
Token = bearer JWT, 24 h; cached server-side by credential hash, re-login once on 401.
Failures are **HTTP 200** with `success:false`: `errorCode` 3 bad credentials,
7 agreements not signed, 9 no API subscription, 10 API login disabled.

## Routing

Proxy-only: `/api/connections/topstepx`. Allow-list (all POST + JSON):
`/api/Account/search`, `/api/Position/searchOpen`, `/api/Order/searchOpen`,
`/api/Trade/search`. Order placement is not reachable.

## Endpoints used

| Purpose | Endpoint | Body → response |
| --- | --- | --- |
| Accounts | `POST /api/Account/search` | `{ onlyActiveAccounts }` → `{ accounts: [{ id, name, balance, canTrade, isVisible, simulated }] }` |
| Positions | `POST /api/Position/searchOpen` | `{ accountId }` → `{ positions: [{ contractId, contractDisplayName, type (1 long, 2 short), size, averagePrice }] }` |

## Widget usage

```js
const acct = await ctx.data.account({ provider: 'topstepx' })   // { balance, nav, openPositionCount, … }
const pos  = await ctx.data.positions({ provider: 'topstepx' })  // [{ symbol, units (signed contracts), averagePrice }]
```

## Gotchas

- `balance` is what TopstepX reports; the REST API exposes **no open P/L**, so
  `unrealizedPL` is 0 and `nav = balance`. Do not present it as equity.
- No drawdown / daily-loss limits in the API: a widget must not invent them.
- Rate limits: 200 requests / 60 s. Poll account state no faster than every 10–15 s.
- Topstep forbids automation from a VPS/VPN; this connector only reads.
- `multiAccount` — pass `connectionId`/`account` to pick one.

## External references

- [ProjectX Gateway API](https://gateway.docs.projectx.com/)
- [Swagger](https://api.topstepx.com/swagger)
