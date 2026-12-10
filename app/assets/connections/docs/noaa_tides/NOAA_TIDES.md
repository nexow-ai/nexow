# NOAA Tides & Currents

Tide predictions at US stations. Official API of tidesandcurrents.noaa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `tides` — Today's high/low tide predictions at a NOAA station id.

```
GET https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=today&station={station}&product=predictions&datum=MLLW&interval=hilo&units=metric&time_zone=lst_ldt&format=json
```

- `station` (required) — Station id (San Francisco is 9414290). e.g. `9414290`

```js
const res = await ctx.data.http({ url: `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=today&station=${encodeURIComponent('9414290')}&product=predictions&datum=MLLW&interval=hilo&units=metric&time_zone=lst_ldt&format=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "predictions": [
  {
   "t": "2026-12-10 01:18",
   "v": "1.43",
   "type": "H"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
