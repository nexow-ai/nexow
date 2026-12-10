# Veeqo

Multichannel inventory and orders in Veeqo. Official API of veeqo.com.

**Keyed, read-only.** The user connects their own Veeqo credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'veeqo', path, params })` — `path` is the REST path on `https://api.veeqo.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/orders`…, GET `/products`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `products` — Search products with stock.

```
GET /products?query={query}&page_size=25
```

- `query` (default `''`) — Search text. e.g. `mug`

```js
const data = await ctx.data.venueGet({ provider: 'veeqo', path: '/products', params: { query: 'mug', page_size: '25' } })
```

### `orders` — Latest orders.

```
GET /orders?page_size=25
```

```js
const data = await ctx.data.venueGet({ provider: 'veeqo', path: '/orders', params: { page_size: '25' } })
```

## Notes

- Credentials: API key. Get them at https://help.veeqo.com/en/articles/4005223
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
