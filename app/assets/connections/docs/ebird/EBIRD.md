# eBird

Recent bird sightings by region. Official API of ebird.org.

**Keyed, read-only.** The user connects their own eBird credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'ebird', path, params })` — `path` is the REST path on `https://api.ebird.org`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v2/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `recent` — Recent observations in a region.

```
GET /v2/data/obs/{region}/recent?maxResults=20
```

- `region` (required) — Region code. e.g. `ES-MD`

```js
const data = await ctx.data.venueGet({ provider: 'ebird', path: '/v2/data/obs/ES-MD/recent', params: { maxResults: '20' } })
```

## Notes

- Credentials: API key. Get them at https://ebird.org/api/keygen
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
