# Remotive

Remote job offers on Remotive that match your search. Official API of remotive.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Remote jobs matching the text.

```
GET https://remotive.com/api/remote-jobs?search={query}&limit=10
```

- `query` (required) — Search text. e.g. `designer`

```js
const res = await ctx.data.http({ url: `https://remotive.com/api/remote-jobs?search=${encodeURIComponent('designer')}&limit=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "00-warning": "Remotive main domain moved to remotive.com ! Please make …",
 "0-legal-notice": "Legal warning - Hey, thanks for using Remotive's API, we …",
 "job-count": 14,
 "total-job-count": 14,
 "jobs": [
  {
   "id": 2086540,
   "url": "https://remotive.com/remote-jobs/sales/inside-sales-contr…",
   "title": "Inside Sales Contractor",
   "company_name": "Credit Wellness, LLC",
   "company_logo": "https://remotive.com/job/2086540/logo",
   "category": "Sales",
   "tags": [
    "…"
   ],
   "job_type": "full_time",
   "publication_date": "2026-12-08T21:48:02",
   "candidate_required_location": "Worldwide",
   "salary": "OTE $25k - $35k",
   "description": "<p dir=\"ltr\" style=\"line-height: 1.38; background-color: …",
   "company_logo_url": "https://remotive.com/job/2086540/logo"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
