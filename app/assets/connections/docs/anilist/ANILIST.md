# AniList

Anime and manga with scores and seasons. Official API of anilist.co.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search anime (title, episodes, score, status).

```
POST https://graphql.anilist.co
```

- `query` (required) — Search text. e.g. `Frieren`

```js
const res = await ctx.data.http({ url: `https://graphql.anilist.co`, method: 'POST', body: {"query":"query($s:String){Page(perPage:6){media(search:$s,type:ANIME){title{romaji english}episodes averageScore status season seasonYear siteUrl}}}","variables":{"s":"Frieren"}} })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": {
  "Page": {
   "media": [
    "…"
   ]
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
