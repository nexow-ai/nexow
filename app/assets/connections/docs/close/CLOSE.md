# Close

Close CRM leads and opportunities. Official API of close.com.

**Keyed, read-only.** The user connects their own Close credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'close', path, params })` — `path` is the REST path on `https://api.close.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `leads` — Search leads.

```
GET /api/v1/lead/?query={query}&_limit=20
```

- `query` (default `''`) — Search text. e.g. `acme`

```js
const data = await ctx.data.venueGet({ provider: 'close', path: '/api/v1/lead/', params: { query: 'acme', _limit: '20' } })
```

### `opportunities` — Opportunities.

```
GET /api/v1/opportunity/?_limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'close', path: '/api/v1/opportunity/', params: { _limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://app.close.com/settings/developer/api-keys/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
