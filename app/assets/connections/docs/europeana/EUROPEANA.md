# Europeana

Millions of works from European museums, archives and libraries. Official API of europeana.eu.

**Keyed, read-only.** The user connects their own Europeana credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'europeana', path, params })` — `path` is the REST path on `https://api.europeana.eu`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/record/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search works.

```
GET /record/v2/search.json?query={query}&rows=10
```

- `query` (required) — Search text. e.g. `Goya`

```js
const data = await ctx.data.venueGet({ provider: 'europeana', path: '/record/v2/search.json', params: { query: 'Goya', rows: '10' } })
```

## Notes

- Credentials: API key. Get them at https://pro.europeana.eu/page/get-api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
