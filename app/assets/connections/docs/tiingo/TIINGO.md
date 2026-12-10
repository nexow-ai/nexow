# Tiingo

Historical stock and fund prices. Official API of tiingo.com.

**Keyed, read-only.** The user connects their own Tiingo credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tiingo', path, params })` — `path` is the REST path on `https://api.tiingo.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/tiingo/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `prices` — Latest daily prices.

```
GET /tiingo/daily/{ticker}/prices
```

- `ticker` (required) — Ticker. e.g. `MSFT`

```js
const data = await ctx.data.venueGet({ provider: 'tiingo', path: '/tiingo/daily/MSFT/prices' })
```

## Notes

- Credentials: API key. Get them at https://www.tiingo.com/account/api/token
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
