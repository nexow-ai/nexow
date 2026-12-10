# MLB Stats

Official MLB schedule and scores. Official API of mlb.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `schedule` — MLB games on a date (YYYY-MM-DD).

```
GET https://statsapi.mlb.com/api/v1/schedule?sportId=1&date={date}
```

- `date` (required) — Date. e.g. `2025-07-04`

```js
const res = await ctx.data.http({ url: `https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=${encodeURIComponent('2025-07-04')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "copyright": "Copyright 2026 MLB Advanced Media, L.P.  Use of any conte…",
 "totalItems": 15,
 "totalEvents": 0,
 "totalGames": 15,
 "totalGamesInProgress": 0,
 "dates": [
  {
   "date": "2025-07-04",
   "totalItems": 15,
   "totalEvents": 0,
   "totalGames": 15,
   "totalGamesInProgress": 0,
   "games": [
    "…"
   ],
   "events": []
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
