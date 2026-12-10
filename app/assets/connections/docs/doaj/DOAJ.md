# DOAJ

Articles from open access journals. Official API of doaj.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search articles.

```
GET https://doaj.org/api/search/articles/{query}?pageSize=10
```

- `query` (required) — Search text. e.g. `microplastics`

```js
const res = await ctx.data.http({ url: `https://doaj.org/api/search/articles/${encodeURIComponent('microplastics')}?pageSize=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "total": 7338,
 "page": 1,
 "pageSize": 10,
 "timestamp": "2026-12-10T11:07:36.379963Z",
 "query": "microplastics",
 "results": [
  {
   "last_updated": "2026-07-25T06:48:16Z",
   "bibjson": {
    "identifier": "…",
    "journal": "…",
    "month": "…",
    "end_page": "…",
    "keywords": "…",
    "year": "…",
    "start_page": "…",
    "subject": "…",
    "author": "…",
    "link": "…",
    "abstract": "…",
    "title": "…"
   },
   "id": "000984ae70dc402ea130140db192c19d",
   "created_date": "2026-07-25T06:48:16Z"
  }
 ],
 "next": "https://doaj.org/api/v4/search/articles/microplastics?pag…",
 "last": "https://doaj.org/api/v4/search/articles/microplastics?pag…"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
