# Radio Browser

Over 40,000 live radio stations. Official API of radio-browser.info.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Radio stations by name (stream url, country, tags).

```
GET https://de1.api.radio-browser.info/json/stations/byname/{name}?limit=8&hidebroken=true
```

- `name` (required) — Station name. e.g. `Cadena SER`

```js
const res = await ctx.data.http({ url: `https://de1.api.radio-browser.info/json/stations/byname/${encodeURIComponent('Cadena SER')}?limit=8&hidebroken=true`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "changeuuid": "ceb0dd14-f916-4d06-a08d-694177f72e11",
  "stationuuid": "5ab7291b-cf83-4bbd-90fb-48f30db4c315",
  "serveruuid": null,
  "name": "cadena ser",
  "url": "http://playerservices.streamtheworld.com/api/livestream-r…",
  "url_resolved": "http://playerservices.streamtheworld.com/api/livestream-r…",
  "homepage": "http://playerservices.streamtheworld.com/api/livestream-r…",
  "favicon": "",
  "tags": "",
  "country": "Spain",
  "countrycode": "ES",
  "iso_3166_2": "",
  "state": "Granada",
  "language": ""
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
