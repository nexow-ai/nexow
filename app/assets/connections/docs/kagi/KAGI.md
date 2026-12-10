# Kagi

Ad-free web search results from Kagi. Official API of kagi.com.

**Keyed, read-only.** The user connects their own Kagi credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'kagi', path, params })` — `path` is the REST path on `https://kagi.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Web results.

```
GET /api/v0/search?q={query}&limit=10
```

- `query` (required) — Search text. e.g. `open source ERP`

```js
const data = await ctx.data.venueGet({ provider: 'kagi', path: '/api/v0/search', params: { q: 'open source ERP', limit: '10' } })
```

## Notes

- Credentials: API key. Get them at https://kagi.com/settings?p=api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
