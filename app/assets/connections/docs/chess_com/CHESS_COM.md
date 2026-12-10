# Chess.com

Ratings and win-loss records of a Chess.com player. Official API of chess.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `stats` — Ratings and records of a Chess.com player.

```
GET https://api.chess.com/pub/player/{username}/stats
```

- `username` (required) — Username. e.g. `hikaru`

```js
const res = await ctx.data.http({ url: `https://api.chess.com/pub/player/${encodeURIComponent('hikaru')}/stats`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "chess_daily": {
  "last": {
   "rating": 2239,
   "date": 1770563021,
   "rd": 103
  },
  "best": {
   "rating": 2464,
   "date": 1397136740,
   "game": "https://www.chess.com/game/daily/84604826"
  },
  "record": {
   "win": 73,
   "loss": 11,
   "draw": 4,
   "time_per_move": 32755,
   "timeout_percent": 0
  }
 },
 "chess960_daily": {
  "last": {
   "rating": 1231,
   "date": 1444458214,
   "rd": 230
  },
  "best": {
   "rating": 1489,
   "date": 1397073007,
   "game": "https://www.chess.com/game/daily/87191830"
  },
  "record": {
   "win": 1,
   "loss": 2,
   "draw": 0,
   "time_per_move": 32755,
   "timeout_percent": 0
  }
 },
 "chess_rapid": {
  "last": {
   "rating": 2838,
   "date": 1795638106,
   "rd": 44
  },
  "best": {
   "rating": 2927,
   "date": 1645902514,
   "game": "https://www.chess.com/game/live/141332265952"
  },
  "record": {
   "win": 205,
   "loss": 69,
   "dra
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
