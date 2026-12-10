# Where the ISS at?

Current position of the International Space Station. Official API of wheretheiss.at.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `position` — ISS latitude, longitude, altitude and velocity now.

```
GET https://api.wheretheiss.at/v1/satellites/25544
```

```js
const res = await ctx.data.http({ url: `https://api.wheretheiss.at/v1/satellites/25544`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "name": "iss",
 "id": 25544,
 "latitude": -40.62447038681,
 "longitude": 124.04699486307,
 "altitude": 433.01382353646,
 "velocity": 27540.962217716,
 "visibility": "daylight",
 "footprint": 4573.0880723806,
 "timestamp": 1796900861,
 "daynum": 2461384.963669,
 "solar_lat": -22.930863218639,
 "solar_lon": 11.265425565195,
 "units": "kilometers"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
