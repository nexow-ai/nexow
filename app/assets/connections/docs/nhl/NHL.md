# NHL

The current official NHL standings. Official API of nhl.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `standings` — Current NHL standings.

```
GET https://api-web.nhle.com/v1/standings/now
```

```js
const res = await ctx.data.http({ url: `https://api-web.nhle.com/v1/standings/now`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "wildCardIndicator": true,
 "standingsDateTimeUtc": "2026-12-10T11:07:30Z",
 "standings": [
  {
   "conferenceAbbrev": "E",
   "conferenceHomeSequence": 2,
   "conferenceL10Sequence": 2,
   "conferenceName": "Eastern",
   "conferenceRoadSequence": 1,
   "conferenceSequence": 1,
   "date": "2026-12-09",
   "divisionAbbrev": "M",
   "divisionHomeSequence": 2,
   "divisionL10Sequence": 2,
   "divisionName": "Metropolitan",
   "divisionRoadSequence": 1,
   "divisionSequence": 1,
   "gameTypeId": 2
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
