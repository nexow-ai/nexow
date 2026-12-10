# Foursquare Places

Foursquare places and businesses. Official API of foursquare.com.

**Keyed, read-only.** The user connects their own Foursquare Places credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'foursquare', path, params })` — `path` is the REST path on `https://places-api.foursquare.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/places/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search places near a city.

```
GET /places/search?query={query}&near={near}&limit=10
```

- `query` (required) — Search text. e.g. `coworking`
- `near` (required) — City. e.g. `Barcelona`

```js
const data = await ctx.data.venueGet({ provider: 'foursquare', path: '/places/search', params: { query: 'coworking', near: 'Barcelona', limit: '10' } })
```

## Notes

- Credentials: API key. Get them at https://foursquare.com/developers/home
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
