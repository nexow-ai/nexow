# BigCommerce

Catalog, stock and orders of your BigCommerce store. Official API of bigcommerce.com.

**Keyed, read-only.** The user connects their own BigCommerce credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'bigcommerce', path, params })` — `path` is the REST path on `https://api.bigcommerce.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/stores/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's store hash by the server — keep it literal.

## Endpoints

### `products` — Search products (name, SKU, price, inventory level).

```
GET /stores/{account}/v3/catalog/products?keyword={query}&limit=25&include_fields=name,sku,price,inventory_level,availability
```

- `query` (default `''`) — Search text. e.g. `mug`

```js
const data = await ctx.data.venueGet({ provider: 'bigcommerce', path: '/stores/{account}/v3/catalog/products', params: { keyword: 'mug', limit: '25', include_fields: 'name,sku,price,inventory_level,availability' } })
```

### `orders` — Latest orders.

```
GET /stores/{account}/v2/orders?limit=25&sort=date_created:desc
```

```js
const data = await ctx.data.venueGet({ provider: 'bigcommerce', path: '/stores/{account}/v2/orders', params: { limit: '25', sort: 'date_created:desc' } })
```

## Notes

- Credentials: Store hash + API key. Get them at https://support.bigcommerce.com/s/article/Store-API-Accounts
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
