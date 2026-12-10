# OMDb

Movies and shows with IMDb, Rotten Tomatoes and Metacritic ratings. Official API of omdbapi.com.

**Keyed, read-only.** The user connects their own OMDb credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'omdb', path, params })` — `path` is the REST path on `https://www.omdbapi.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `title` — One title with its ratings.

```
GET /?t={title}
```

- `title` (required) — Title. e.g. `Oppenheimer`

```js
const data = await ctx.data.venueGet({ provider: 'omdb', path: '/', params: { t: 'Oppenheimer' } })
```

## Notes

- Credentials: API key. Get them at https://www.omdbapi.com/apikey.aspx
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
