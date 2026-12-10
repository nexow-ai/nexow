# Sortly

Sortly inventory: items, quantities and locations. Official API of sortly.com.

**Keyed, read-only.** The user connects their own Sortly credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sortly', path, params })` — `path` is the REST path on `https://api.sortly.co`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…, POST `/api/v1/items/search` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `items` — Items with quantities.

```
GET /api/v1/items?per_page=100
```

```js
const data = await ctx.data.venueGet({ provider: 'sortly', path: '/api/v1/items', params: { per_page: '100' } })
```

### `search` — Search items by name.

```
POST /api/v1/items/search
```

- `query` (required) — Search text. e.g. `tornillos`

```js
const data = await ctx.data.venueGet({ provider: 'sortly', path: '/api/v1/items/search', params: { body: JSON.stringify({"name":"tornillos"}) } })
```

## Notes

- Credentials: API key. Get them at https://help.sortly.com/hc/en-us/articles/4407207096087
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
