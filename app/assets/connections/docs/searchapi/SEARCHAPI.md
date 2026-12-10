# SearchApi

Real-time Google and other search engine results. Official API of searchapi.io.

**Keyed, read-only.** The user connects their own SearchApi credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'searchapi', path, params })` — `path` is the REST path on `https://www.searchapi.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `google` — Google results.

```
GET /api/v1/search?engine=google&q={query}&hl=es
```

- `query` (required) — Search text. e.g. `precio cobre hoy`

```js
const data = await ctx.data.venueGet({ provider: 'searchapi', path: '/api/v1/search', params: { engine: 'google', q: 'precio cobre hoy', hl: 'es' } })
```

## Notes

- Credentials: API key. Get them at https://www.searchapi.io/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
