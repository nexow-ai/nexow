# Photon

Place autocomplete on OpenStreetMap. Official API of photon.komoot.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Places matching the text (with coordinates).

```
GET https://photon.komoot.io/api/?q={query}&limit=5
```

- `query` (required) — Search text. e.g. `Sagrada Familia`

```js
const res = await ctx.data.http({ url: `https://photon.komoot.io/api/?q=${encodeURIComponent('Sagrada Familia')}&limit=5`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "type": "FeatureCollection",
 "features": [
  {
   "type": "Feature",
   "properties": {
    "osm_type": "…",
    "osm_id": "…",
    "osm_key": "…",
    "osm_value": "…",
    "type": "…",
    "name": "…",
    "state": "…",
    "country": "…",
    "countrycode": "…",
    "extra": "…",
    "extent": "…"
   },
   "geometry": {
    "type": "…",
    "coordinates": "…"
   }
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
