# Match-Trader

White-label platform run by many forex prop firms (FundedNext, E8 Markets,
FundingPips, Blue Guardian…). **Each firm hosts its own instance**, so the
connection needs the firm's platform URL. **Account-only, read-only.**

## Auth

- **Platform URL** — the address the trader logs in at (https only, public host).
- **E-mail** (`apiKey`) + **password**.
- **Broker ID** — optional; read from `GET /manager/platform-details` (`partnerId`).

`POST /manager/mtr-login { email, password, brokerId }` →
`{ token, tradingAccounts: [{ tradingAccountId, tradingApiToken, offer: { currency, system: { uuid } } }] }`.

Proxy-only: `/api/connections/match-trader`. The URL passes the same SSRF gate as
`ctx.data.http()`; redirects are refused.

## Endpoints used

| Purpose | Endpoint (headers `Auth-trading-api: <tradingApiToken>`, `Cookie: co-auth=<token>`) |
| --- | --- |
| Balance | `GET /mtr-api/{systemUuid}/balance` → `{ balance, equity, margin, freeMargin, profit, netProfit, currency }` |
| Positions | `GET /mtr-api/{systemUuid}/open-positions` → `{ positions: [{ symbol, volume (lots), side, openPrice, profit, netProfit }] }` |

## Widget usage

```js
const acct = await ctx.data.account({ provider: 'match_trader' })
const pos  = await ctx.data.positions({ provider: 'match_trader' }) // units = signed lots
```

## Gotchas

- Some firms disable the Platform API for their traders: login then fails.
- Numbers arrive as strings ("1010.00"); the adapter converts them.
- Session lasts 1 h; the proxy re-logs in automatically.

## External references

- [Match-Trader Platform API](https://app.theneo.io/match-trade/platform-api)
