# Katana MRP

Katana products, inventory, sales and manufacturing orders. Official API of katanamrp.com.

**Keyed, read-only.** The user connects their own Katana MRP credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'katana', path, params })` — `path` is the REST path on `https://api.katanamrp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `products` — Products.

```
GET /v1/products?limit=50
```

```js
const data = await ctx.data.venueGet({ provider: 'katana', path: '/v1/products', params: { limit: '50' } })
```

### `inventory` — Inventory per variant and location.

```
GET /v1/inventory?limit=100
```

```js
const data = await ctx.data.venueGet({ provider: 'katana', path: '/v1/inventory', params: { limit: '100' } })
```

### `sales_orders` — Latest sales orders.

```
GET /v1/sales_orders?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'katana', path: '/v1/sales_orders', params: { limit: '25' } })
```

### `manufacturing` — Manufacturing orders.

```
GET /v1/manufacturing_orders?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'katana', path: '/v1/manufacturing_orders', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://help.katanamrp.com/en/articles/4932000
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
