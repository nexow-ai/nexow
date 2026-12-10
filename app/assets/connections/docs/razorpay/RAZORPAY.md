# Razorpay

Razorpay payments and orders. Official API of razorpay.com.

**Keyed, read-only.** The user connects their own Razorpay credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'razorpay', path, params })` — `path` is the REST path on `https://api.razorpay.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `payments` — Latest payments.

```
GET /v1/payments?count=25
```

```js
const data = await ctx.data.venueGet({ provider: 'razorpay', path: '/v1/payments', params: { count: '25' } })
```

### `orders` — Latest orders.

```
GET /v1/orders?count=25
```

```js
const data = await ctx.data.venueGet({ provider: 'razorpay', path: '/v1/orders', params: { count: '25' } })
```

## Notes

- Credentials: Key ID + Key secret. Get them at https://dashboard.razorpay.com/app/website-app-settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
