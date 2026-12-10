# NASA Image Library

Search the NASA image and video library. Official API of images.nasa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search NASA media.

```
GET https://images-api.nasa.gov/search?q={query}&media_type=image&page_size=10
```

- `query` (required) — Search text. e.g. `saturn rings`

```js
const res = await ctx.data.http({ url: `https://images-api.nasa.gov/search?q=${encodeURIComponent('saturn rings')}&media_type=image&page_size=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "collection": {
  "version": "1.1",
  "href": "http://images-api.nasa.gov/search?q=saturn%20rings&media_…",
  "items": [
   {
    "href": "…",
    "data": "…",
    "links": "…"
   }
  ],
  "metadata": {
   "total_hits": 801
  },
  "links": [
   {
    "rel": "…",
    "prompt": "…",
    "href": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
