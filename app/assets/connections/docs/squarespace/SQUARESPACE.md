# Squarespace Commerce

Inventory, products and orders of your Squarespace store. Official API of squarespace.com.

**Keyed, read-only.** The user connects their own Squarespace Commerce credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'squarespace', path, params })` — `path` is the REST path on `https://api.squarespace.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/1.0/`…, GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `inventory` — Stock of every variant.

```
GET /1.0/commerce/inventory
```

```js
const data = await ctx.data.venueGet({ provider: 'squarespace', path: '/1.0/commerce/inventory' })
```

### `products` — Store products.

```
GET /v2/commerce/products
```

```js
const data = await ctx.data.venueGet({ provider: 'squarespace', path: '/v2/commerce/products' })
```

### `orders` — Latest orders.

```
GET /1.0/commerce/orders
```

```js
const data = await ctx.data.venueGet({ provider: 'squarespace', path: '/1.0/commerce/orders' })
```

## Notes

- Credentials: API key. Get them at https://support.squarespace.com/hc/en-us/articles/236297987
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
