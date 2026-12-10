# Speedrun.com

Speedrun records of any game. Official API of speedrun.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `games` — Find games.

```
GET https://www.speedrun.com/api/v1/games?name={query}&max=10
```

- `query` (required) — Search text. e.g. `Super Mario 64`

```js
const res = await ctx.data.http({ url: `https://www.speedrun.com/api/v1/games?name=${encodeURIComponent('Super Mario 64')}&max=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "id": "o1y9wo6q",
   "names": {
    "international": "…",
    "japanese": "…",
    "twitch": "…"
   },
   "boostReceived": 184,
   "boostDistinctDonors": 47,
   "abbreviation": "sm64",
   "weblink": "https://www.speedrun.com/sm64",
   "discord": "https://discord.gg/0Si1OtnB7Ylmwkwr",
   "released": 1996,
   "release-date": "1996-06-23",
   "ruleset": {
    "show-milliseconds": "…",
    "require-verification": "…",
    "require-video": "…",
    "run-times": "…",
    "default-time": "…",
    "emulators-allowed": "…"
   },
   "romhack": false,
   "gametypes": [],
   "platforms": [
    "…"
   ],
   "regions": [
    "…"
   ]
  }
 ],
 "pagination": {
  "offset": 0,
  "max": 10,
  "size": 10,
  "links": [
   {
    "rel": "…",
    "uri": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
