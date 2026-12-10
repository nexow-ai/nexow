# Shippo

Shipments, labels and tracking with Shippo. Official API of goshippo.com.

**Keyed, read-only.** The user connects their own Shippo credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'shippo', path, params })` — `path` is the REST path on `https://api.goshippo.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/shipments`…, GET `/tracks/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `track` — Tracking status of a parcel.

```
GET /tracks/{carrier}/{tracking}
```

- `carrier` (required) — Carrier token: usps, ups, fedex, dhl_express, correos_espana…. e.g. `usps`
- `tracking` (required) — Tracking number. e.g. `9205590164917312751089`

```js
const data = await ctx.data.venueGet({ provider: 'shippo', path: '/tracks/usps/9205590164917312751089' })
```

### `shipments` — Latest shipments.

```
GET /shipments/?results=25
```

```js
const data = await ctx.data.venueGet({ provider: 'shippo', path: '/shipments/', params: { results: '25' } })
```

## Notes

- Credentials: API key. Get them at https://apps.goshippo.com/settings/api
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
