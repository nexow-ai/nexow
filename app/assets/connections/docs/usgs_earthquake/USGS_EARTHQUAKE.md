# USGS Earthquakes

**Keyless** live and historical earthquake data from the US Geological Survey, worldwide
coverage, GeoJSON. An **OPEN-DATA** venue: a widget reads it with `ctx.data.http({ url })`
only. Pairs naturally with a Leaflet map via `ctx.map`.

## Endpoints

```
// Rolling summary feeds (fixed windows, updated every minute):
GET https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/<severity>_<window>.geojson
    severity ∈ significant | 4.5 | 2.5 | 1.0 | all      window ∈ hour | day | week | month
    e.g. …/summary/4.5_day.geojson   …/summary/all_hour.geojson   …/summary/significant_month.geojson

// Query API (arbitrary filters):
GET https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson
      &starttime=2026-08-01&endtime=2026-08-07&minmagnitude=5
      [&latitude=<lat>&longitude=<lon>&maxradiuskm=500] [&orderby=time|magnitude] [&limit=200]
```

`format=geojson` is required on the query API — without it the endpoint answers QuakeML
**XML** with status 200, so `data` comes back `null` and only `text` is populated.

**Mind the 512 KB response cap.** `ctx.data.http` truncates any body over 512 KB, and a
truncated GeoJSON no longer parses — you get `status: 200` with `data: null`, which reads
like "no earthquakes" but is really "too big". Measured 2026-08-07:
`all_month` ≈ **7.5 MB (always fails)**, `4.5_month` ≈ 455 KB (barely fits — will break in
an active month), `all_day` ≈ 197 KB, `2.5_day` ≈ 29 KB. Prefer a tighter feed, or the
query API with `minmagnitude` + `limit`.

## Response shape (GeoJSON)

```json
{ "metadata": { "generated": 1754500000000, "count": 12 },
  "features": [
    { "id": "us7000abcd",
      "properties": { "mag": 5.8, "place": "42 km SW of Tokyo, Japan",
                      "time": 1754498112340, "updated": 1754498500000,
                      "tsunami": 0, "sig": 517, "url": "https://earthquake.usgs.gov/…", "title": "M 5.8 - …" },
      "geometry": { "type": "Point", "coordinates": [139.1, 35.2, 41.5] } }
  ] }
```

## Gotchas

- `properties.time` is unix **milliseconds** — `new Date(time)` directly; divide by 1000
  only if you need unix seconds.
- `geometry.coordinates` is **[longitude, latitude, depth_km]** — LON FIRST. Leaflet wants
  `[lat, lon]`, so swap: `L.circle([c[1], c[0]], …)`.
- `mag` can be **null** on very fresh events — guard before `.toFixed()`.
- Scale marker size by magnitude **exponentially** (energy ~10^1.5mag), e.g.
  `radius = Math.pow(2, mag) * 1000` meters, or the map reads flat.

## Limits

Keyless, no quota for reasonable use; feeds regenerate every 60 s — `cacheSeconds: 60`
when polling a live map, and don't poll the query API faster than the feeds update.
