# Reed

Search UK job offers on Reed. Official API of reed.co.uk.

**Keyed, read-only.** The user connects their own Reed credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'reed', path, params })` — `path` is the REST path on `https://www.reed.co.uk`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search jobs.

```
GET /api/1.0/search?keywords={query}&resultsToTake=15
```

- `query` (required) — Search text. e.g. `warehouse manager`

```js
const data = await ctx.data.venueGet({ provider: 'reed', path: '/api/1.0/search', params: { keywords: 'warehouse manager', resultsToTake: '15' } })
```

## Notes

- Credentials: API key. Get them at https://www.reed.co.uk/developers/jobseeker
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
