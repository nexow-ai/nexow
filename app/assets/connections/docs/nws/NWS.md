# US National Weather Service

Official US weather alerts. Official API of weather.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `alerts` — Active weather alerts in a US state (two letters).

```
GET https://api.weather.gov/alerts/active?area={state}
```

- `state` (required) — US state code. e.g. `FL`

```js
const res = await ctx.data.http({ url: `https://api.weather.gov/alerts/active?area=${encodeURIComponent('FL')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "@context": [
  "https://geojson.org/geojson-ld/geojson-context.jsonld"
 ],
 "type": "FeatureCollection",
 "features": [
  {
   "id": "https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.a7e…",
   "type": "Feature",
   "geometry": null,
   "properties": {
    "@id": "…",
    "@type": "…",
    "id": "…",
    "areaDesc": "…",
    "geocode": "…",
    "affectedZones": "…",
    "references": "…",
    "sent": "…",
    "effective": "…",
    "onset": "…",
    "expires": "…",
    "ends": "…",
    "status": "…",
    "messageType": "…"
   }
  }
 ],
 "title": "Current watches, warnings, and advisories for Florida",
 "updated": "2026-12-10T11:05:46+00:00"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
