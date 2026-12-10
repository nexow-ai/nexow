# Trakt

Trending movies and shows on Trakt. Official API of trakt.tv.

**Keyed, read-only.** The user connects their own Trakt credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'trakt', path, params })` — `path` is the REST path on `https://api.trakt.tv`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search/`…, GET `/shows/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `trending` — Trending shows.

```
GET /shows/trending?limit=15
```

```js
const data = await ctx.data.venueGet({ provider: 'trakt', path: '/shows/trending', params: { limit: '15' } })
```

### `search` — Search movies and shows.

```
GET /search/movie,show?query={query}&limit=10
```

- `query` (required) — Search text. e.g. `The Bear`

```js
const data = await ctx.data.venueGet({ provider: 'trakt', path: '/search/movie,show', params: { query: 'The Bear', limit: '10' } })
```

## Notes

- Credentials: API key. Get them at https://trakt.tv/oauth/applications
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
