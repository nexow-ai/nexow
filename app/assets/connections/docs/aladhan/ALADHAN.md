# Aladhan

Prayer times and Hijri calendar. Official API of aladhan.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `timings` — Prayer times today in a city.

```
GET https://api.aladhan.com/v1/timingsByCity?city={city}&country={country}
```

- `city` (required) — City. e.g. `Granada`
- `country` (required) — Country. e.g. `Spain`

```js
const res = await ctx.data.http({ url: `https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent('Granada')}&country=${encodeURIComponent('Spain')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": 200,
 "status": "OK",
 "data": {
  "timings": {
   "Fajr": "06:39",
   "Sunrise": "08:17",
   "Dhuhr": "13:12",
   "Asr": "15:40",
   "Sunset": "17:57",
   "Maghrib": "18:02",
   "Isha": "19:25",
   "Imsak": "06:29",
   "Midnight": "01:07",
   "Firstthird": "22:44",
   "Lastthird": "03:30"
  },
  "date": {
   "readable": "10 Dec 2026",
   "timestamp": "1796882400",
   "hijri": {
    "date": "…",
    "format": "…",
    "day": "…",
    "weekday": "…",
    "month": "…",
    "year": "…",
    "designation": "…",
    "holidays": "…",
    "adjustedHolidays": "…",
    "method": "…"
   },
   "gregorian": {
    "date": "…",
    "format": "…",
    "day": "…",
    "weekday": "…",
    "month": "…",
    "year": "…",
    "designation": "…",
    "lunarSighting": "…"
   }
  },
  "meta": {
   "latitude": 8.8888888,
   "longitude": 7.7777777,
   "timezone": "Europe/Madrid",
   "method": {
    "i
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
