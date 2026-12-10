# Unsplash

Search high-quality free photos on Unsplash. Official API of unsplash.com.

**Keyed, read-only.** The user connects their own Unsplash credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'unsplash', path, params })` — `path` is the REST path on `https://api.unsplash.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search photos.

```
GET /search/photos?query={query}&per_page=12
```

- `query` (required) — Search text. e.g. `warehouse`

```js
const data = await ctx.data.venueGet({ provider: 'unsplash', path: '/search/photos', params: { query: 'warehouse', per_page: '12' } })
```

## Notes

- Credentials: API key. Get them at https://unsplash.com/oauth/applications
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
