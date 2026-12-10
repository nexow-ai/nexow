# Lightspeed Retail

Products, inventory and sales of your Lightspeed Retail POS (X-Series). Official API of lightspeedhq.com.

**Keyed, read-only.** The user connects their own Lightspeed Retail credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'lightspeed', path, params })` — `path` is the REST path on `https://<account>.retail.lightspeed.app`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's domain prefix (xxx.retail.lightspeed.app) by the server — keep it literal.

## Endpoints

### `products` — Products.

```
GET /api/2.0/products?page_size=50
```

```js
const data = await ctx.data.venueGet({ provider: 'lightspeed', path: '/api/2.0/products', params: { page_size: '50' } })
```

### `inventory` — Inventory levels.

```
GET /api/2.0/inventory?page_size=100
```

```js
const data = await ctx.data.venueGet({ provider: 'lightspeed', path: '/api/2.0/inventory', params: { page_size: '100' } })
```

### `sales` — Latest sales.

```
GET /api/2.0/sales?page_size=25
```

```js
const data = await ctx.data.venueGet({ provider: 'lightspeed', path: '/api/2.0/sales', params: { page_size: '25' } })
```

## Notes

- Credentials: Domain prefix (xxx.retail.lightspeed.app) + API key. Get them at https://x-series-support.lightspeedhq.com/hc/en-us/articles/25534246990235
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
