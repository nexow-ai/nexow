# TVmaze

TV shows: synopsis, networks and episodes. Official API of tvmaze.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search TV shows.

```
GET https://api.tvmaze.com/search/shows?q={query}
```

- `query` (required) — Search text. e.g. `La casa de papel`

```js
const res = await ctx.data.http({ url: `https://api.tvmaze.com/search/shows?q=${encodeURIComponent('La casa de papel')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "score": 1.5896826,
  "show": {
   "id": 27436,
   "url": "https://www.tvmaze.com/shows/27436/la-casa-de-papel",
   "name": "La Casa de Papel",
   "type": "Scripted",
   "language": "Spanish",
   "genres": [
    "…"
   ],
   "status": "Ended",
   "runtime": null,
   "averageRuntime": 60,
   "premiered": "2017-05-02",
   "ended": "2021-12-03",
   "officialSite": "https://www.netflix.com/title/80192098",
   "schedule": {
    "time": "…",
    "days": "…"
   },
   "rating": {
    "average": "…"
   }
  }
 }
]
```

### `schedule` — Today's TV schedule in a country.

```
GET https://api.tvmaze.com/schedule?country={country}
```

- `country` (default `US`) — Country code. e.g. `US`

```js
const res = await ctx.data.http({ url: `https://api.tvmaze.com/schedule?country=${encodeURIComponent('US')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "id": 3839721,
  "url": "https://www.tvmaze.com/episodes/3839721/way-too-early-202…",
  "name": "Episode 239",
  "season": 2026,
  "number": 239,
  "type": "regular",
  "airdate": "2026-12-10",
  "airtime": "05:00",
  "airstamp": "2026-12-10T10:00:00+00:00",
  "runtime": 60,
  "rating": {
   "average": null
  },
  "image": null,
  "summary": null,
  "show": {
   "id": 15308,
   "url": "https://www.tvmaze.com/shows/15308/way-too-early",
   "name": "Way Too Early",
   "type": "News",
   "language": "English",
   "genres": [],
   "status": "Running",
   "runtime": 60,
   "averageRuntime": 59,
   "premiered": "2009-07-27",
   "ended": null,
   "officialSite": "http://www.msnbc.com/way-too-early",
   "schedule": {
    "time": "…",
    "days": "…"
   },
   "rating": {
    "average": "…"
   }
  }
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
