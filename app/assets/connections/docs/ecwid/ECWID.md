# Ecwid

Products, stock and orders of your Ecwid store. Official API of ecwid.com.

**Keyed, read-only.** The user connects their own Ecwid credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'ecwid', path, params })` — `path` is the REST path on `https://app.ecwid.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's store id by the server — keep it literal.

## Endpoints

### `products` — Search products (name, SKU, price, quantity).

```
GET /api/v3/{account}/products?keyword={query}&limit=25
```

- `query` (default `''`) — Search text. e.g. `shirt`

```js
const data = await ctx.data.venueGet({ provider: 'ecwid', path: '/api/v3/{account}/products', params: { keyword: 'shirt', limit: '25' } })
```

### `orders` — Latest orders.

```
GET /api/v3/{account}/orders?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'ecwid', path: '/api/v3/{account}/orders', params: { limit: '25' } })
```

## Notes

- Credentials: Store ID + API key. Get them at https://developers.ecwid.com/api-documentation/authentication
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
