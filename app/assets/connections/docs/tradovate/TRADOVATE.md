# Tradovate

Cloud futures brokerage via the Tradovate API (api.tradovate.com): account cash
balances, positions, and futures order routing, with a full demo environment.
**No candle history** — pair a Tradovate connection with a separate data venue
for charts.

## Auth

A connection collects the **full credential set**:

- **Username + password** — the real Tradovate login.
- **API key CID + secret** — a key pair from Tradovate → API Access (separate
  from the login).
- **App ID** (optional) — defaults to `Nexow`/`1.0` if not set.

`POST /v1/auth/accesstokenrequest` exchanges all of it for an access token good
for **~80 minutes**, plus a `deviceId`:

```json
{
  "name": "<username>", "password": "<password>",
  "appId": "Nexow", "appVersion": "1.0",
  "cid": <numeric cid>, "sec": "<api secret>",
  "deviceId": "<deterministic UUID>"
}
```

→ `{ "accessToken": "..." }`, sent as `Authorization: Bearer <token>` on every
later call. The proxy mints + caches the token (~70 min TTL) keyed by a hash of
the whole credential set, and re-mints once on a 401.

`deviceId` is **deterministically derived** from `sha256(username|cid)`
(formatted as a UUID) rather than a real browser fingerprint — Tradovate uses
it to recognize "devices" for new-device emails and penalty accounting, so
every Nexow-proxied call for one credential counts as one stable device instead
of a new device per serverless isolate.

## Routing

**Proxy-only** — every call routes through `/api/connections/tradovate`
(`server/utils/tradovate.ts` mints the token). The password and API secret must
never sit in browser JS.

## Endpoints/methods used

| Purpose | Endpoint | Notes |
| --- | --- | --- |
| Account discovery | `GET /v1/account/list` | Also doubles as the credential check. Filters `active !== false && !archived`. |
| Cash balance | `POST /v1/cashBalance/getcashbalancesnapshot` | Body `{ accountId }` → `{ totalCashValue, netLiq, openPnL, realizedPnL, initialMargin, maintenanceMargin }` |
| Positions | `GET /v1/position/list` | All accounts' rows; filtered client-side to the selected `accountId` and `netPos !== 0` |
| Contract name | `GET /v1/contract/item?id={contractId}` | Resolves a position's `contractId` → display name (`'ESU5'`), cached |
| Place order | `POST /v1/order/placeorder` | Market/limit, `isAutomated: true` always set |
| Close position | `POST /v1/order/liquidateposition` | Real flatten endpoint: `{ accountId, contractId, admin: false }` |

### Positions are keyed by contract id, not symbol

`GET /v1/position/list` returns `contractId`, not a symbol string — the adapter
resolves each id to a contract name (`'ESU5'`, `'MNQZ5'`) via
`GET /v1/contract/item` and **caches the mapping** (contract identities are
stable for the life of the contract, so this avoids re-resolving on every poll).
`netPos` is signed contract count; `netPrice` the volume-weighted entry. **The
positions list carries no mark price, so `unrealizedPL` is always 0** —
honestly omitted rather than guessed.

### Order body

```json
{
  "accountSpec": "<account name>", "accountId": <id>,
  "action": "Buy" | "Sell",
  "symbol": "ESU5",
  "orderQty": <abs contract count>,
  "orderType": "Market" | "Limit",
  "price": <number>,        // limit only
  "isAutomated": true
}
```

`isAutomated: true` is Tradovate's required honesty flag for non-manual order
flow and is always set. Response `{ orderId }` on acceptance (async fill →
always `pending`); rejections come back **HTTP 200** with
`failureReason`/`failureText` fields, not an error status — `mapTradovateOrder`
treats a present `orderId` as the only success signal.

## Environments

| Value | Host |
| --- | --- |
| `demo` | `demo.tradovateapi.com` |
| `live` | `live.tradovateapi.com` |

## Gotchas

- **No candle history, period.** `fetchHistory`/`subscribe` both throw/error
  immediately — Tradovate serves market data ONLY over the
  `md.tradovateapi.com` WebSocket (`getChart`), which additionally requires a
  **paid market-data subscription entitlement** on the account; this adapter
  does not wire that WS plumbing. Never call `ctx.data.history()`/`subscribe()`
  against `tradovate`.
- **Auth failures return HTTP 200.** A bad login answers
  `200 { "errorText": "Incorrect username or password…" }`, not a 4xx — success
  is "accessToken present", never "status 2xx" alone.
- **Time-penalty lockout.** Repeated failed logins trigger a `p-ticket`/`p-time`
  penalty response instead of a token; the proxy surfaces this as a 429 with a
  wait-and-retry message rather than hammering the endpoint.
- **Symbols**: plain futures contract symbols, uppercased + trimmed (`ESU5`,
  `MNQZ5`) — no auto-continuation/roll logic.
- **`marginAvailable` is derived**, not a native field: `nav − marginUsed`.
- **multiAccount is true** — target a specific account via
  `connectionId`/`account`.

## External references

- [Tradovate API documentation](https://api.tradovate.com/)
- [Authentication](https://api.tradovate.com/#section/Authentication)
