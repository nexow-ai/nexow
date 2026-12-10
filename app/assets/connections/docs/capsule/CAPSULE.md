# Capsule CRM

Capsule contacts and opportunities. Official API of capsulecrm.com.

**Keyed, read-only.** The user connects their own Capsule CRM credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'capsule', path, params })` — `path` is the REST path on `https://api.capsulecrm.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search people and organisations.

```
GET /api/v2/parties/search?q={query}
```

- `query` (required) — Search text. e.g. `acme`

```js
const data = await ctx.data.venueGet({ provider: 'capsule', path: '/api/v2/parties/search', params: { q: 'acme' } })
```

### `opportunities` — Opportunities.

```
GET /api/v2/opportunities?perPage=25
```

```js
const data = await ctx.data.venueGet({ provider: 'capsule', path: '/api/v2/opportunities', params: { perPage: '25' } })
```

## Notes

- Credentials: API key. Get them at https://developer.capsulecrm.com/v2/overview/authentication
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
