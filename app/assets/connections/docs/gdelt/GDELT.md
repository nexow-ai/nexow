# GDELT

Worldwide news and event monitoring — machine-extracted from global media every 15
minutes, geocoded, across 100+ languages. Keyless, no registration.

Use it for **what is happening now and recently, and where**. For the canonical
historical record of a notable event, use `wikidata`; for systematic conflict coding,
use `acled`.

## Article search (DOC 2.0)

```
GET https://api.gdeltproject.org/api/v2/doc/doc
      ?query=<terms>&mode=artlist&format=json&maxrecords=250&timespan=7d
```

Returns `{ articles: [ { url, title, seendate, domain, sourcecountry, language, socialimage } ] }`.

- `timespan` accepts `15min`, `24h`, `7d`, `1m`, `3m` … Alternatively pass
  `startdatetime` / `enddatetime` as `YYYYMMDDHHMMSS` (UTC).
- `maxrecords` caps at **250** per call. Page by walking the date window backwards, not
  by an offset — there is no offset parameter.
- `seendate` is `YYYYMMDDTHHMMSSZ`. Parse it explicitly; `new Date()` does not accept it.
- `socialimage` is an external URL — wrap it with `ctx.image()` before using it as a src.

## Map-ready output (the reason to reach for GDELT)

The same query with `mode=artgeo&format=geojson` returns a **FeatureCollection** you can
hand straight to Leaflet:

```js
const res = await ctx.data.http({
  url: 'https://api.gdeltproject.org/api/v2/doc/doc?query=' + encodeURIComponent('flooding')
     + '&mode=artgeo&format=geojson&timespan=7d&maxrecords=250',
  cacheSeconds: 900          // GDELT refreshes every 15 minutes; polling faster is wasted
})
L.geoJSON(res.data, { onEachFeature: (f, layer) => layer.bindPopup(f.properties.name) }).addTo(map)
```

GeoJSON is `[lng, lat]` — Leaflet's `L.geoJSON` handles that for you, but if you read
`feature.geometry.coordinates` yourself, remember to swap.

## Other modes worth knowing

| `mode=` | Returns |
|---|---|
| `artlist` | article list (JSON) |
| `artgeo` | article locations (GeoJSON) |
| `timelinevol` | coverage volume over time — a ready-made time series |
| `timelinetone` | average sentiment over time |
| `tonechart` | sentiment distribution |

`timelinevol` is the cheapest way to chart "how much is X being reported over time"
without post-processing an article list yourself.

## Query syntax

- Quote phrases: `query="climate summit"`.
- Filters combine with the search terms: `sourcecountry:spain`, `sourcelang:english`,
  `domain:reuters.com`, `theme:PROTEST`.
- `tone<-5` / `tone>5` filters by sentiment.

## Limits and etiquette

**GDELT rate-limits hard: one request per 5 seconds per IP, and it answers 429 with a
plain-text notice rather than JSON.** On a shared egress IP it can 429 persistently.
Treat that as a normal state your widget must render, not an error:

```js
const res = await ctx.data.http({ url, cacheSeconds: 3600 })
if (res.status === 429) { /* show "GDELT is rate-limiting — try again shortly" */ }
```

- Make **one** request per render. Never poll, never fan out several queries in
  parallel, and always pass a long `cacheSeconds` (3600 is reasonable — the data only
  refreshes every 15 minutes anyway). The open-HTTP proxy's shared cache is what keeps
  several widgets on one dashboard from tripping the limit.
- An over-broad query (a single common word, no timespan) also returns a plain-text
  error page rather than JSON — `res.data` will be null and `res.text` will hold the
  explanation. Branch on `res.status` and on `res.data == null` rather than assuming a
  parse failure means "no results".
