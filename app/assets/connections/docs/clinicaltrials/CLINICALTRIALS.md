# ClinicalTrials.gov

Clinical trials running worldwide. Official API of clinicaltrials.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search clinical trials (title, status, conditions).

```
GET https://clinicaltrials.gov/api/v2/studies?query.term={query}&pageSize=8&fields=NCTId,BriefTitle,OverallStatus,Condition
```

- `query` (required) — Search text. e.g. `alzheimer`

```js
const res = await ctx.data.http({ url: `https://clinicaltrials.gov/api/v2/studies?query.term=${encodeURIComponent('alzheimer')}&pageSize=8&fields=NCTId,BriefTitle,OverallStatus,Condition`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "studies": [
  {
   "protocolSection": {
    "identificationModule": "…",
    "statusModule": "…",
    "conditionsModule": "…"
   }
  }
 ],
 "nextPageToken": "ZVNj7o2Elu8o3lp9WsCip7LumpOQJJxuZPas3fg"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
