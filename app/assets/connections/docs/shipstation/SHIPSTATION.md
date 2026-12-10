# ShipStation

ShipStation orders, shipments and products. Official API of shipstation.com.

**Keyed, read-only.** The user connects their own ShipStation credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'shipstation', path, params })` — `path` is the REST path on `https://ssapi.shipstation.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/orders`…, GET `/products`…, GET `/shipments`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `orders` — Latest orders.

```
GET /orders?pageSize=25&sortBy=OrderDate&sortDir=DESC
```

```js
const data = await ctx.data.venueGet({ provider: 'shipstation', path: '/orders', params: { pageSize: '25', sortBy: 'OrderDate', sortDir: 'DESC' } })
```

### `shipments` — Latest shipments with tracking numbers.

```
GET /shipments?pageSize=25&sortBy=ShipDate&sortDir=DESC
```

```js
const data = await ctx.data.venueGet({ provider: 'shipstation', path: '/shipments', params: { pageSize: '25', sortBy: 'ShipDate', sortDir: 'DESC' } })
```

### `products` — Products.

```
GET /products?pageSize=100
```

```js
const data = await ctx.data.venueGet({ provider: 'shipstation', path: '/products', params: { pageSize: '100' } })
```

## Notes

- Credentials: API key + API secret. Get them at https://help.shipstation.com/hc/en-us/articles/360025856212
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
