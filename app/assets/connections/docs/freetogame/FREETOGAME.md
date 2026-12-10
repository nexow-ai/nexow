# FreeToGame

Free-to-play PC and browser games. Official API of freetogame.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `games` — Free games by platform.

```
GET https://www.freetogame.com/api/games?platform={platform}&sort-by=popularity
```

- `platform` (default `pc`) — pc, browser or all. e.g. `pc`

```js
const res = await ctx.data.http({ url: `https://www.freetogame.com/api/games?platform=${encodeURIComponent('pc')}&sort-by=popularity`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "id": 644,
  "title": "World of Tanks: HEAT",
  "thumbnail": "https://www.freetogame.com/g/644/thumbnail.jpg",
  "short_description": "A free-to-play hero-based shooter set in the World of Tan…",
  "game_url": "https://www.freetogame.com/open/world-of-tanks-heat",
  "genre": "Shooter",
  "platform": "PC (Windows)",
  "publisher": "Wargaming Group Limited",
  "developer": "Wargaming Group Limited",
  "release_date": "2026-05-26",
  "freetogame_profile_url": "https://www.freetogame.com/world-of-tanks-heat"
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
