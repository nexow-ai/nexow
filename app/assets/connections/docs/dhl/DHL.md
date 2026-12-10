# DHL

Official DHL shipment tracking (Express, Parcel, eCommerce). Official API of dhl.com.

**Keyed, read-only.** The user connects their own DHL credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'dhl', path, params })` — `path` is the REST path on `https://api-eu.dhl.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/track/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `track` — Status and events of a DHL shipment.

```
GET /track/shipments?trackingNumber={tracking}
```

- `tracking` (required) — Tracking number. e.g. `00340434292135100186`

```js
const data = await ctx.data.venueGet({ provider: 'dhl', path: '/track/shipments', params: { trackingNumber: '00340434292135100186' } })
```

## Notes

- Credentials: API key. Get them at https://developer.dhl.com/api-reference/shipment-tracking
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
