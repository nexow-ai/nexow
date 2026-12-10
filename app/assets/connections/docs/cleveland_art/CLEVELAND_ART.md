# Cleveland Museum of Art

Open collection of the Cleveland museum. Official API of clevelandart.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search artworks.

```
GET https://openaccess-api.clevelandart.org/api/artworks/?q={query}&limit=8
```

- `query` (required) — Search text. e.g. `picasso`

```js
const res = await ctx.data.http({ url: `https://openaccess-api.clevelandart.org/api/artworks/?q=${encodeURIComponent('picasso')}&limit=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "info": {
  "total": 123,
  "parameters": {
   "skip": 0,
   "limit": 8,
   "q": "picasso",
   "select": "accession_number,accession_number_sortable,cover_accessio…",
   "search": "picasso"
  }
 },
 "data": [
  {
   "id": 124245,
   "accession_number": "1945.24",
   "share_license_status": "Copyrighted",
   "tombstone": "La Vie, 1903. Pablo Picasso (Spanish, 1881–1973). Oil on …",
   "current_location": "223 20th Century Avant-Garde",
   "title": "La Vie",
   "creation_date": "1903",
   "creation_date_earliest": 1903,
   "creation_date_latest": 1903,
   "artists_tags": [
    "…"
   ],
   "culture": [
    "…"
   ],
   "technique": "oil on canvas",
   "support_materials": [],
   "department": "Modern European Painting and Sculpture"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
