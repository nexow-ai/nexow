# ShipBob

Stock in ShipBob fulfillment centers, and orders. Official API of shipbob.com.

**Keyed, read-only.** The user connects their own ShipBob credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'shipbob', path, params })` — `path` is the REST path on `https://api.shipbob.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/1.0/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `inventory` — Inventory with fulfillable quantities.

```
GET /1.0/inventory?Limit=100
```

```js
const data = await ctx.data.venueGet({ provider: 'shipbob', path: '/1.0/inventory', params: { Limit: '100' } })
```

### `orders` — Latest orders.

```
GET /1.0/order?Limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'shipbob', path: '/1.0/order', params: { Limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://developer.shipbob.com/auth
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
