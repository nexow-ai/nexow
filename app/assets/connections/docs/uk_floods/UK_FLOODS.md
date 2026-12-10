# UK Environment Agency

Flood warnings in England. Official API of environment.data.gov.uk.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `floods` — Current flood warnings and alerts.

```
GET https://environment.data.gov.uk/flood-monitoring/id/floods
```

```js
const res = await ctx.data.http({ url: `https://environment.data.gov.uk/flood-monitoring/id/floods`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "@context": "http://environment.data.gov.uk/flood-monitoring/meta/cont…",
 "meta": {
  "publisher": "Environment Agency",
  "licence": "http://www.nationalarchives.gov.uk/doc/open-government-li…",
  "documentation": "http://environment.data.gov.uk/flood-monitoring/doc/refer…",
  "version": "0.9",
  "comment": "Status: Beta service",
  "hasFormat": [
   "http://environment.data.gov.uk/flood-monitoring/id/floods…"
  ]
 },
 "items": [
  {
   "@id": "http://environment.data.gov.uk/flood-monitoring/id/floods…",
   "description": "Clanfield Brook for Clanfield Village and the Shill Brook…",
   "eaAreaName": "Thames",
   "eaRegionName": "No longer used",
   "floodArea": {
    "@id": "…",
    "county": "…",
    "notation": "…",
    "polygon": "…",
    "riverOrSea": "…"
   },
   "floodAreaID": "061WAF23ThmsTrbs",
   "isTidal": false,
   "message": "There is no longer a threat of flooding.\nWea
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
