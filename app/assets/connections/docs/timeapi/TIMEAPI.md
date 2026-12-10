# TimeAPI

Exact current time in any time zone. Official API of timeapi.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `now` — Current time in a time zone.

```
GET https://timeapi.io/api/time/current/zone?timeZone={zone}
```

- `zone` (required) — IANA time zone. e.g. `America/New_York`

```js
const res = await ctx.data.http({ url: `https://timeapi.io/api/time/current/zone?timeZone=${encodeURIComponent('America/New_York')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "year": 2026,
 "month": 12,
 "day": 10,
 "hour": 6,
 "minute": 7,
 "seconds": 40,
 "milliSeconds": 687,
 "dateTime": "2026-12-10T06:07:40.6879007",
 "date": "12/10/2026",
 "time": "06:07",
 "timeZone": "America/New_York",
 "dayOfWeek": "Thursday",
 "dstActive": false
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
