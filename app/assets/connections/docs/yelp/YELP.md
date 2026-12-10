# Yelp

Local businesses with Yelp reviews. Official API of yelp.com.

**Keyed, read-only.** The user connects their own Yelp credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'yelp', path, params })` — `path` is the REST path on `https://api.yelp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search businesses.

```
GET /v3/businesses/search?term={query}&location={location}&limit=10
```

- `query` (required) — Search text. e.g. `tapas`
- `location` (required) — City. e.g. `Madrid`

```js
const data = await ctx.data.venueGet({ provider: 'yelp', path: '/v3/businesses/search', params: { term: 'tapas', location: 'Madrid', limit: '10' } })
```

## Notes

- Credentials: API key. Get them at https://www.yelp.com/developers/v3/manage_app
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
