# Nominatim (OpenStreetMap geocoding)

**Keyless** forward and reverse geocoding on OpenStreetMap data — place/address text to
coordinates and back. An **OPEN-DATA** venue: a widget reads it with `ctx.data.http({ url })`
only. The natural companion to `ctx.map` (Leaflet) and to APIs that want lat/lon
(e.g. Open-Meteo weather).

## Endpoints

```
GET https://nominatim.openstreetmap.org/search?q=<free text>&format=jsonv2&limit=5&addressdetails=1
GET https://nominatim.openstreetmap.org/search?street=…&city=…&country=…&postalcode=…&format=jsonv2   (structured)
GET https://nominatim.openstreetmap.org/reverse?lat=<lat>&lon=<lon>&format=jsonv2
```

Always pass `format=jsonv2`.

## Response shape

```json
// search — an ARRAY (empty [] when nothing matched):
[ { "place_id": 240109189,
    "lat": "48.8582602", "lon": "2.2944991",
    "name": "Eiffel Tower", "display_name": "Eiffel Tower, 5, Avenue Anatole France, …, France",
    "category": "tourism", "type": "attraction", "importance": 0.83,
    "address": { "attraction": "Eiffel Tower", "road": "Avenue Anatole France",
                 "city": "Paris", "postcode": "75007", "country": "France", "country_code": "fr" },
    "boundingbox": ["48.8574753", "48.8590453", "2.2933119", "2.2956897"] } ]

// reverse — ONE object of the same shape (not an array).
```

## Gotchas

- **`lat`/`lon` are STRINGS** — `Number(hit.lat)` before doing math or handing them to
  Leaflet; same for every `boundingbox` entry.
- `boundingbox` order is `[minLat, maxLat, minLon, maxLon]`; Leaflet's `fitBounds` wants
  `[[minLat, minLon], [maxLat, maxLon]]` — reorder it.
- `address` keys vary by place type: a village has `village` not `city`, a city may have
  `town`… read `address.city ?? address.town ?? address.village ?? name`.
- Reverse answers `{ "error": "Unable to geocode" }` (status 200) for the open ocean —
  check for `.error` too, not just status.

## Usage policy (matters!)

OSM's Nominatim is volunteer-run: **max 1 request/second**, no bulk geocoding, and results
must be cached. The proxy already sends the required identifying User-Agent; you must keep
request volume tiny — geocode once per user action (`cacheSeconds: 300`), NEVER on a poll
loop or per map tile/marker. For bulk needs, geocode the fixed list once and keep it in
`ctx.state`.
