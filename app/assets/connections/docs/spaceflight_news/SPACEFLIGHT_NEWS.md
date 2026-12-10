# Spaceflight News

News about launches and space missions. Official API of spaceflightnewsapi.net.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `articles` — Latest spaceflight articles matching the text.

```
GET https://api.spaceflightnewsapi.net/v4/articles/?search={query}&limit=10
```

- `query` (required) — Search text. e.g. `Artemis`

```js
const res = await ctx.data.http({ url: `https://api.spaceflightnewsapi.net/v4/articles/?search=${encodeURIComponent('Artemis')}&limit=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "count": 1654,
 "next": "https://api.spaceflightnewsapi.net/v4/articles/?limit=10&…",
 "previous": null,
 "results": [
  {
   "id": 41128,
   "title": "NASA Invites Media to Artemis III Short Stack Tanking Test",
   "authors": [
    "…"
   ],
   "url": "https://www.nasa.gov/news-release/nasa-invites-media-to-a…",
   "image_url": "https://www.nasa.gov/wp-content/uploads/2026/12/shortstac…",
   "news_site": "NASA",
   "summary": "Media accreditation is open for activities surrounding NA…",
   "published_at": "2026-12-09T19:47:42Z",
   "updated_at": "2026-12-09T19:50:09.187642Z",
   "featured": false,
   "launches": [],
   "events": []
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
