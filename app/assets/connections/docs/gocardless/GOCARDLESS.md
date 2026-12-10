# GoCardless

Direct debit: GoCardless payments, customers and mandates. Official API of gocardless.com.

**Keyed, read-only.** The user connects their own GoCardless credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'gocardless', path, params })` — `path` is the REST path on `https://api.gocardless.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/customers`…, GET `/mandates`…, GET `/payments`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `payments` — Latest payments.

```
GET /payments?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'gocardless', path: '/payments', params: { limit: '25' } })
```

### `customers` — Customers.

```
GET /customers?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'gocardless', path: '/customers', params: { limit: '25' } })
```

### `mandates` — Mandates.

```
GET /mandates?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'gocardless', path: '/mandates', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://manage.gocardless.com/developers/access-tokens/create
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
