# setlist.fm

Concert setlists of any artist. Official API of setlist.fm.

**Keyed, read-only.** The user connects their own setlist.fm credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'setlistfm', path, params })` — `path` is the REST path on `https://api.setlist.fm`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/rest/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Setlists of an artist.

```
GET /rest/1.0/search/setlists?artistName={query}&p=1
```

- `query` (required) — Search text. e.g. `Coldplay`

```js
const data = await ctx.data.venueGet({ provider: 'setlistfm', path: '/rest/1.0/search/setlists', params: { artistName: 'Coldplay', p: '1' } })
```

## Notes

- Credentials: API key. Get them at https://www.setlist.fm/settings/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
