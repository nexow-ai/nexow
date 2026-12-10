# Zendesk

Zendesk tickets, users and search. Official API of zendesk.com.

**Keyed, read-only.** The user connects their own Zendesk credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'zendesk', path, params })` — `path` is the REST path on `https://<account>.zendesk.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's subdomain (xxx.zendesk.com) by the server — keep it literal.

## Endpoints

### `search` — Search tickets, users and organizations (Zendesk search syntax).

```
GET /api/v2/search.json?query={query}&per_page=25
```

- `query` (required) — Search text. e.g. `status:open type:ticket`

```js
const data = await ctx.data.venueGet({ provider: 'zendesk', path: '/api/v2/search.json', params: { query: 'status:open type:ticket', per_page: '25' } })
```

### `tickets` — Latest tickets.

```
GET /api/v2/tickets.json?sort_by=created_at&sort_order=desc&per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'zendesk', path: '/api/v2/tickets.json', params: { sort_by: 'created_at', sort_order: 'desc', per_page: '25' } })
```

## Notes

- Credentials: Subdomain (xxx.zendesk.com) + Email + API token. Get them at https://support.zendesk.com/hc/en-us/articles/4408889192858
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
