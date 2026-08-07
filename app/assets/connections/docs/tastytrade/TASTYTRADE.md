# tastytrade

Options-first US brokerage via the official Open API (developer.tastytrade.com):
account balances, positions, and equity order routing. **No candle history** —
pair a tastytrade connection with a separate data venue for charts.

## Auth (session, not OAuth)

A connection collects a real **username + password**. `POST /sessions` mints a
24-hour session token, sent verbatim (no `Bearer` prefix) as the `Authorization`
header on every later call:

```
POST https://api.tastyworks.com/sessions        (or api.cert.tastyworks.com for cert)
Content-Type: application/json

{ "login": "<username>", "password": "<password>", "remember-me": false }
```

→ `{ "data": { "session-token": "..." } }`. The proxy mints + caches the session
server-side (~12h refresh window, well inside the 24h lease) and **never returns
the token to the browser** — the client always sends username+password to the
proxy per call.

**Certification (cert) is a SEPARATE registration** at developer.tastytrade.com
— production login credentials do not work against `api.cert.tastyworks.com`
and vice versa. This is the most common "invalid credentials" confusion.

## Routing

**Proxy-only** — every call routes through `/api/connections/tastytrade`
(`server/utils/tastytrade.ts` mints the session). The real account password must
never sit in browser JS to mint a session.

## Endpoints/methods used

| Purpose | Endpoint | Notes |
| --- | --- | --- |
| Account discovery | `GET /customers/me/accounts` | Doubles as the login check. → `{ data: { items: [{ account: { account-number, nickname, account-type-name } }] } }` |
| Balances | `GET /accounts/{accountNumber}/balances` | → `{ data: { cash-balance, net-liquidating-value, maintenance-requirement, equity-buying-power, cash-available-to-withdraw, currency, account-number } }` |
| Positions | `GET /accounts/{accountNumber}/positions` | → `{ data: { items: [...] } }`, see shape below |
| Place order | `POST /accounts/{accountNumber}/orders` | Single-leg equity market/limit Day order |

### Position fields (`GET /accounts/{n}/positions`)

`quantity` is **unsigned**; direction rides in `quantity-direction`
(`Long`/`Short`/`Zero`). The endpoint carries **no live mark**, so unrealized
P/L is computed against `close-price` (the latest known close) — the honest
best available, not a real-time figure. `realized-day-gain` maps to
`realizedPL`. `multiplier` (option contract multiplier) factors into the P/L
calc; equities default to 1.

### Order body and action semantics

```json
{
  "time-in-force": "Day",
  "order-type": "Market" | "Limit",
  "legs": [{ "instrument-type": "Equity", "symbol": "AAPL", "quantity": <abs qty>, "action": "Buy to Open" }],
  "price": "<string>",           // limit only
  "price-effect": "Debit" | "Credit"  // limit only: Debit for buys, Credit for sells
}
```

tastytrade order **actions carry opening/closing intent**, not just direction —
one of `Buy to Open` / `Buy to Close` / `Sell to Open` / `Sell to Close`. The
adapter reads the currently-held units first and picks the action: buying
against a short position closes it, selling against a long closes it, otherwise
it opens. `closePosition` always uses the `*to Close` variant for the held
quantity — single-leg equity only, no options/futures legs.

Order response: `{ data: { order: { id, status } } }` (no `id` = rejected).
Status maps `Filled → filled`, `Rejected → rejected`,
`Cancelled/Canceled → cancelled`, anything else with an id
(`Received`/`Routed`/`Live`/`Contingent`) → `pending` (fills arrive
asynchronously).

## Environments

| Value | Host | Notes |
| --- | --- | --- |
| `demo` (Certification) | `api.cert.tastyworks.com` | Separate registration + credentials from production. |
| `live` (Production) | `api.tastyworks.com` | Real account. |

## Gotchas

- **No candle history, period.** `fetchHistory`/`subscribe` both throw/error
  immediately with a message pointing at another data venue — tastytrade serves
  no REST OHLC endpoint; live quotes stream over the DXLink WebSocket via
  short-lived `api-quote-token`s, which this adapter does not wire. Never call
  `ctx.data.history()`/`subscribe()` against `tastytrade`.
- **Symbols**: plain equity tickers, uppercased + trimmed (`AAPL`). No
  options/futures OCC symbology is built.
- A `User-Agent` header is required on every request or tastytrade rejects it
  — the proxy always sends one (`nexow/1.0 (+https://nexow.ai)`).
- **multiAccount is true** — one login can reach several accounts; target one
  via `connectionId`/`account`.
- `marginUsed` maps from `maintenance-requirement`; `marginAvailable` prefers
  `equity-buying-power` then falls back to `cash-available-to-withdraw`.

## External references

- [tastytrade Open API docs](https://developer.tastytrade.com/)
- [Sessions](https://developer.tastytrade.com/api-guides/#authentication)
