# RAWG

The largest video game database. Official API of rawg.io.

**Keyed, read-only.** The user connects their own RAWG credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'rawg', path, params })` — `path` is the REST path on `https://api.rawg.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search video games (rating, platforms, release).

```
GET /api/games?search={query}&page_size=8
```

- `query` (required) — Search text. e.g. `Zelda`

```js
const data = await ctx.data.venueGet({ provider: 'rawg', path: '/api/games', params: { search: 'Zelda', page_size: '8' } })
```

## Notes

- Credentials: API key. Get them at https://rawg.io/apidocs
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
