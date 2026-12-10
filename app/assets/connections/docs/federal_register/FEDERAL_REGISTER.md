# Federal Register

Official US Government rules and notices. Official API of federalregister.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Federal Register documents.

```
GET https://www.federalregister.gov/api/v1/documents.json?conditions[term]={query}&per_page=8&order=newest
```

- `query` (required) — Search text. e.g. `artificial intelligence`

```js
const res = await ctx.data.http({ url: `https://www.federalregister.gov/api/v1/documents.json?conditions[term]=${encodeURIComponent('artificial intelligence')}&per_page=8&order=newest`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "description": "Documents matching 'artificial intelligence'",
 "count": 1644,
 "total_pages": 206,
 "next_page_url": "https://www.federalregister.gov/api/v1/documents?conditio…",
 "results": [
  {
   "title": "Prediction Markets; Public Interest Determinations",
   "type": "Rule",
   "abstract": "The Commodity Futures Trading Commission (\"Commission\" or…",
   "document_number": "2026-25000",
   "html_url": "https://www.federalregister.gov/documents/2026/12/09/2026…",
   "pdf_url": "https://www.govinfo.gov/content/pkg/FR-2026-12-09/pdf/202…",
   "public_inspection_pdf_url": "https://public-inspection.federalregister.gov/2026-25000.…",
   "publication_date": "2026-12-09",
   "agencies": [
    "…"
   ],
   "excerpts": "information, or to attempt to obtain such information ill…"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
