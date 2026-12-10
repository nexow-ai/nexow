# Tiendanube

Products and orders of your Tiendanube / Nuvemshop store. Official API of tiendanube.com.

**Keyed, read-only.** The user connects their own Tiendanube credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'tiendanube', path, params })` — `path` is the REST path on `https://api.tiendanube.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's store id by the server — keep it literal.

## Endpoints

### `products` — Search products (name, variants, stock, price).

```
GET /v1/{account}/products?q={query}&per_page=25
```

- `query` (default `''`) — Search text. e.g. `remera`

```js
const data = await ctx.data.venueGet({ provider: 'tiendanube', path: '/v1/{account}/products', params: { q: 'remera', per_page: '25' } })
```

### `orders` — Latest orders.

```
GET /v1/{account}/orders?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'tiendanube', path: '/v1/{account}/orders', params: { per_page: '25' } })
```

## Notes

- Credentials: Store ID + API key. Get them at https://tiendanube.github.io/api-documentation/authentication
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
