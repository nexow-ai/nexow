# Teamtailor

Teamtailor jobs and candidates. Official API of teamtailor.com.

**Keyed, read-only.** The user connects their own Teamtailor credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'teamtailor', path, params })` — `path` is the REST path on `https://api.teamtailor.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `jobs` — Jobs.

```
GET /v1/jobs
```

```js
const data = await ctx.data.venueGet({ provider: 'teamtailor', path: '/v1/jobs' })
```

### `candidates` — Candidates.

```
GET /v1/candidates?page[size]=25
```

```js
const data = await ctx.data.venueGet({ provider: 'teamtailor', path: '/v1/candidates', params: { 'page[size]': '25' } })
```

## Notes

- Credentials: API key. Get them at https://support.teamtailor.com/en/articles/112305
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
