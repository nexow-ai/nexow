# Moneybird

Moneybird invoices and contacts. Official API of moneybird.com.

**Keyed, read-only.** The user connects their own Moneybird credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'moneybird', path, params })` — `path` is the REST path on `https://moneybird.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's administration id by the server — keep it literal.

## Endpoints

### `invoices` — Latest sales invoices.

```
GET /api/v2/{account}/sales_invoices.json?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'moneybird', path: '/api/v2/{account}/sales_invoices.json', params: { per_page: '25' } })
```

### `contacts` — Search contacts.

```
GET /api/v2/{account}/contacts.json?query={query}
```

- `query` (default `''`) — Name. e.g. `Acme`

```js
const data = await ctx.data.venueGet({ provider: 'moneybird', path: '/api/v2/{account}/contacts.json', params: { query: 'Acme' } })
```

## Notes

- Credentials: Administration ID + API key. Get them at https://moneybird.com/user/applications/new
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
