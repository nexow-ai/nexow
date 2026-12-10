# OpenLigaDB

Bundesliga and other league results and tables. Official API of openligadb.de.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `matches` — Current matchday.

```
GET https://api.openligadb.de/getmatchdata/{league}
```

- `league` (default `bl1`) — League short name. e.g. `bl1`

```js
const res = await ctx.data.http({ url: `https://api.openligadb.de/getmatchdata/${encodeURIComponent('bl1')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "matchID": 83269,
  "matchDateTime": "2026-12-11T20:30:00",
  "timeZoneID": "W. Europe Standard Time",
  "leagueId": 4937,
  "leagueName": "1. Fußball-Bundesliga 2026/2027",
  "leagueSeason": 2026,
  "leagueShortcut": "bl1",
  "matchDateTimeUTC": "2026-12-11T19:30:00Z",
  "group": {
   "groupName": "13. Spieltag",
   "groupOrderID": 13,
   "groupID": 50645
  },
  "team1": {
   "teamId": 100,
   "teamName": "Hamburger SV",
   "shortName": "HSV",
   "teamIconUrl": "https://upload.wikimedia.org/wikipedia/commons/f/f7/Hambu…",
   "teamGroupName": null,
   "tla": null,
   "wikidataId": "Q51974"
  },
  "team2": {
   "teamId": 9,
   "teamName": "FC Schalke 04",
   "shortName": "S04",
   "teamIconUrl": "https://upload.wikimedia.org/wikipedia/commons/9/97/FC_Sc…",
   "teamGroupName": null,
   "tla": null,
   "wikidataId": "Q32494"
  },
  "lastUpdateDateTime": "2026-11-30T18:37:29.09",
  "m
…
```

### `table` — League table of a season.

```
GET https://api.openligadb.de/getbltable/{league}/{season}
```

- `league` (default `bl1`) — League. e.g. `bl1`
- `season` (required) — Season start year. e.g. `2025`

```js
const res = await ctx.data.http({ url: `https://api.openligadb.de/getbltable/${encodeURIComponent('bl1')}/${encodeURIComponent('2025')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "teamInfoId": 40,
  "teamName": "FC Bayern München",
  "shortName": "Bayern",
  "teamIconUrl": "https://upload.wikimedia.org/wikipedia/commons/1/1f/Logo_…",
  "points": 89,
  "opponentGoals": 36,
  "goals": 122,
  "matches": 34,
  "won": 28,
  "lost": 1,
  "draw": 5,
  "goalDiff": 86,
  "teamId": 40,
  "tla": null
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
