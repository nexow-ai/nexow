# Webflow

Webflow sites and CMS collections. Official API of webflow.com.

**Keyed, read-only.** The user connects their own Webflow credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'webflow', path, params })` — `path` is the REST path on `https://api.webflow.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `sites` — Sites.

```
GET /v2/sites
```

```js
const data = await ctx.data.venueGet({ provider: 'webflow', path: '/v2/sites' })
```

### `items` — Items of a CMS collection.

```
GET /v2/collections/{collection_id}/items?limit=50
```

- `collection_id` (required) — Collection id. e.g. `580e63fc8c9a982ac9b8b745`

```js
const data = await ctx.data.venueGet({ provider: 'webflow', path: '/v2/collections/580e63fc8c9a982ac9b8b745/items', params: { limit: '50' } })
```

## Notes

- Credentials: API key. Get them at https://developers.webflow.com/data/reference/authentication
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
