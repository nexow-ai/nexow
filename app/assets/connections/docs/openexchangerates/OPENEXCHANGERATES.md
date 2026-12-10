# Open Exchange Rates

Hourly exchange rates for 200 currencies. Official API of openexchangerates.org.

**Keyed, read-only.** The user connects their own Open Exchange Rates credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'openexchangerates', path, params })` — `path` is the REST path on `https://openexchangerates.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `latest` — Latest rates against the dollar.

```
GET /api/latest.json
```

```js
const data = await ctx.data.venueGet({ provider: 'openexchangerates', path: '/api/latest.json' })
```

## Notes

- Credentials: API key. Get them at https://openexchangerates.org/account/app-ids
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
