# OpenCorporates

The world's largest open database of companies (business registers). Official API of opencorporates.com.

**Keyed, read-only.** The user connects their own OpenCorporates credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'opencorporates', path, params })` — `path` is the REST path on `https://api.opencorporates.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v0.4/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search companies (name, number, jurisdiction, status).

```
GET /v0.4/companies/search?q={query}&per_page=15
```

- `query` (required) — Search text. e.g. `Inditex`

```js
const data = await ctx.data.venueGet({ provider: 'opencorporates', path: '/v0.4/companies/search', params: { q: 'Inditex', per_page: '15' } })
```

## Notes

- Credentials: API key. Get them at https://opencorporates.com/api_accounts/new
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
