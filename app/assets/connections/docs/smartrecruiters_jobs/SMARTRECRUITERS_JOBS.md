# SmartRecruiters

Open jobs of companies hiring with SmartRecruiters. Official API of smartrecruiters.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `jobs` — Open jobs of a company.

```
GET https://api.smartrecruiters.com/v1/companies/{company}/postings?limit=30
```

- `company` (required) — Company identifier. e.g. `Visa`

```js
const res = await ctx.data.http({ url: `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent('Visa')}/postings?limit=30`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "offset": 0,
 "limit": 30,
 "totalFound": 0,
 "content": []
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
