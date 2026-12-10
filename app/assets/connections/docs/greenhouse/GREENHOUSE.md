# Greenhouse

Greenhouse candidates and hiring processes. Official API of greenhouse.io.

**Keyed, read-only.** The user connects their own Greenhouse credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'greenhouse', path, params })` — `path` is the REST path on `https://harvest.greenhouse.io`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `candidates` — Latest candidates.

```
GET /v1/candidates?per_page=25
```

```js
const data = await ctx.data.venueGet({ provider: 'greenhouse', path: '/v1/candidates', params: { per_page: '25' } })
```

### `jobs` — Open jobs.

```
GET /v1/jobs?status=open
```

```js
const data = await ctx.data.venueGet({ provider: 'greenhouse', path: '/v1/jobs', params: { status: 'open' } })
```

## Notes

- Credentials: API key. Get them at https://support.greenhouse.io/hc/en-us/articles/202842799
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
