# sevDesk

sevDesk invoices and contacts. Official API of sevdesk.de.

**Keyed, read-only.** The user connects their own sevDesk credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sevdesk', path, params })` — `path` is the REST path on `https://my.sevdesk.de`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `invoices` — Latest invoices.

```
GET /api/v1/Invoice?limit=25&embed=contact
```

```js
const data = await ctx.data.venueGet({ provider: 'sevdesk', path: '/api/v1/Invoice', params: { limit: '25', embed: 'contact' } })
```

### `contacts` — Contacts.

```
GET /api/v1/Contact?limit=50
```

```js
const data = await ctx.data.venueGet({ provider: 'sevdesk', path: '/api/v1/Contact', params: { limit: '50' } })
```

## Notes

- Credentials: API key. Get them at https://my.sevdesk.de/admin/userManagement
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
