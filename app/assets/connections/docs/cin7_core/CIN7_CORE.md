# Cin7 Core

Products, availability and orders in Cin7 Core (formerly DEAR). Official API of cin7.com.

**Keyed, read-only.** The user connects their own Cin7 Core credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'cin7_core', path, params })` — `path` is the REST path on `https://inventory.dearsystems.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/ExternalApi/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `products` — Search products by name.

```
GET /ExternalApi/v2/product?Name={query}&Limit=50
```

- `query` (default `''`) — Product name. e.g. `chair`

```js
const data = await ctx.data.venueGet({ provider: 'cin7_core', path: '/ExternalApi/v2/product', params: { Name: 'chair', Limit: '50' } })
```

### `availability` — Stock on hand, allocated and available per location.

```
GET /ExternalApi/v2/ref/productavailability?Name={query}&Limit=100
```

- `query` (default `''`) — Product name. e.g. `chair`

```js
const data = await ctx.data.venueGet({ provider: 'cin7_core', path: '/ExternalApi/v2/ref/productavailability', params: { Name: 'chair', Limit: '100' } })
```

### `sales` — Latest sales.

```
GET /ExternalApi/v2/saleList?Limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'cin7_core', path: '/ExternalApi/v2/saleList', params: { Limit: '25' } })
```

## Notes

- Credentials: Account ID + Application key. Get them at https://inventory.dearsystems.com/ExternalApi
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
