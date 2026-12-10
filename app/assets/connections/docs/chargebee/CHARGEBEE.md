# Chargebee

Chargebee subscriptions, customers and invoices. Official API of chargebee.com.

**Keyed, read-only.** The user connects their own Chargebee credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'chargebee', path, params })` — `path` is the REST path on `https://<account>.chargebee.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site (xxx.chargebee.com) by the server — keep it literal.

## Endpoints

### `subscriptions` — Subscriptions.

```
GET /api/v2/subscriptions?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'chargebee', path: '/api/v2/subscriptions', params: { limit: '25' } })
```

### `customers` — Customers.

```
GET /api/v2/customers?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'chargebee', path: '/api/v2/customers', params: { limit: '25' } })
```

### `invoices` — Latest invoices.

```
GET /api/v2/invoices?limit=25&sort_by[desc]=date
```

```js
const data = await ctx.data.venueGet({ provider: 'chargebee', path: '/api/v2/invoices', params: { limit: '25', 'sort_by[desc]': 'date' } })
```

## Notes

- Credentials: Site (xxx.chargebee.com) + API key. Get them at https://www.chargebee.com/docs/2.0/api_keys.html
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
