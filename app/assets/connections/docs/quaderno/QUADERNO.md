# Quaderno

Quaderno invoices and taxes. Official API of quaderno.io.

**Keyed, read-only.** The user connects their own Quaderno credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'quaderno', path, params })` — `path` is the REST path on `https://<account>.quadernoapp.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's account (xxx.quadernoapp.com) by the server — keep it literal.

## Endpoints

### `invoices` — Search invoices.

```
GET /api/invoices?q={query}
```

- `query` (default `''`) — Search text. e.g. `Acme`

```js
const data = await ctx.data.venueGet({ provider: 'quaderno', path: '/api/invoices', params: { q: 'Acme' } })
```

### `contacts` — Contacts.

```
GET /api/contacts
```

```js
const data = await ctx.data.venueGet({ provider: 'quaderno', path: '/api/contacts' })
```

## Notes

- Credentials: Account (xxx.quadernoapp.com) + API key. Get them at https://quadernoapp.com/settings/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
