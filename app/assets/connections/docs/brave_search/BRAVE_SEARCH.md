# Brave Search

Web results from its own independent index. Official API of search.brave.com.

**Keyed, read-only.** The user connects their own Brave Search credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'brave_search', path, params })` — `path` is the REST path on `https://api.search.brave.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/res/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `web` — Web search results (title, url, description).

```
GET /res/v1/web/search?q={query}&count=10&country={country}
```

- `query` (required) — Search text. e.g. `mejores rutas en bici Madrid`
- `country` (default `ES`) — Country. e.g. `ES`

```js
const data = await ctx.data.venueGet({ provider: 'brave_search', path: '/res/v1/web/search', params: { q: 'mejores rutas en bici Madrid', count: '10', country: 'ES' } })
```

### `news` — News search results.

```
GET /res/v1/news/search?q={query}&count=10
```

- `query` (required) — Search text. e.g. `elecciones`

```js
const data = await ctx.data.venueGet({ provider: 'brave_search', path: '/res/v1/news/search', params: { q: 'elecciones', count: '10' } })
```

## Notes

- Credentials: API key. Get them at https://api-dashboard.search.brave.com/app/keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
