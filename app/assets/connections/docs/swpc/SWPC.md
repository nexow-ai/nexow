# NOAA Space Weather

Space weather: Kp index of geomagnetic storms and auroras. Official API of swpc.noaa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `kp` — Planetary K-index, last days.

```
GET https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json
```

```js
const res = await ctx.data.http({ url: `https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "time_tag": "2026-12-03T00:00:00",
  "Kp": 1,
  "a_running": 4,
  "station_count": 8
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
