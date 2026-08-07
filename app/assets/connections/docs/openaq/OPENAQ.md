# OpenAQ

**Keyed** (free) air-quality measurements from government and research monitors worldwide —
locations, sensors, PM2.5/PM10/ozone/NO2 readings. An **OPEN-DATA** venue: a widget reads it
with `ctx.data.http({ url })` only.

## Auth — currently cannot be authenticated through ctx.data.http()

OpenAQ v3 requires the key as an **`X-API-Key` HTTP header** — it has no query-param
alternative. The shared open-data proxy behind `ctx.data.http()` only forwards
`Accept`/`Accept-Language`/`User-Agent` headers (see `server/utils/openHttp.ts`) and never
attaches a stored connection's credential itself, so a widget genuinely **cannot** set
`X-API-Key` on a request. Connecting an OpenAQ key today only proves the key is non-empty at
connect time (the adapter does not even ping the API to validate it, for this exact reason) —
it does not make authenticated calls reachable from generated widget code. Treat this venue's
API as effectively unusable via `ctx.data.http()` until a credentialed proxy route exists for
it; don't build a widget whose data depends on it working.

## Endpoints (for reference — see Auth above)

```
GET https://api.openaq.org/v3/locations?coordinates=<lat>,<lon>&radius=<meters>&limit=100
GET https://api.openaq.org/v3/locations/{id}
GET https://api.openaq.org/v3/sensors/{sensorsId}/measurements
GET https://api.openaq.org/v3/sensors/{sensorsId}/measurements/hourly
GET https://api.openaq.org/v3/sensors/{sensorsId}/measurements/daily
```

## Response shape

```json
{ "meta": { "page": 1, "limit": 100, "found": 42 },
  "results": [
    { "id": 2178, "name": "Los Angeles - N. Main Street",
      "coordinates": { "latitude": 34.06, "longitude": -118.23 },
      "country": { "code": "US", "name": "United States" },
      "sensors": [ { "id": 4001, "parameter": { "name": "pm25", "units": "µg/m³" } } ] } ] }

// a measurement:
{ "value": 12.4, "parameter": { "name": "pm25", "units": "µg/m³" },
  "datetime": { "utc": "2026-08-07T10:00:00Z", "local": "2026-08-07T03:00:00-07:00" },
  "coordinates": { "latitude": 34.06, "longitude": -118.23 } }
```

## Gotchas

- If the auth story above ever changes (a proxy route lands), note: no crypto/currency data,
  purely environmental sensor readings; `value` can be negative (sensor noise/calibration) —
  don't assume `>= 0`.
