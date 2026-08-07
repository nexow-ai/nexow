# Charles Schwab

US equities/ETFs broker via the Schwab Trader API (developer.schwab.com): price
history, account balances, positions, and equity order routing. Live accounts
only — Schwab has no paper/sandbox trading environment.

## Auth (OAuth2)

A connection collects three secrets:

- **App key** — the OAuth client id, from a registered app on developer.schwab.com.
- **App secret** — the OAuth client secret.
- **Refresh token** — minted once by the user running their app's LMS callback
  flow on developer.schwab.com. **Expires 7 days after minting** — the most
  common Schwab support issue. When it expires, the fix is re-running the OAuth
  flow and pasting a fresh refresh token; there is no server-side renewal.

Each request exchanges the refresh token for an access token:

```
POST https://api.schwabapi.com/v1/oauth/token
Authorization: Basic base64(appKey:appSecret)
Content-Type: application/x-www-form-urlencoded

grant_type=refresh_token&refresh_token=<refresh token>
```

→ `{ "access_token": "..." }`. Access tokens live 30 minutes; the proxy caches
the minted token ~25 minutes (keyed by a hash of the credentials, never the raw
refresh token) and re-mints once on a 401.

## Routing

**Proxy-only** — every call routes through `/api/connections/charles-schwab`
(`server/utils/schwab.ts` mints the token). The app secret and 7-day refresh
token must never sit in browser JS to mint access tokens, exactly TradeStation's
posture. Not on the browser-direct CORS matrix.

## Account addressing

Schwab exposes accounts two ways: a plain account **number** (display only) and
an opaque **hash** every `/trader/v1` path requires. `validate()` calls
`GET /trader/v1/accounts/accountNumbers` to resolve number→hash for every
account the credential reaches, and stores the **hash** as the connection's
account id (the number stays in the label, enriched with account type from
`GET /trader/v1/accounts` on a best-effort basis).

## Endpoints/methods used

| Purpose | Endpoint | Notes |
| --- | --- | --- |
| Candles | `GET /marketdata/v1/pricehistory?symbol=&periodType=&period=&frequencyType=&frequency=&needExtendedHoursData=false` | → `{ candles: [{ datetime, open, high, low, close, volume }] }`. `datetime` is epoch **milliseconds**. |
| Account + positions | `GET /trader/v1/accounts/{hash}?fields=positions` | → `{ securitiesAccount: { accountNumber, currentBalances, positions: [...] } }` |
| Place order | `POST /trader/v1/accounts/{hash}/orders` | Single-leg equity market/limit. 201 + empty body + `Location` header (see Gotchas). |
| Account discovery | `GET /trader/v1/accounts/accountNumbers` | `[{ accountNumber, hashValue }]` — also doubles as the credential check. |

### Candle query shape (`pricehistory`)

Schwab only accepts specific `periodType`/`period`/`frequencyType`/`frequency`
combinations — there is no free-form "give me N bars":

- **Intraday** (`1m`/`5m`/`15m`/`30m`): `periodType=day`, `period` = days needed
  to cover the requested bar count (max **10** days), `frequencyType=minute`,
  `frequency` = the minute size.
- **Daily/weekly/monthly** (`1d`/`1w`/`1M`): `periodType=year`, `period` one of
  `1, 2, 3, 5, 10, 15, 20`, `frequencyType` = `daily`/`weekly`/`monthly`,
  `frequency=1`.

The adapter sizes the window to cover `limit` bars and slices the tail; an
unmapped interval falls back to daily.

### Order body

```json
{
  "orderType": "MARKET" | "LIMIT",
  "session": "NORMAL",
  "duration": "DAY" | "GOOD_TILL_CANCEL",
  "orderStrategyType": "SINGLE",
  "orderLegCollection": [
    { "instruction": "BUY" | "SELL" | "BUY_TO_COVER", "quantity": <abs qty>, "instrument": { "symbol": "AAPL", "assetType": "EQUITY" } }
  ],
  "price": "<string>"  // limit orders only
}
```

Single-leg market/limit equity orders only — no options, no shorting-on-open,
no multi-leg strategies. `closePosition` reads the live position and routes the
opposing order (`SELL` to close a long, `BUY_TO_COVER` to close a short) for the
held quantity — **Schwab has no flatten endpoint**.

## Environments

None — live trading only (`api.schwabapi.com`). Schwab does not offer a
sandbox/paper environment for the Trader API.

## Gotchas

- **Order POST returns 201 with an empty body.** The order id is the last path
  segment of the `Location` response header (`.../accounts/{hash}/orders/{id}`),
  not JSON — the proxy detects the empty body and returns `{ location }` instead.
  Accepted ≠ filled: Schwab fills asynchronously, so `mapSchwabOrder` always
  reports `pending` on success, never `filled`.
- **Symbols** are plain US tickers, uppercased and trimmed (`AAPL`, `MSFT`,
  `SPY`) — no options/futures symbology is built.
- **Realized P/L is always 0** per position — Schwab doesn't expose it at the
  position level, and the adapter doesn't fake it from the day-P/L field.
  Unrealized P/L prefers Schwab's own `longOpenProfitLoss`/`shortOpenProfitLoss`,
  falling back to `marketValue − averagePrice × units`.
- **Rate limit**: 120 req/min shared across all users of the app key (Schwab's
  own limit) — poll cadence is conservative (5s for `1m`, 15s for other
  intraday, 30s for daily+).
- **`candles` limit**: history requests are capped at 3900 bars.
- **multiAccount is true** — one credential can reach several accounts; target
  a specific one via `connectionId`/`account`.

## External references

- [Schwab developer portal](https://developer.schwab.com/)
- [Trader API — Get Price History](https://developer.schwab.com/products/trader-api--individual)
