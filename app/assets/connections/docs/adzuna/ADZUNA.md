# Adzuna

Job ads and salaries in 20 countries. Official API of adzuna.com.

**Keyed, read-only.** The user connects their own Adzuna credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'adzuna', path, params })` — `path` is the REST path on `https://api.adzuna.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search jobs.

```
GET /v1/api/jobs/{country}/search/1?what={query}&results_per_page=15
```

- `query` (required) — Search text. e.g. `logística`
- `country` (default `es`) — Country code. e.g. `es`

```js
const data = await ctx.data.venueGet({ provider: 'adzuna', path: '/v1/api/jobs/es/search/1', params: { what: 'logística', results_per_page: '15' } })
```

## Notes

- Credentials: App ID + App key. Get them at https://developer.adzuna.com/admin/applications
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
