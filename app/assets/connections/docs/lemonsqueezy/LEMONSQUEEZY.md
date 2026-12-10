# Lemon Squeezy

Lemon Squeezy products, orders and subscriptions. Official API of lemonsqueezy.com.

**Keyed, read-only.** The user connects their own Lemon Squeezy credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'lemonsqueezy', path, params })` — `path` is the REST path on `https://api.lemonsqueezy.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `products` — Products.

```
GET /v1/products
```

```js
const data = await ctx.data.venueGet({ provider: 'lemonsqueezy', path: '/v1/products' })
```

### `orders` — Latest orders.

```
GET /v1/orders?page[size]=25
```

```js
const data = await ctx.data.venueGet({ provider: 'lemonsqueezy', path: '/v1/orders', params: { 'page[size]': '25' } })
```

### `subscriptions` — Subscriptions.

```
GET /v1/subscriptions
```

```js
const data = await ctx.data.venueGet({ provider: 'lemonsqueezy', path: '/v1/subscriptions' })
```

## Notes

- Credentials: API key. Get them at https://app.lemonsqueezy.com/settings/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
