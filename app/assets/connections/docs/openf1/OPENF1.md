# OpenF1

Formula 1 data: sessions, drivers and laps. Official API of openf1.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `sessions` — F1 sessions of a year (session key, circuit, date).

```
GET https://api.openf1.org/v1/sessions?year={year}&session_type=Race
```

- `year` (required) — Season year. e.g. `2025`

```js
const res = await ctx.data.http({ url: `https://api.openf1.org/v1/sessions?year=${encodeURIComponent('2025')}&session_type=Race`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "session_key": 9693,
  "session_type": "Race",
  "session_name": "Race",
  "date_start": "2025-03-16T04:00:00+00:00",
  "date_end": "2025-03-16T06:00:00+00:00",
  "meeting_key": 1254,
  "circuit_key": 10,
  "circuit_short_name": "Melbourne",
  "country_key": 5,
  "country_code": "AUS",
  "country_name": "Australia",
  "location": "Melbourne",
  "gmt_offset": "11:00:00",
  "year": 2025
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
