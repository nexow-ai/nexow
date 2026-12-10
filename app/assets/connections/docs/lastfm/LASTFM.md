# Last.fm

Tracks, artists and top charts on Last.fm. Official API of last.fm.

**Keyed, read-only.** The user connects their own Last.fm credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'lastfm', path, params })` — `path` is the REST path on `https://ws.audioscrobbler.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/2.0`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search tracks.

```
GET /2.0/?method=track.search&track={query}&format=json&limit=10
```

- `query` (required) — Search text. e.g. `Bohemian Rhapsody`

```js
const data = await ctx.data.venueGet({ provider: 'lastfm', path: '/2.0/', params: { method: 'track.search', track: 'Bohemian Rhapsody', format: 'json', limit: '10' } })
```

### `top` — Top artists worldwide.

```
GET /2.0/?method=chart.gettopartists&format=json&limit=20
```

```js
const data = await ctx.data.venueGet({ provider: 'lastfm', path: '/2.0/', params: { method: 'chart.gettopartists', format: 'json', limit: '20' } })
```

## Notes

- Credentials: API key. Get them at https://www.last.fm/api/account/create
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
