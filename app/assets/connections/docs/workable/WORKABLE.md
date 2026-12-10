# Workable

Workable jobs and candidates. Official API of workable.com.

**Keyed, read-only.** The user connects their own Workable credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'workable', path, params })` — `path` is the REST path on `https://<account>.workable.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/spi/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's subdomain (xxx.workable.com) by the server — keep it literal.

## Endpoints

### `jobs` — Published jobs.

```
GET /spi/v3/jobs?state=published
```

```js
const data = await ctx.data.venueGet({ provider: 'workable', path: '/spi/v3/jobs', params: { state: 'published' } })
```

### `candidates` — Latest candidates.

```
GET /spi/v3/candidates?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'workable', path: '/spi/v3/candidates', params: { limit: '25' } })
```

## Notes

- Credentials: Subdomain (xxx.workable.com) + API key. Get them at https://help.workable.com/hc/en-us/articles/115015785428
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
