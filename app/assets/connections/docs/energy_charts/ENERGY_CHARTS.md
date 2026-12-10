# Energy-Charts

European day-ahead electricity prices. Official API of energy-charts.info.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `price` — Day-ahead electricity price (EUR/MWh) of a bidding zone (ES, DE-LU, FR, PT, IT-North…).

```
GET https://api.energy-charts.info/price?bzn={zone}
```

- `zone` (default `ES`) — Bidding zone. e.g. `ES`

```js
const res = await ctx.data.http({ url: `https://api.energy-charts.info/price?bzn=${encodeURIComponent('ES')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "license_info": "The data provided herein is for private and internal use …",
 "unix_seconds": [
  1796857200
 ],
 "price": [
  208.9
 ],
 "unit": "EUR / MWh",
 "deprecated": false
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
