# Pexels

Search free stock photos and videos on Pexels. Official API of pexels.com.

**Keyed, read-only.** The user connects their own Pexels credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pexels', path, params })` — `path` is the REST path on `https://api.pexels.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…, GET `/videos/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `photos` — Search photos.

```
GET /v1/search?query={query}&per_page=12
```

- `query` (required) — Search text. e.g. `office`

```js
const data = await ctx.data.venueGet({ provider: 'pexels', path: '/v1/search', params: { query: 'office', per_page: '12' } })
```

### `videos` — Search videos.

```
GET /videos/search?query={query}&per_page=8
```

- `query` (required) — Search text. e.g. `office`

```js
const data = await ctx.data.venueGet({ provider: 'pexels', path: '/videos/search', params: { query: 'office', per_page: '8' } })
```

## Notes

- Credentials: API key. Get them at https://www.pexels.com/api/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
