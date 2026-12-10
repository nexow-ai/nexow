# Greenhouse Job Boards

Open jobs of any company hiring with Greenhouse. Official API of greenhouse.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `jobs` — Open jobs of a company board.

```
GET https://boards-api.greenhouse.io/v1/boards/{company}/jobs
```

- `company` (required) — Board name. e.g. `airbnb`

```js
const res = await ctx.data.http({ url: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent('airbnb')}/jobs`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "jobs": [
  {
   "absolute_url": "https://careers.airbnb.com/positions/8365363?gh_jid=8365363",
   "data_compliance": [
    "…"
   ],
   "internal_job_id": 3614972,
   "location": {
    "name": "…"
   },
   "metadata": [
    "…"
   ],
   "id": 8365363,
   "updated_at": "2026-12-09T15:52:56-05:00",
   "requisition_id": "REQ52611",
   "title": "Account Executive (Hotels)",
   "company_name": "Airbnb",
   "first_published": "2026-11-10T04:49:33-05:00",
   "language": "en",
   "application_deadline": null
  }
 ],
 "meta": {
  "total": 182
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
