# Apollo.io

Search people and companies in Apollo's sales database. Official API of apollo.io.

**Keyed, read-only.** The user connects their own Apollo.io credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'apollo', path, params })` — `path` is the REST path on `https://api.apollo.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: POST `/api/v1/mixed_companies/search` (a read query; JSON body as `params.body = JSON.stringify({...})`), POST `/api/v1/mixed_people/search` (a read query; JSON body as `params.body = JSON.stringify({...})`). Anything else is refused by the proxy (no writes).

## Endpoints

### `people` — Search people by keywords (title, company…).

```
POST /api/v1/mixed_people/search
```

- `query` (required) — Search text. e.g. `CTO fintech Madrid`

```js
const data = await ctx.data.venueGet({ provider: 'apollo', path: '/api/v1/mixed_people/search', params: { body: JSON.stringify({"q_keywords":"CTO fintech Madrid","per_page":10}) } })
```

### `companies` — Search companies by name.

```
POST /api/v1/mixed_companies/search
```

- `query` (required) — Search text. e.g. `Glovo`

```js
const data = await ctx.data.venueGet({ provider: 'apollo', path: '/api/v1/mixed_companies/search', params: { body: JSON.stringify({"q_organization_name":"Glovo","per_page":10}) } })
```

## Notes

- Credentials: API key. Get them at https://developer.apollo.io/keys/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
