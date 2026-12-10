# OpenSanctions

Check whether a person or company is on sanctions lists or a PEP. Official API of opensanctions.org.

**Keyed, read-only.** The user connects their own OpenSanctions credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'opensanctions', path, params })` — `path` is the REST path on `https://api.opensanctions.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/search/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search sanctions and PEP lists.

```
GET /search/default?q={query}&limit=10
```

- `query` (required) — Search text. e.g. `Rosneft`

```js
const data = await ctx.data.venueGet({ provider: 'opensanctions', path: '/search/default', params: { q: 'Rosneft', limit: '10' } })
```

## Notes

- Credentials: API key. Get them at https://www.opensanctions.org/api/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
