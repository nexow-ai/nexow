# Crunchbase

Crunchbase companies, startups and investors. Official API of crunchbase.com.

**Keyed, read-only.** The user connects their own Crunchbase credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'crunchbase', path, params })` — `path` is the REST path on `https://api.crunchbase.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Find companies and investors by name.

```
GET /api/v4/autocompletes?query={query}&limit=10
```

- `query` (required) — Search text. e.g. `Factorial`

```js
const data = await ctx.data.venueGet({ provider: 'crunchbase', path: '/api/v4/autocompletes', params: { query: 'Factorial', limit: '10' } })
```

## Notes

- Credentials: API key. Get them at https://data.crunchbase.com/docs/using-the-api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
