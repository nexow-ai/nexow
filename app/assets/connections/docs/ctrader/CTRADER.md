# cTrader

Spotware's platform, used by FTMO, FundedNext, FundingPips, The5ers, The Trading
Pit and many brokers. Reached through the **cTrader Open API** (JSON over
WebSocket, `live|demo.ctraderapi.com:5036`). **Account-only, read-only.**

## Auth (OAuth 2.0, user's own app)

1. Create a free app at openapi.ctrader.com → Applications.
2. Add `<this Nexow site>/oauth/ctrader` as a redirect URI of the app.
3. Paste **Client ID** (`apiKey`) + **Client secret** (`secret`), click
   **Authorize with cTrader**, log in with the cTID and tick the accounts.
   Scope requested: `accounts` (view only).

The consent code is exchanged at `GET https://openapi.ctrader.com/apps/token`
for an **access token valid ~30 days**; after that, authorize again.

## Messages used (payloadType)

`2100` app auth · `2149` accounts by token · `2102` account auth · `2121` trader ·
`2124` reconcile (open positions) · `2187` unrealized P/L · `2112` assets ·
`2114` symbols list · `2142` error.

## Widget usage

```js
const acct = await ctx.data.account({ provider: 'ctrader' })   // balance, nav = balance + net open P/L, marginUsed
const pos  = await ctx.data.positions({ provider: 'ctrader' }) // units = signed volume units (cents / 100)
```

## Gotchas

- Money values are int64 scaled by `10^moneyDigits`; volume is in cents.
- Live and demo accounts live on different hosts; ids are stored as
  `"<ctidTraderAccountId>|<1 live / 0 demo>"`.
- New accounts created after authorizing are not visible until the user
  authorizes again.
- Each read opens a short-lived socket; poll every 15–30 s.

## External references

- [cTrader Open API](https://help.ctrader.com/open-api/)
