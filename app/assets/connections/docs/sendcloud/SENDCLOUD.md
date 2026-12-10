# Sendcloud

Sendcloud parcels and tracking. Official API of sendcloud.com.

**Keyed, read-only.** The user connects their own Sendcloud credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'sendcloud', path, params })` — `path` is the REST path on `https://panel.sendcloud.sc`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/api/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `parcels` — Latest parcels.

```
GET /api/v2/parcels?limit=25
```

```js
const data = await ctx.data.venueGet({ provider: 'sendcloud', path: '/api/v2/parcels', params: { limit: '25' } })
```

### `tracking` — Tracking of a parcel.

```
GET /api/v2/tracking/{tracking}
```

- `tracking` (required) — Tracking number. e.g. `3SYZXG132912330`

```js
const data = await ctx.data.venueGet({ provider: 'sendcloud', path: '/api/v2/tracking/3SYZXG132912330' })
```

## Notes

- Credentials: Public key + Secret key. Get them at https://support.sendcloud.com/hc/en-us/articles/360024967112
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
