# Deezer

Deezer tracks, artists and charts. Official API of deezer.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search tracks.

```
GET https://api.deezer.com/search?q={query}&limit=10
```

- `query` (required) — Search text. e.g. `Rosalía`

```js
const res = await ctx.data.http({ url: `https://api.deezer.com/search?q=${encodeURIComponent('Rosalía')}&limit=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "id": 3640140952,
   "readable": true,
   "title": "La Perla",
   "title_short": "La Perla",
   "title_version": "",
   "isrc": "USSM12504035",
   "link": "https://www.deezer.com/track/3640140952",
   "duration": 195,
   "rank": 866473,
   "explicit_lyrics": true,
   "explicit_content_lyrics": 1,
   "explicit_content_cover": 2,
   "preview": "https://cdnt-preview.dzcdn.net/api/1/1/c/d/5/0/cd52c06115…",
   "md5_image": "0dd6cd0e783f1505cd57778953ab77a1"
  }
 ],
 "total": 300,
 "next": "https://api.deezer.com/search?q=Rosal%C3%ADa&limit=10&ind…"
}
```

### `chart` — Top tracks right now.

```
GET https://api.deezer.com/chart/0/tracks?limit=20
```

```js
const res = await ctx.data.http({ url: `https://api.deezer.com/chart/0/tracks?limit=20`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "id": 3818963601,
   "title": "Dracula (with JENNIE)",
   "title_short": "Dracula (with JENNIE)",
   "title_version": "",
   "link": "https://www.deezer.com/track/3818963601",
   "duration": 209,
   "rank": 982905,
   "explicit_lyrics": true,
   "explicit_content_lyrics": 0,
   "explicit_content_cover": 0,
   "preview": "https://cdnt-preview.dzcdn.net/api/1/1/6/2/5/0/6254df2680…",
   "md5_image": "b868399da682f34dcd7d98af1c0de80b",
   "position": 1,
   "artist": {
    "id": "…",
    "name": "…",
    "link": "…",
    "picture": "…",
    "picture_small": "…",
    "picture_medium": "…",
    "picture_big": "…",
    "picture_xl": "…",
    "radio": "…",
    "tracklist": "…",
    "type": "…"
   }
  }
 ],
 "total": 20
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
