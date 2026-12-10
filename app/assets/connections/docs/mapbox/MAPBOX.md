# Mapbox

Address and place geocoding with Mapbox. Official API of mapbox.com.

**Keyed, read-only.** The user connects their own Mapbox credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'mapbox', path, params })` — `path` is the REST path on `https://api.mapbox.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `geocode` — Coordinates of an address.

```
GET /search/geocode/v6/forward?q={query}&limit=5&language=es
```

- `query` (required) — Search text. e.g. `Calle Mayor 1, Madrid`

```js
const data = await ctx.data.venueGet({ provider: 'mapbox', path: '/search/geocode/v6/forward', params: { q: 'Calle Mayor 1, Madrid', limit: '5', language: 'es' } })
```

## Notes

- Credentials: API key. Get them at https://account.mapbox.com/access-tokens/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
