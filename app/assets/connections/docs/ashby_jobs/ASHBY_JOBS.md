# Ashby Job Boards

Open jobs of companies hiring with Ashby. Official API of ashbyhq.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `jobs` — Open jobs of a company board.

```
GET https://api.ashbyhq.com/posting-api/job-board/{company}
```

- `company` (required) — Board name. e.g. `notion`

```js
const res = await ctx.data.http({ url: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent('notion')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "jobs": [
  {
   "id": "939da8ac-3f55-4e23-8b13-ed4867a8f4e0",
   "title": "Head of Global Security Assurance",
   "department": "Security",
   "team": "Security",
   "employmentType": "FullTime",
   "location": "San Francisco, California",
   "secondaryLocations": [],
   "publishedAt": "2026-11-25T20:53:40.125+00:00",
   "isListed": true,
   "isRemote": true,
   "workplaceType": "Hybrid",
   "address": {
    "postalAddress": "…"
   },
   "jobUrl": "https://jobs.ashbyhq.com/notion/939da8ac-3f55-4e23-8b13-e…",
   "applyUrl": "https://jobs.ashbyhq.com/notion/939da8ac-3f55-4e23-8b13-e…"
  }
 ],
 "apiVersion": "1"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
