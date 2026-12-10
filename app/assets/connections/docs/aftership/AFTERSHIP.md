# AfterShip

Parcel tracking across 1,000+ carriers. Official API of aftership.com.

**Keyed, read-only.** The user connects their own AfterShip credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'aftership', path, params })` — `path` is the REST path on `https://api.aftership.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/tracking/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `trackings` — Your tracked parcels and their status.

```
GET /tracking/2025-01/trackings?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'aftership', path: '/tracking/2025-01/trackings', params: { limit: '25' } })
```

## Notes

- Credentials: API key. Get them at https://admin.aftership.com/settings/api-keys
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
