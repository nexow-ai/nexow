# Art Institute of Chicago

The Art Institute of Chicago's collection. Official API of artic.edu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search artworks (title, artist, date).

```
GET https://api.artic.edu/api/v1/artworks/search?q={query}&limit=8&fields=id,title,artist_display,date_display,image_id
```

- `query` (required) — Search text. e.g. `monet`

```js
const res = await ctx.data.http({ url: `https://api.artic.edu/api/v1/artworks/search?q=${encodeURIComponent('monet')}&limit=8&fields=id,title,artist_display,date_display,image_id`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "preference": null,
 "pagination": {
  "total": 133418,
  "limit": 8,
  "offset": 0,
  "total_pages": 16678,
  "current_page": 1
 },
 "data": [
  {
   "_score": 130.96828,
   "id": 16568,
   "title": "Water Lilies",
   "date_display": "1906",
   "artist_display": "Claude Monet (French, 1840–1926)",
   "image_id": "3c27b499-af56-f0d5-93b5-a7f2f1ad5813"
  }
 ],
 "info": {
  "license_text": "The `description` field in this response is licensed unde…",
  "license_links": [
   "https://creativecommons.org/publicdomain/zero/1.0/"
  ],
  "version": "1.16"
 },
 "config": {
  "iiif_url": "https://www.artic.edu/iiif/2",
  "website_url": "https://www.artic.edu"
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
