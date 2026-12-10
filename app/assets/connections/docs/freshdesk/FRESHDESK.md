# Freshdesk

Freshdesk tickets and contacts. Official API of freshdesk.com.

**Keyed, read-only.** The user connects their own Freshdesk credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'freshdesk', path, params })` — `path` is the REST path on `https://<account>.freshdesk.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's domain (xxx.freshdesk.com) by the server — keep it literal.

## Endpoints

### `tickets` — Latest tickets.

```
GET /api/v2/tickets?per_page=30&order_by=created_at&order_type=desc
```

```js
const data = await ctx.data.venueGet({ provider: 'freshdesk', path: '/api/v2/tickets', params: { per_page: '30', order_by: 'created_at', order_type: 'desc' } })
```

### `contacts` — Find contacts by name.

```
GET /api/v2/contacts/autocomplete?term={query}
```

- `query` (required) — Search text. e.g. `ana`

```js
const data = await ctx.data.venueGet({ provider: 'freshdesk', path: '/api/v2/contacts/autocomplete', params: { term: 'ana' } })
```

## Notes

- Credentials: Domain (xxx.freshdesk.com) + API key. Get them at https://support.freshdesk.com/support/solutions/articles/215517
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
