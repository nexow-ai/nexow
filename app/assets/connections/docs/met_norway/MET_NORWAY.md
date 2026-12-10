# MET Norway

Forecast from the Norwegian Meteorological Institute (yr.no), worldwide. Official API of met.no.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `forecast` — Hourly forecast at coordinates.

```
GET https://api.met.no/weatherapi/locationforecast/2.0/compact?lat={lat}&lon={lon}
```

- `lat` (required) — Latitude. e.g. `40.42`
- `lon` (required) — Longitude. e.g. `-3.70`

```js
const res = await ctx.data.http({ url: `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${encodeURIComponent('40.42')}&lon=${encodeURIComponent('-3.70')}`, headers: {"User-Agent":"Jarvis/1.0 (desktop assistant)"}, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "type": "Feature",
 "geometry": {
  "type": "Point",
  "coordinates": [
   -3.7
  ]
 },
 "properties": {
  "meta": {
   "updated_at": "2026-12-10T09:18:06Z",
   "units": {
    "air_pressure_at_sea_level": "…",
    "air_temperature": "…",
    "cloud_area_fraction": "…",
    "precipitation_amount": "…",
    "relative_humidity": "…",
    "wind_from_direction": "…",
    "wind_speed": "…"
   }
  },
  "timeseries": [
   {
    "time": "…",
    "data": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
