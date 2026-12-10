# Victoria and Albert Museum

Over a million art and design objects. Official API of vam.ac.uk.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search V&A objects (title, maker, date, image).

```
GET https://api.vam.ac.uk/v2/objects/search?q={query}&page_size=8
```

- `query` (required) — Search text. e.g. `teapot`

```js
const res = await ctx.data.http({ url: `https://api.vam.ac.uk/v2/objects/search?q=${encodeURIComponent('teapot')}&page_size=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "info": {
  "version": "2.0",
  "record_count": 2808,
  "record_count_exact": true,
  "parameters": {},
  "page_size": 8,
  "pages": 351,
  "page": 1,
  "image_count": 5334
 },
 "records": [
  {
   "systemNumber": "O94917",
   "accessionNumber": "M.934-1983",
   "objectType": "Teapot",
   "availableToBook": false,
   "_currentLocation": {
    "id": "…",
    "displayName": "…",
    "type": "…",
    "site": "…",
    "onDisplay": "…",
    "detail": "…"
   },
   "_primaryTitle": "Teapot",
   "_primaryMaker": {
    "name": "…",
    "association": "…"
   },
   "_primaryImageId": "2006BG1640",
   "_primaryDate": "1922-1923",
   "_primaryPlace": "Birmingham",
   "_warningTypes": [],
   "_images": {
    "_primary_thumbnail": "…",
    "_iiif_image_base_url": "…",
    "_iiif_presentation_url": "…",
    "imageResolution": "…"
   }
  }
 ],
 "clusters": {
  "venue": {
   "other_terms_record_count":
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
