# Crossref

Metadata of publications with a DOI. Official API of crossref.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `works` — Search works registered with Crossref.

```
GET https://api.crossref.org/works?query={query}&rows=8&select=DOI,title,author,published,container-title
```

- `query` (required) — Search text. e.g. `crispr`

```js
const res = await ctx.data.http({ url: `https://api.crossref.org/works?query=${encodeURIComponent('crispr')}&rows=8&select=DOI,title,author,published,container-title`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "status": "ok",
 "message-type": "work-list",
 "message-version": "1.0.0",
 "message": {
  "facets": {},
  "total-results": 51712,
  "items": [
   {
    "DOI": "…",
    "title": "…",
    "author": "…",
    "published": "…",
    "container-title": "…"
   }
  ],
  "items-per-page": 8,
  "query": {
   "start-index": 0,
   "search-terms": "crispr"
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
