# Kitsu

Anime catalog with ratings. Official API of kitsu.app.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search anime on Kitsu.

```
GET https://kitsu.io/api/edge/anime?filter[text]={query}&page[limit]=6
```

- `query` (required) — Search text. e.g. `Naruto`

```js
const res = await ctx.data.http({ url: `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent('Naruto')}&page[limit]=6`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "id": "1555",
   "type": "anime",
   "links": {
    "self": "…"
   },
   "attributes": {
    "createdAt": "…",
    "updatedAt": "…",
    "slug": "…",
    "synopsis": "…",
    "description": "…",
    "coverImageTopOffset": "…",
    "titles": "…",
    "canonicalTitle": "…",
    "abbreviatedTitles": "…",
    "averageRating": "…",
    "ratingFrequencies": "…",
    "userCount": "…",
    "favoritesCount": "…",
    "startDate": "…"
   },
   "relationships": {
    "genres": "…",
    "categories": "…",
    "castings": "…",
    "installments": "…",
    "mappings": "…",
    "reviews": "…",
    "mediaRelationships": "…",
    "characters": "…",
    "staff": "…",
    "productions": "…",
    "quotes": "…",
    "episodes": "…",
    "streamingLinks": "…",
    "animeProductions": "…"
   }
  }
 ],
 "meta": {
  "count": 38
 },
 "links": {
  "first": "https://kitsu.io/api/edge/anime?filte
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
