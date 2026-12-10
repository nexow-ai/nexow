# Aviation Weather

Airport METAR and TAF reports (NOAA). Official API of aviationweather.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `metar` — Latest METAR of airports by ICAO code (comma separated).

```
GET https://aviationweather.gov/api/data/metar?ids={icao}&format=json
```

- `icao` (required) — ICAO codes. e.g. `LEMD`

```js
const res = await ctx.data.http({ url: `https://aviationweather.gov/api/data/metar?ids=${encodeURIComponent('LEMD')}&format=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "icaoId": "LEMD",
  "receiptTime": "2026-12-10T11:04:17.098Z",
  "obsTime": 1796900400,
  "reportTime": "2026-12-10T11:00:00.000Z",
  "temp": 7,
  "dewp": 1,
  "wdir": 270,
  "wspd": 2,
  "visib": "6+",
  "altim": 1028,
  "qcField": 16,
  "metarType": "METAR",
  "rawOb": "METAR LEMD 101100Z 27002KT CAVOK 07/01 Q1028 NOSIG",
  "lat": 40.466
 }
]
```

### `taf` — TAF forecast of airports by ICAO code.

```
GET https://aviationweather.gov/api/data/taf?ids={icao}&format=json
```

- `icao` (required) — ICAO codes. e.g. `LEBL`

```js
const res = await ctx.data.http({ url: `https://aviationweather.gov/api/data/taf?ids=${encodeURIComponent('LEBL')}&format=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "icaoId": "LEBL",
  "dbPopTime": "2026-12-10T05:25:20.478Z",
  "bulletinTime": "2026-12-10T05:00:00.000Z",
  "issueTime": "2026-12-10T05:00:00.000Z",
  "validTimeFrom": 1796882400,
  "validTimeTo": 1796968800,
  "rawTAF": "TAF LEBL 100500Z 1006/1106 32015KT CAVOK TX15/1012Z TN07/…",
  "mostRecent": 1,
  "remarks": "",
  "lat": 41.293,
  "lon": 2.07,
  "elev": 2,
  "prior": 1,
  "name": "Barcelona/Prat Arpt"
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
