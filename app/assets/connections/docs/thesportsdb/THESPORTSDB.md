# TheSportsDB

Teams, players and upcoming games of any sport. Official API of thesportsdb.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `team` — Find a team (stadium, league, description, id).

```
GET https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t={team}
```

- `team` (required) — Team name. e.g. `Real Madrid`

```js
const res = await ctx.data.http({ url: `https://www.thesportsdb.com/api/v1/json/123/searchteams.php?t=${encodeURIComponent('Real Madrid')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "teams": [
  {
   "idTeam": "133738",
   "idESPN": "86",
   "idAPIfootball": "541",
   "intLoved": "17",
   "strTeam": "Real Madrid",
   "strTeamAlternate": "Real Madrid",
   "strTeamShort": "MAD",
   "intFormedYear": "1902",
   "strSport": "Soccer",
   "strLeague": "Spanish La Liga",
   "idLeague": "4335",
   "strLeague2": "Copa del Rey",
   "idLeague2": "4483",
   "strLeague3": "UEFA Champions League"
  }
 ]
}
```

### `next_events` — Next events of a team by TheSportsDB id.

```
GET https://www.thesportsdb.com/api/v1/json/123/eventsnext.php?id={id}
```

- `id` (required) — Team id. e.g. `133738`

```js
const res = await ctx.data.http({ url: `https://www.thesportsdb.com/api/v1/json/123/eventsnext.php?id=${encodeURIComponent('133738')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "events": [
  {
   "idEvent": "2506324",
   "idAPIfootball": "1570490",
   "strTimestamp": "2026-12-13T20:00:00",
   "strEvent": "Real Madrid vs Osasuna",
   "strEventAlternate": "Osasuna @ Real Madrid",
   "strFilename": "Spanish La Liga 2026-12-13 Real Madrid vs Osasuna",
   "strSport": "Soccer",
   "idLeague": "4335",
   "strLeague": "Spanish La Liga",
   "strLeagueBadge": "https://r2.thesportsdb.com/images/media/league/badge/ja4i…",
   "strSeason": "2026-2027",
   "strDescriptionEN": "",
   "strHomeTeam": "Real Madrid",
   "strAwayTeam": "Osasuna"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
