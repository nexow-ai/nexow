# Gorgias

Store customer service tickets in Gorgias. Official API of gorgias.com.

**Keyed, read-only.** The user connects their own Gorgias credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'gorgias', path, params })` — `path` is the REST path on `https://<account>.gorgias.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's domain (xxx.gorgias.com) by the server — keep it literal.

## Endpoints

### `tickets` — Latest tickets.

```
GET /api/tickets?limit=30&order_by=created_datetime:desc
```

```js
const data = await ctx.data.venueGet({ provider: 'gorgias', path: '/api/tickets', params: { limit: '30', order_by: 'created_datetime:desc' } })
```

## Notes

- Credentials: Domain (xxx.gorgias.com) + Email + API key. Get them at https://docs.gorgias.com/en-US/rest-api-208286
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
