# Alegra

Alegra invoices, contacts and inventory. Official API of alegra.com.

**Keyed, read-only.** The user connects their own Alegra credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'alegra', path, params })` — `path` is the REST path on `https://api.alegra.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `invoices` — Latest invoices.

```
GET /api/v1/invoices?limit=25&order_direction=DESC
```

```js
const data = await ctx.data.venueGet({ provider: 'alegra', path: '/api/v1/invoices', params: { limit: '25', order_direction: 'DESC' } })
```

### `items` — Products and services with stock.

```
GET /api/v1/items?limit=30
```

```js
const data = await ctx.data.venueGet({ provider: 'alegra', path: '/api/v1/items', params: { limit: '30' } })
```

### `contacts` — Search contacts.

```
GET /api/v1/contacts?query={query}&limit=30
```

- `query` (default `''`) — Name. e.g. `Acme`

```js
const data = await ctx.data.venueGet({ provider: 'alegra', path: '/api/v1/contacts', params: { query: 'Acme', limit: '30' } })
```

## Notes

- Credentials: Email + Token. Get them at https://app.alegra.com/configuration/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
