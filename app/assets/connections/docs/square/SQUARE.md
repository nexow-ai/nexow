# Square

Catalog, stock, locations and payments of your Square account. Official API of squareup.com.

**Keyed, read-only.** The user connects their own Square credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'square', path, params })` — `path` is the REST path on `https://connect.squareup.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…, POST `/v2/catalog/search-catalog-items` (a read query; JSON body as `params.body = JSON.stringify({...})`), POST `/v2/inventory/counts/batch-retrieve` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `items` — Search catalog items by text.

```
POST /v2/catalog/search-catalog-items
```

- `query` (required) — Search text. e.g. `café`

```js
const data = await ctx.data.venueGet({ provider: 'square', path: '/v2/catalog/search-catalog-items', params: { body: JSON.stringify({"text_filter":"café","limit":25}) } })
```

### `stock` — Stock counts of catalog item variations.

```
POST /v2/inventory/counts/batch-retrieve
```

- `variation_id` (required) — Item variation id (from items). e.g. `W62UWFY35CWMYGVWK6TWJDNI`

```js
const data = await ctx.data.venueGet({ provider: 'square', path: '/v2/inventory/counts/batch-retrieve', params: { body: JSON.stringify({"catalog_object_ids":["W62UWFY35CWMYGVWK6TWJDNI"]}) } })
```

### `locations` — Business locations.

```
GET /v2/locations
```

```js
const data = await ctx.data.venueGet({ provider: 'square', path: '/v2/locations' })
```

### `payments` — Latest payments.

```
GET /v2/payments?limit=25&sort_order=DESC
```

```js
const data = await ctx.data.venueGet({ provider: 'square', path: '/v2/payments', params: { limit: '25', sort_order: 'DESC' } })
```

## Notes

- Credentials: API key. Get them at https://developer.squareup.com/apps
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
