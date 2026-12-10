# inFlow Inventory

inFlow Inventory products, stock and orders. Official API of inflowinventory.com.

**Keyed, read-only.** The user connects their own inFlow Inventory credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'inflow', path, params })` — `path` is the REST path on `https://cloudapi.inflowinventory.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/{account}/products`…, GET `/{account}/purchase-orders`…, GET `/{account}/sales-orders`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's company id by the server — keep it literal.

## Endpoints

### `products` — Search products with stock on hand.

```
GET /{account}/products?filter[smart]={query}&include=inventoryLines&count=50
```

- `query` (default `''`) — Search text. e.g. `cable`

```js
const data = await ctx.data.venueGet({ provider: 'inflow', path: '/{account}/products', params: { 'filter[smart]': 'cable', include: 'inventoryLines', count: '50' } })
```

### `sales_orders` — Latest sales orders.

```
GET /{account}/sales-orders?count=25
```

```js
const data = await ctx.data.venueGet({ provider: 'inflow', path: '/{account}/sales-orders', params: { count: '25' } })
```

### `purchase_orders` — Latest purchase orders.

```
GET /{account}/purchase-orders?count=25
```

```js
const data = await ctx.data.venueGet({ provider: 'inflow', path: '/{account}/purchase-orders', params: { count: '25' } })
```

## Notes

- Credentials: Company ID + API key. Get them at https://cloudapi.inflowinventory.com/docs/index.html
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
