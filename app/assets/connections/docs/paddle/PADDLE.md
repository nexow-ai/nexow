# Paddle

Paddle Billing products, transactions and subscriptions. Official API of paddle.com.

**Keyed, read-only.** The user connects their own Paddle credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'paddle', path, params })` — `path` is the REST path on `https://api.paddle.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/products`…, GET `/subscriptions`…, GET `/transactions`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `products` — Active products.

```
GET /products?status=active
```

```js
const data = await ctx.data.venueGet({ provider: 'paddle', path: '/products', params: { status: 'active' } })
```

### `transactions` — Latest transactions.

```
GET /transactions?per_page=25&order_by=created_at[DESC]
```

```js
const data = await ctx.data.venueGet({ provider: 'paddle', path: '/transactions', params: { per_page: '25', order_by: 'created_at[DESC]' } })
```

### `subscriptions` — Subscriptions.

```
GET /subscriptions?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'paddle', path: '/subscriptions', params: { per_page: '25' } })
```

## Notes

- Credentials: API key. Get them at https://developer.paddle.com/api-reference/about/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
