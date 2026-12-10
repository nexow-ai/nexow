# wttr.in

Weather of a town in one request. Official API of wttr.in.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `now` — Current conditions and 3-day forecast for a town.

```
GET https://wttr.in/{city}?format=j1&lang=es
```

- `city` (required) — Town. e.g. `Valencia`

```js
const res = await ctx.data.http({ url: `https://wttr.in/${encodeURIComponent('Valencia')}?format=j1&lang=es`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "current_condition": [
  {
   "FeelsLikeC": "9",
   "FeelsLikeF": "49",
   "cloudcover": "0",
   "humidity": "60",
   "lang_es": [
    "…"
   ],
   "lang_xx": [
    "…"
   ],
   "observation_time": "10:56 AM",
   "precipInches": "0.0",
   "precipMM": "0.0",
   "pressure": "1025",
   "pressureInches": "30",
   "temp_C": "11",
   "temp_F": "51",
   "uvIndex": "1"
  }
 ],
 "nearest_area": [
  {
   "areaName": [
    "…"
   ],
   "country": [
    "…"
   ],
   "latitude": "39.450",
   "longitude": "-0.333",
   "population": "0",
   "region": [
    "…"
   ],
   "weatherUrl": [
    "…"
   ]
  }
 ],
 "request": [
  {
   "query": "Lat 39.47 and Lon -0.38",
   "type": "LatLon"
  }
 ],
 "weather": [
  {
   "astronomy": [
    "…"
   ],
   "avgtempC": "9",
   "avgtempF": "49",
   "date": "2026-12-10",
   "hourly": [
    "…"
   ],
   "maxtempC": "16",
   "maxtempF": "61",
   "mintempC": "5",
   "min
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
