# OSRM

Driving distance and time between two points. Official API of project-osrm.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `route` — Driving route between two coordinates: distance (m) and duration (s).

```
GET https://router.project-osrm.org/route/v1/driving/{from_lon},{from_lat};{to_lon},{to_lat}?overview=false
```

- `from_lat` (required) — Start lat. e.g. `40.4168`
- `from_lon` (required) — Start lon. e.g. `-3.7038`
- `to_lat` (required) — End lat. e.g. `41.3874`
- `to_lon` (required) — End lon. e.g. `2.1686`

```js
const res = await ctx.data.http({ url: `https://router.project-osrm.org/route/v1/driving/${encodeURIComponent('-3.7038')},${encodeURIComponent('40.4168')};${encodeURIComponent('2.1686')},${encodeURIComponent('41.3874')}?overview=false`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": "Ok",
 "routes": [
  {
   "legs": [
    "…"
   ],
   "weight_name": "routability",
   "weight": 24637.4,
   "duration": 24637.4,
   "distance": 617695.2
  }
 ],
 "waypoints": [
  {
   "hint": "lmoLgHcPa4oXAAAAAAAAAGIBAAAAAAAAD1_PQAAAAACWZsRCAAAAABcAA…",
   "location": [
    "…"
   ],
   "name": "Calle de Tetuán",
   "distance": 89.74162447
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
