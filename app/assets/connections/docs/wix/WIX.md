# Wix Stores

Products and orders of your Wix store. Official API of wix.com.

**Keyed, read-only.** The user connects their own Wix Stores credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'wix', path, params })` — `path` is the REST path on `https://www.wixapis.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/ecom/v1/orders/search` (a read query; JSON body as `params.body = JSON.stringify({...})`), POST `/stores/v1/products/query` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site id by the server — keep it literal.

## Endpoints

### `products` — Store products with stock.

```
POST /stores/v1/products/query
```

```js
const data = await ctx.data.venueGet({ provider: 'wix', path: '/stores/v1/products/query', params: { body: JSON.stringify({"query":{"paging":{"limit":50}},"includeVariants":true}) } })
```

### `orders` — Latest orders.

```
POST /ecom/v1/orders/search
```

```js
const data = await ctx.data.venueGet({ provider: 'wix', path: '/ecom/v1/orders/search', params: { body: JSON.stringify({"search":{"cursorPaging":{"limit":25}}}) } })
```

## Notes

- Credentials: Site ID + API key. Get them at https://manage.wix.com/account/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
