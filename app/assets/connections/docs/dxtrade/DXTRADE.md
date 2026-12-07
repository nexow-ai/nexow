# DXtrade

Devexperts' white-label platform (FTMO, Alpha Capital, FXIFY and brokers). Each
firm runs its own server; the REST API sits under `/dxsca-web`.
**Account-only, read-only.**

## Auth

- **Server URL** — the DXtrade address the trader logs in at (https, public host).
- **Username** (`apiKey`), **password**, **domain** (almost always `default`).

`POST /dxsca-web/login { username, domain, password }` → `{ sessionToken, timeout }`,
then `Authorization: DXAPI <sessionToken>`; a 401 means re-login (done by the proxy).
REST access is the **firm's** switch — when it is off, login fails.

Proxy-only: `/api/connections/dxtrade` (SSRF-gated host, redirects refused).

## Endpoints used

| Purpose | Endpoint |
| --- | --- |
| Accounts | `GET /users/<username@domain>` → `{ userDetails: [{ accounts: [{ account, baseCurrency, accountStatus }] }] }` |
| Metrics | `GET /accounts/<code>/metrics?include-positions=true` → `{ metrics: [{ balance, equity, openPl, dayClosedPl, initialMargin, availableFunds, positions: [{ symbol, quantity, avgOpenPrice, openPl }] }] }` |

## Widget usage

```js
const acct = await ctx.data.account({ provider: 'dxtrade' })
const pos  = await ctx.data.positions({ provider: 'dxtrade' }) // units = signed quantity in units (not lots)
```

## Gotchas

- Metrics may also carry `maxDrawdown` / `autoLiquidationPeak` when the firm
  enables drawdown validation; the normalized account does not expose them.
- Values move with the market; poll every 10–30 s.

## External references

- [DX REST API specification](https://demo-xt.dx.trade/dxweb/specs/DX_REST_API.html)
