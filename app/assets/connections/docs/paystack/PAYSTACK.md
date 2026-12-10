# Paystack

Paystack transactions and customers. Official API of paystack.com.

**Keyed, read-only.** The user connects their own Paystack credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'paystack', path, params })` — `path` is the REST path on `https://api.paystack.co`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/customer`…, GET `/transaction`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `transactions` — Latest transactions.

```
GET /transaction?perPage=25
```

```js
const data = await ctx.data.venueGet({ provider: 'paystack', path: '/transaction', params: { perPage: '25' } })
```

### `customers` — Customers.

```
GET /customer?perPage=25
```

```js
const data = await ctx.data.venueGet({ provider: 'paystack', path: '/customer', params: { perPage: '25' } })
```

## Notes

- Credentials: API key. Get them at https://dashboard.paystack.com/#/settings/developers
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
