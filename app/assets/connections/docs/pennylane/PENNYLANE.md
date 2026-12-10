# Pennylane

Customer and supplier invoices in Pennylane. Official API of pennylane.com.

**Keyed, read-only.** The user connects their own Pennylane credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pennylane', path, params })` — `path` is the REST path on `https://app.pennylane.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `invoices` — Latest customer invoices.

```
GET /api/external/v2/customer_invoices?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'pennylane', path: '/api/external/v2/customer_invoices', params: { limit: '25' } })
```

### `supplier_invoices` — Latest supplier invoices.

```
GET /api/external/v2/supplier_invoices?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'pennylane', path: '/api/external/v2/supplier_invoices', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://help.pennylane.com/en/articles/18773-create-an-api-token
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
