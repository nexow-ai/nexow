# NIST NVD

Official CVE vulnerabilities. Official API of nvd.nist.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — CVEs matching a keyword (id, severity, description).

```
GET https://services.nvd.nist.gov/rest/json/cves/2.0?keywordSearch={query}&resultsPerPage=8
```

- `query` (required) — Search text. e.g. `openssl`

```js
const res = await ctx.data.http({ url: `https://services.nvd.nist.gov/rest/json/cves/2.0?keywordSearch=${encodeURIComponent('openssl')}&resultsPerPage=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "resultsPerPage": 8,
 "startIndex": 0,
 "totalResults": 721,
 "format": "NVD_CVE",
 "version": "2.0",
 "timestamp": "2026-12-10T11:07:34.048",
 "vulnerabilities": [
  {
   "cve": {
    "id": "…",
    "sourceIdentifier": "…",
    "published": "…",
    "lastModified": "…",
    "vulnStatus": "…",
    "cveTags": "…",
    "descriptions": "…",
    "affected": "…",
    "metrics": "…",
    "weaknesses": "…",
    "configurations": "…",
    "references": "…"
   }
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
