# TMDB

Movies and shows: cast, ratings and where to watch. Official API of themoviedb.org.

**Keyed, read-only.** The user connects their own TMDB credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tmdb', path, params })` — `path` is the REST path on `https://api.themoviedb.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search movies and TV shows.

```
GET /3/search/multi?query={query}&language=es-ES
```

- `query` (required) — Search text. e.g. `Dune`

```js
const data = await ctx.data.venueGet({ provider: 'tmdb', path: '/3/search/multi', params: { query: 'Dune', language: 'es-ES' } })
```

### `trending` — Trending movies and shows this week.

```
GET /3/trending/all/week?language=es-ES
```

```js
const data = await ctx.data.venueGet({ provider: 'tmdb', path: '/3/trending/all/week', params: { language: 'es-ES' } })
```

## Notes

- Credentials: API key. Get them at https://www.themoviedb.org/settings/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
