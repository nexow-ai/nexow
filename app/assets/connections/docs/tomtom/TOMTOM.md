# TomTom

TomTom place and address search. Official API of tomtom.com.

**Keyed, read-only.** The user connects their own TomTom credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tomtom', path, params })` — `path` is the REST path on `https://api.tomtom.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search places.

```
GET /search/2/search/{query}.json?limit=10&language=es-ES
```

- `query` (required) — Search text. e.g. `gasolinera Sevilla`

```js
const data = await ctx.data.venueGet({ provider: 'tomtom', path: '/search/2/search/gasolinera%20Sevilla.json', params: { limit: '10', language: 'es-ES' } })
```

## Notes

- Credentials: API key. Get them at https://developer.tomtom.com/user/me/apps
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
