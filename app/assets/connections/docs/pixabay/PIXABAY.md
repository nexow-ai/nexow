# Pixabay

Free images, illustrations and videos. Official API of pixabay.com.

**Keyed, read-only.** The user connects their own Pixabay credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pixabay', path, params })` — `path` is the REST path on `https://pixabay.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search images.

```
GET /api/?q={query}&per_page=12&lang=es
```

- `query` (required) — Search text. e.g. `logística`

```js
const data = await ctx.data.venueGet({ provider: 'pixabay', path: '/api/', params: { q: 'logística', per_page: '12', lang: 'es' } })
```

## Notes

- Credentials: API key. Get them at https://pixabay.com/api/docs/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
