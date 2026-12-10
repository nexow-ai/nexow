# Sunrise Sunset

Sunrise, sunset and daylight hours. Official API of sunrise-sunset.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `times` — Sunrise and sunset (UTC) at a point on a date (YYYY-MM-DD or today).

```
GET https://api.sunrise-sunset.org/json?lat={lat}&lng={lon}&date={date}&formatted=0
```

- `lat` (required) — Latitude. e.g. `40.4168`
- `lon` (required) — Longitude. e.g. `-3.7038`
- `date` (default `today`) — Date. e.g. `today`

```js
const res = await ctx.data.http({ url: `https://api.sunrise-sunset.org/json?lat=${encodeURIComponent('40.4168')}&lng=${encodeURIComponent('-3.7038')}&date=${encodeURIComponent('today')}&formatted=0`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "results": {
  "sunrise": "2026-12-10T07:26:52+00:00",
  "sunset": "2026-12-10T16:48:19+00:00",
  "solar_noon": "2026-12-10T12:07:35+00:00",
  "day_length": 33687,
  "civil_twilight_begin": "2026-12-10T06:56:22+00:00",
  "civil_twilight_end": "2026-12-10T17:18:49+00:00",
  "nautical_twilight_begin": "2026-12-10T06:22:13+00:00",
  "nautical_twilight_end": "2026-12-10T17:52:57+00:00",
  "astronomical_twilight_begin": "2026-12-10T05:49:08+00:00",
  "astronomical_twilight_end": "2026-12-10T18:26:02+00:00"
 },
 "status": "OK",
 "tzid": "UTC"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
