# Zenodo

CERN's open repository: papers, datasets and research software. Official API of zenodo.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search records.

```
GET https://zenodo.org/api/records?q={query}&size=10
```

- `query` (required) — Search text. e.g. `climate model`

```js
const res = await ctx.data.http({ url: `https://zenodo.org/api/records?q=${encodeURIComponent('climate model')}&size=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "hits": {
  "hits": [
   {
    "created": "…",
    "modified": "…",
    "id": "…",
    "conceptrecid": "…",
    "doi": "…",
    "conceptdoi": "…",
    "doi_url": "…",
    "metadata": "…",
    "title": "…",
    "links": "…",
    "updated": "…",
    "recid": "…",
    "revision": "…",
    "files": "…"
   }
  ],
  "total": 688084
 },
 "aggregations": {
  "publication_date": {
   "buckets": [
    "…"
   ],
   "label": "Publication date"
  },
  "access_status": {
   "buckets": [
    "…"
   ],
   "label": "Access status"
  },
  "resource_type": {
   "buckets": [
    "…"
   ],
   "label": "Resource types"
  },
  "subject": {
   "buckets": [
    "…"
   ],
   "label": "Subjects"
  },
  "file_type": {
   "buckets": [
    "…"
   ],
   "label": "File type"
  }
 },
 "links": {
  "self": "https://zenodo.org/api/records?page=1&q=climate+model&siz…",
  "next": "https://zenodo.org/api/records?page=2&q=
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
