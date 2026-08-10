# Overpass (OpenStreetMap)

Query OpenStreetMap's raw feature database: every node, way and relation matching a tag
filter inside an area. Keyless, no registration.

`nominatim` answers *"where is this one place"*. Overpass answers *"give me every place
matching this filter in this area"* — every hospital in a city, every embassy, every
border crossing, a building outline. That is the layer a map widget usually needs beyond
the basemap.

## Endpoint

Overpass QL does not fit in a query string for anything real, so **POST it**:

```js
const ql = `
[out:json][timeout:25];
area["ISO3166-1"="ES"][admin_level=2]->.a;
node["amenity"="hospital"](area.a);
out center 500;
`
const res = await ctx.data.http({
  url: 'https://overpass-api.de/api/interpreter',
  method: 'POST',
  body: ql,
  headers: { 'content-type': 'text/plain' },
  timeoutMs: 30000,
  cacheSeconds: 3600      // OSM changes slowly; a fair-use endpoint expects you to cache
})
```

Response is `{ elements: [ { type, id, lat, lon, tags } ] }`.

## The four rules that decide whether your query works

1. **Always start `[out:json][timeout:25];`** — without `out:json` you get XML back, and
   `res.data` will be null.
2. **Always end with `out center;`, not `out geom;`** unless you genuinely need the full
   polygon. `out center` returns one `lat`/`lon` per feature; `out geom` returns every
   node of every way and is what turns a 200 KB answer into a 50 MB one that exceeds the
   response cap.
3. **Always bound the query** to a bbox or an area. An unbounded planet-wide query times
   out — it does not return partial results.
4. **Cap it** — `out center 1000;` — so a surprisingly popular tag cannot blow the cap.

## Bounding

By bbox (south, west, north, east — note the order):

```
node["amenity"="hospital"](40.3,-3.9,40.6,-3.5);
out center 500;
```

By named area, resolved from an admin boundary:

```
area["name"="Madrid"]["admin_level"="8"]->.a;
node["amenity"="hospital"](area.a);
out center 500;
```

Or resolve the place with `nominatim` first and use the `boundingbox` it returns — more
reliable than guessing an `admin_level`, which varies by country.

## Element types

`node` (a point), `way` (a line or closed area), `relation` (a grouping). Query all three
at once with a union, and let `out center` flatten them to points:

```
(
  node["amenity"="hospital"](area.a);
  way["amenity"="hospital"](area.a);
  relation["amenity"="hospital"](area.a);
);
out center 500;
```

`way` and `relation` results carry `center: { lat, lon }` rather than top-level
`lat`/`lon` — read `el.lat ?? el.center?.lat`.

## Common tags

| Want | Filter |
|---|---|
| Hospitals | `["amenity"="hospital"]` |
| Schools | `["amenity"="school"]` |
| Embassies | `["office"="diplomatic"]` |
| Police | `["amenity"="police"]` |
| Airports | `["aeroway"="aerodrome"]` |
| Rail stations | `["railway"="station"]` |
| Borders | `["boundary"="administrative"]` |
| Power plants | `["power"="plant"]` |
| Any named place | `["place"~"city\|town\|village"]` |

Browse tags at <https://taginfo.openstreetmap.org> — a guessed tag returns zero elements
silently, which is indistinguishable from "there are none".

## Etiquette

Shared, donated infrastructure with no key and a real fair-use policy. Cache aggressively
(`cacheSeconds: 3600`+), never poll, and keep queries bounded. A widget that re-queries
Overpass on every render is the thing that gets an IP range blocked.
