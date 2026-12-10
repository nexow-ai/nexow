# Arbeitnow

Job offers in Europe and remote. Official API of arbeitnow.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `jobs` — Latest job offers (title, company, location, remote).

```
GET https://www.arbeitnow.com/api/job-board-api
```

```js
const res = await ctx.data.http({ url: `https://www.arbeitnow.com/api/job-board-api`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": [
  {
   "slug": "senior-sales-steering-manager-compensation-planning-230073",
   "company_name": "autoscout24",
   "title": "Senior Sales Steering Manager – Compensation & Planning (…",
   "description": "&lt;p&gt;Als &lt;strong&gt;Senior Sales Operations Manage…",
   "remote": false,
   "url": "https://www.arbeitnow.com/jobs/companies/autoscout24/seni…",
   "tags": [
    "…"
   ],
   "job_types": [],
   "location": "",
   "created_at": 1796896520
  }
 ],
 "links": {
  "first": "https://www.arbeitnow.com/api/job-board-api?page=1",
  "last": null,
  "prev": null,
  "next": "https://www.arbeitnow.com/api/job-board-api?page=2"
 },
 "meta": {
  "current_page": 1,
  "current_page_url": "https://www.arbeitnow.com/api/job-board-api?page=1",
  "from": 1,
  "path": "https://www.arbeitnow.com/api/job-board-api",
  "per_page": 300,
  "to": 300,
  "terms": "This is a free public API for 
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
