# Loyverse

Items, stock per store and receipts of your Loyverse POS. Official API of loyverse.com.

**Keyed, read-only.** The user connects their own Loyverse credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'loyverse', path, params })` — `path` is the REST path on `https://api.loyverse.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1.0/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `items` — Items with variants and prices.

```
GET /v1.0/items?limit=50
```

```js
const data = await ctx.data.venueGet({ provider: 'loyverse', path: '/v1.0/items', params: { limit: '50' } })
```

### `stock` — Stock levels per store.

```
GET /v1.0/inventory?limit=100
```

```js
const data = await ctx.data.venueGet({ provider: 'loyverse', path: '/v1.0/inventory', params: { limit: '100' } })
```

### `receipts` — Latest receipts (sales).

```
GET /v1.0/receipts?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'loyverse', path: '/v1.0/receipts', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://loyverse.com/en/help/how-get-access-token
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
