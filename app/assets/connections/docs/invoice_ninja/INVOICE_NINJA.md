# Invoice Ninja

Invoice Ninja invoices, clients and payments. Official API of invoiceninja.com.

**Keyed, read-only.** The user connects their own Invoice Ninja credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'invoice_ninja', path, params })` — `path` is the REST path on `https://invoicing.co`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `invoices` — Latest invoices.

```
GET /api/v1/invoices?per_page=25&sort=date|desc
```

```js
const data = await ctx.data.venueGet({ provider: 'invoice_ninja', path: '/api/v1/invoices', params: { per_page: '25', sort: 'date|desc' } })
```

### `clients` — Search clients.

```
GET /api/v1/clients?filter={query}&per_page=25
```

- `query` (default `''`) — Name. e.g. `Acme`

```js
const data = await ctx.data.venueGet({ provider: 'invoice_ninja', path: '/api/v1/clients', params: { filter: 'Acme', per_page: '25' } })
```

### `payments` — Latest payments.

```
GET /api/v1/payments?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'invoice_ninja', path: '/api/v1/payments', params: { per_page: '25' } })
```

## Notes

- Credentials: API key. Get them at https://invoicing.co/#/settings/integrations/api_tokens
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
