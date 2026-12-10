# CityBikes

Bike availability in 600 cities. Official API of citybik.es.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `network` — Stations and free bikes of a bike-share network by id (e.g. bicimad, bicing, velib).

```
GET https://api.citybik.es/v2/networks/{network}?fields=name,location,stations
```

- `network` (required) — Network id. e.g. `bicimad`

```js
const res = await ctx.data.http({ url: `https://api.citybik.es/v2/networks/${encodeURIComponent('bicimad')}?fields=name,location,stations`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "network": {
  "name": "BiciMAD",
  "location": {
   "latitude": 40.4168,
   "longitude": -3.7038,
   "city": "Madrid",
   "country": "ES"
  },
  "stations": [
   {
    "id": "…",
    "name": "…",
    "latitude": "…",
    "longitude": "…",
    "timestamp": "…",
    "free_bikes": "…",
    "empty_slots": "…",
    "extra": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
