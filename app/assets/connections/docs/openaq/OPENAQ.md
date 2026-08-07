# OpenAQ

**Keyed** (free) air-quality measurements from government and research monitors worldwide —
locations, sensors, PM2.5/PM10/ozone/NO2 readings. No candle data of its own — a widget reads
it with `ctx.data.venueGet({ provider: 'openaq', path, params })` only.

## Auth

OpenAQ v3 requires the key as an **`X-API-Key` HTTP header** — it has no query-param
alternative, which is exactly why this venue has its **own** server proxy
(`server/api/connections/openaq.post.ts`) rather than using the generic keyless
`ctx.data.http()` path: that shared proxy only forwards `Accept`/`Accept-Language`/
`User-Agent` headers (see `server/utils/openHttp.ts`) and can never set a custom auth header.
OpenAQ's proxy attaches the connected key server-side as the `X-API-Key` header on every
request — a widget never sees or sends the key itself.

## Endpoints

Call with `ctx.data.venueGet({ provider: 'openaq', path: '/v3/...', params: {...} })` — `path`
must start with `/v3/` (the proxy's allow-list):

```
path: /v3/locations                              params: { coordinates?: '<lat>,<lon>', radius?: <meters>, limit?: 100 }
path: /v3/locations/{id}
path: /v3/sensors/{sensorsId}/measurements
path: /v3/sensors/{sensorsId}/measurements/hourly
path: /v3/sensors/{sensorsId}/measurements/daily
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

- No crypto/currency data — purely environmental sensor readings.
- `value` can be negative (sensor noise/calibration) — don't assume `>= 0`.
