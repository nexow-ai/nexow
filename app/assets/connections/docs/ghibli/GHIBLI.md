# Studio Ghibli

Every Studio Ghibli film, with director and year. Official API of ghibli.jp.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `films` — Every Studio Ghibli film (director, year, score).

```
GET https://ghibliapi.vercel.app/films
```

```js
const res = await ctx.data.http({ url: `https://ghibliapi.vercel.app/films`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "id": "2baf70d1-42bb-4437-b551-e5fed5a87abe",
  "title": "Castle in the Sky",
  "original_title": "天空の城ラピュタ",
  "original_title_romanised": "Tenkū no shiro Rapyuta",
  "image": "https://image.tmdb.org/t/p/w600_and_h900_bestv2/npOnzAbLh…",
  "movie_banner": "https://image.tmdb.org/t/p/w533_and_h300_bestv2/3cyjYtLWC…",
  "description": "The orphan Sheeta inherited a mysterious crystal that lin…",
  "director": "Hayao Miyazaki",
  "producer": "Isao Takahata",
  "release_date": "1986",
  "running_time": "124",
  "rt_score": "95",
  "people": [
   "https://ghibliapi.vercel.app/people/598f7048-74ff-41e0-92…"
  ],
  "species": [
   "https://ghibliapi.vercel.app/species/af3910a6-429f-4c74-9…"
  ]
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
