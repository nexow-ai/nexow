# API-Football

Football worldwide: live matches, lineups and standings. Official API of api-football.com.

**Keyed, read-only.** The user connects their own API-Football credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'api_football', path, params })` — `path` is the REST path on `https://v3.football.api-sports.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/fixtures`…, GET `/standings`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `live` — Matches being played now.

```
GET /fixtures?live=all
```

```js
const data = await ctx.data.venueGet({ provider: 'api_football', path: '/fixtures', params: { live: 'all' } })
```

### `standings` — League table (140 is LaLiga).

```
GET /standings?league={league}&season={season}
```

- `league` (required) — League id. e.g. `140`
- `season` (required) — Season start year. e.g. `2025`

```js
const data = await ctx.data.venueGet({ provider: 'api_football', path: '/standings', params: { league: '140', season: '2025' } })
```

## Notes

- Credentials: API key. Get them at https://dashboard.api-football.com/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
