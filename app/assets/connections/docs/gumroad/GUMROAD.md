# Gumroad

Your Gumroad products and sales. Official API of gumroad.com.

**Keyed, read-only.** The user connects their own Gumroad credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'gumroad', path, params })` — `path` is the REST path on `https://api.gumroad.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `products` — Your products with sales counts.

```
GET /v2/products
```

```js
const data = await ctx.data.venueGet({ provider: 'gumroad', path: '/v2/products' })
```

### `sales` — Latest sales.

```
GET /v2/sales
```

```js
const data = await ctx.data.venueGet({ provider: 'gumroad', path: '/v2/sales' })
```

## Notes

- Credentials: API key. Get them at https://app.gumroad.com/settings/advanced#application-form
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
