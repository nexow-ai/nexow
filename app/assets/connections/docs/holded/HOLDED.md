# Holded

Holded invoices, contacts, products with stock and expenses. Official API of holded.com.

**Keyed, read-only.** The user connects their own Holded credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'holded', path, params })` — `path` is the REST path on `https://api.holded.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `invoices` — Latest sales invoices.

```
GET /api/invoicing/v1/documents/invoice
```

```js
const data = await ctx.data.venueGet({ provider: 'holded', path: '/api/invoicing/v1/documents/invoice' })
```

### `contacts` — Contacts (customers, suppliers).

```
GET /api/invoicing/v1/contacts
```

```js
const data = await ctx.data.venueGet({ provider: 'holded', path: '/api/invoicing/v1/contacts' })
```

### `products` — Products with stock and prices.

```
GET /api/invoicing/v1/products
```

```js
const data = await ctx.data.venueGet({ provider: 'holded', path: '/api/invoicing/v1/products' })
```

### `purchases` — Purchase invoices (expenses).

```
GET /api/invoicing/v1/documents/purchase
```

```js
const data = await ctx.data.venueGet({ provider: 'holded', path: '/api/invoicing/v1/documents/purchase' })
```

## Notes

- Credentials: API key. Get them at https://app.holded.com/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
