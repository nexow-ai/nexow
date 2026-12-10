# CIRCL CVE

Details of a vulnerability by CVE id. Official API of circl.lu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `cve` — One CVE by id.

```
GET https://cve.circl.lu/api/cve/{id}
```

- `id` (required) — CVE id. e.g. `CVE-2021-44228`

```js
const res = await ctx.data.http({ url: `https://cve.circl.lu/api/cve/${encodeURIComponent('CVE-2021-44228')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "dataType": "CVE_RECORD",
 "dataVersion": "5.1",
 "cveMetadata": {
  "state": "PUBLISHED",
  "cveId": "CVE-2021-44228",
  "assignerOrgId": "f0158376-9dc2-43b6-827c-5f631a4d8d09",
  "assignerShortName": "apache",
  "dateUpdated": "2025-10-21T23:25:23.121Z",
  "dateReserved": "2021-11-26T00:00:00.000Z",
  "datePublished": "2021-12-10T00:00:00.000Z"
 },
 "containers": {
  "cna": {
   "title": "Apache Log4j2 JNDI features do not protect against attack…",
   "providerMetadata": {
    "orgId": "…",
    "shortName": "…",
    "dateUpdated": "…"
   },
   "descriptions": [
    "…"
   ],
   "affected": [
    "…"
   ],
   "references": [
    "…"
   ],
   "credits": [
    "…"
   ],
   "metrics": [
    "…"
   ],
   "problemTypes": [
    "…"
   ],
   "x_generator": {
    "engine": "…"
   },
   "source": {
    "discovery": "…"
   },
   "x_gcve": [
    "…"
   ]
  },
  "adp": [
   {
    "providerMetada
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
