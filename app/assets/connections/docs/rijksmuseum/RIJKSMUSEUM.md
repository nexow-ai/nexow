# Rijksmuseum

Amsterdam's Rijksmuseum collection. Official API of rijksmuseum.nl.

**Keyed, read-only.** The user connects their own Rijksmuseum credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'rijksmuseum', path, params })` — `path` is the REST path on `https://www.rijksmuseum.nl`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search the collection.

```
GET /api/en/collection?q={query}&ps=10
```

- `query` (required) — Search text. e.g. `Vermeer`

```js
const data = await ctx.data.venueGet({ provider: 'rijksmuseum', path: '/api/en/collection', params: { q: 'Vermeer', ps: '10' } })
```

## Notes

- Credentials: API key. Get them at https://data.rijksmuseum.nl/object-metadata/api/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
