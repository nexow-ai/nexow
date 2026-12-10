# InfoJobs

InfoJobs job offers in Spain. Official API of infojobs.net.

**Keyed, read-only.** The user connects their own InfoJobs credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'infojobs', path, params })` — `path` is the REST path on `https://api.infojobs.net`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `search` — Search offers.

```
GET /api/9/offer?q={query}&maxResults=15
```

- `query` (required) — Search text. e.g. `almacén Zaragoza`

```js
const data = await ctx.data.venueGet({ provider: 'infojobs', path: '/api/9/offer', params: { q: 'almacén Zaragoza', maxResults: '15' } })
```

## Notes

- Credentials: Client ID + Client secret. Get them at https://developer.infojobs.net/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
