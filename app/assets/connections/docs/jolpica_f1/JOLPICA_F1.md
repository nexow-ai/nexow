# Jolpica F1

F1 standings and historical results. Official API of jolpi.ca.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `driver_standings` — Driver standings of the current season.

```
GET https://api.jolpi.ca/ergast/f1/current/driverStandings.json
```

```js
const res = await ctx.data.http({ url: `https://api.jolpi.ca/ergast/f1/current/driverStandings.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "MRData": {
  "xmlns": "",
  "series": "f1",
  "url": "https://api.jolpi.ca/ergast/f1/current/driverstandings.json",
  "limit": "30",
  "offset": "0",
  "total": "25",
  "StandingsTable": {
   "season": "2026",
   "round": "23",
   "StandingsLists": [
    "…"
   ]
  }
 }
}
```

### `last_results` — Results of the last race.

```
GET https://api.jolpi.ca/ergast/f1/current/last/results.json
```

```js
const res = await ctx.data.http({ url: `https://api.jolpi.ca/ergast/f1/current/last/results.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "MRData": {
  "xmlns": "",
  "series": "f1",
  "url": "https://api.jolpi.ca/ergast/f1/current/last/results.json",
  "limit": "30",
  "offset": "0",
  "total": "22",
  "RaceTable": {
   "season": "2026",
   "round": "23",
   "Races": [
    "…"
   ]
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
