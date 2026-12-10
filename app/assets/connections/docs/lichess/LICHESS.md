# Lichess

Lichess chess profiles and games. Official API of lichess.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `user` — Public profile and ratings of a Lichess user.

```
GET https://lichess.org/api/user/{username}
```

- `username` (required) — Username. e.g. `DrNykterstein`

```js
const res = await ctx.data.http({ url: `https://lichess.org/api/user/${encodeURIComponent('DrNykterstein')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "id": "drnykterstein",
 "username": "DrNykterstein",
 "perfs": {
  "ultraBullet": {
   "games": 92,
   "rating": 2406,
   "rd": 240,
   "prog": -7,
   "prov": true
  },
  "bullet": {
   "games": 9585,
   "rating": 3263,
   "rd": 94,
   "prog": 23
  },
  "blitz": {
   "games": 614,
   "rating": 3196,
   "rd": 154,
   "prog": 66,
   "prov": true
  },
  "rapid": {
   "games": 0,
   "rating": 2500,
   "rd": 150,
   "prog": 0,
   "prov": true
  },
  "classical": {
   "games": 0,
   "rating": 2500,
   "rd": 150,
   "prog": 0,
   "prov": true
  },
  "correspondence": {
   "games": 0,
   "rating": 1500,
   "rd": 500,
   "prog": 0,
   "prov": true
  },
  "chess960": {
   "games": 129,
   "rating": 2541,
   "rd": 198,
   "prog": -26,
   "prov": true
  },
  "atomic": {
   "games": 25,
   "rating": 2160,
   "rd": 266,
   "prog": 85,
   "prov": true
  }
 },
 "title": "GM",
 "flair": "people.santa-
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
