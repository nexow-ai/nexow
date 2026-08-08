# Wikidata (SPARQL)

Structured facts about almost every notable entity on Earth — events, people, places,
organisations, works, infrastructure — most carrying coordinates, dates, counts and an
image. Keyless, no registration.

**Reach for this whenever a request is "map/list/chart every X" and no topic-specific
venue covers X.** It is the general case. Before it existed, the only answer to
"map every terrorist attack since 2000", "every nuclear reactor", "every shipwreck",
"every battle of WWII" was a hand-typed sample list.

## Endpoint

```
GET https://query.wikidata.org/sparql?query=<urlencoded SPARQL>&format=json
```

Via `ctx.data.http()`. For anything beyond a trivial query, POST instead — a long SPARQL
query does not survive a URL:

```js
const res = await ctx.data.http({
  url: 'https://query.wikidata.org/sparql',
  method: 'POST',
  body: query,                                          // the raw SPARQL string
  headers: { 'content-type': 'application/sparql-query', accept: 'application/sparql-results+json' },
  timeoutMs: 30000,                                     // the default 10s is not enough for a broad query
  cacheSeconds: 300                                     // historical data does not change; cache it
})
```

The service's own ceiling is a **60 second** query timeout. If a query hits it, narrow it
(add a date range, drop optional fields, raise `LIMIT` in stages) rather than retrying.

## Response shape

```json
{ "results": { "bindings": [ { "item": { "value": "http://www.wikidata.org/entity/Q10000" },
                               "coord": { "value": "Point(-0.1278 51.5074)" } } ] } }
```

Every cell is `{ value }` — always read `row.foo?.value`, never `row.foo`. A field inside
`OPTIONAL {}` is **absent from the row entirely** when missing, not null.

### Coordinates are WKT, and longitude comes FIRST

```js
function latLng(wkt) {                    // "Point(-0.1278 51.5074)"
  const m = /Point\(([-\d.]+) ([-\d.]+)\)/.exec(wkt || '')
  return m ? [Number(m[2]), Number(m[1])] : null   // [lat, lng] for Leaflet
}
```

Getting this backwards puts every marker in the wrong hemisphere while the map still
looks plausible. It is the single most common Wikidata mapping bug.

## The query skeleton

```sparql
SELECT ?item ?itemLabel ?coord ?date ?deaths ?perpLabel ?img WHERE {
  ?item wdt:P31/wdt:P279* wd:Q2223653 .        # instance of (or subclass of) terrorist attack
  ?item wdt:P625 ?coord .                      # coordinate location — REQUIRED, so only mappable rows
  ?item wdt:P585 ?date .                       # point in time
  FILTER(YEAR(?date) >= 2000)
  OPTIONAL { ?item wdt:P1120 ?deaths . }       # number of deaths
  OPTIONAL { ?item wdt:P8031 ?perp . }         # perpetrator
  OPTIONAL { ?item wdt:P18 ?img . }            # image
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?date)
LIMIT 5000
```

Three things make this work and are easy to get wrong:

- **`wdt:P31/wdt:P279*`** — "instance of, OR of any subclass of". Plain `wdt:P31` misses
  most rows, because real items are typed as narrow subclasses (`suicide bombing`,
  `car bombing`, `mass shooting`), not the parent class.
- **`SERVICE wikibase:label`** — gives you `?itemLabel`, `?perpLabel` etc. for free. Never
  fetch labels in a second query.
- **Require `wdt:P625`** in the main pattern (not `OPTIONAL`) when you are mapping. A row
  with no coordinate cannot be plotted, so filtering it out server-side is both correct
  and much cheaper than pulling it and discarding it client-side.

## Properties you will actually use

| Property | Meaning | Property | Meaning |
|---|---|---|---|
| `P31` | instance of | `P625` | coordinate location |
| `P279` | subclass of | `P17` | country |
| `P585` | point in time | `P276` | location |
| `P580` / `P582` | start / end time | `P131` | administrative area |
| `P1120` | number of deaths | `P1339` | number of injured |
| `P8031` | perpetrator | `P710` | participant |
| `P18` | image | `P154` | logo |
| `P361` | part of | `P527` | has part |

Look an unfamiliar one up rather than guessing: a wrong P-number returns zero rows
silently, which reads exactly like "there is no data".

## Images

`P18` gives a Commons **file page URL**. To display it, go through `ctx.image()` with the
Special:FilePath form, which redirects to the actual file and supports a width:

```js
const file = row.img.value.split('/').pop()
const src = ctx.image(`https://commons.wikimedia.org/wiki/Special:FilePath/${file}?width=400`)
```

Ask for a `width` — full-resolution Commons originals are routinely 10–50 MB.

## Paging

`LIMIT` + `OFFSET`, with a **stable `ORDER BY`** or pages will overlap and drop rows:

```sparql
ORDER BY DESC(?date) ?item
LIMIT 2000 OFFSET 4000
```

Prefer one larger query over many small ones — the response cap is 5 MB, which is tens of
thousands of rows for a typical projection.

## Finding the right class

If you do not know the Q-id for a concept, search for it first:

```
GET https://www.wikidata.org/w/api.php?action=wbsearchentities&search=terrorist%20attack&language=en&type=item&format=json&origin=*
```

Then confirm the class actually has instances with a `SELECT (COUNT(*) AS ?n)` query
before building the real one around it.

## Useful class ids

| Concept | Q-id | Concept | Q-id |
|---|---|---|---|
| terrorist attack | `Q2223653` | armed conflict | `Q350604` |
| battle | `Q178561` | earthquake | `Q7944` |
| aviation accident | `Q744913` | volcano | `Q8072` |
| nuclear power plant | `Q134447` | shipwreck | `Q852190` |
| hospital | `Q16917` | airport | `Q1248784` |
| protest | `Q273120` | natural disaster | `Q8065` |

## When NOT to use it

- **Live/recent events** — Wikidata only has what someone has written up. Use `gdelt`.
- **Systematic conflict coverage** — Wikidata has the notable incidents; `acled` has the
  complete coded record (keyed, free registration).
- **Map features** (roads, buildings, POIs) — use `overpass`.
- **A single address → coordinates** — use `nominatim`, or `ctx.map.geocode()` for
  rooftop precision.
