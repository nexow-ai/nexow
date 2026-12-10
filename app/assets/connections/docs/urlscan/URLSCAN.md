# urlscan.io

Public scans of websites: whether they are malicious and what they load. Official API of urlscan.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Scans of a domain.

```
GET https://urlscan.io/api/v1/search/?q=domain:{domain}&size=10
```

- `domain` (required) — Domain. e.g. `example.com`

```js
const res = await ctx.data.http({ url: `https://urlscan.io/api/v1/search/?q=domain:${encodeURIComponent('example.com')}&size=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "results": [
  {
   "submitter": {},
   "canonical": {
    "task": "…",
    "page": "…"
   },
   "task": {
    "visibility": "…",
    "method": "…",
    "domain": "…",
    "apexDomain": "…",
    "time": "…",
    "uuid": "…",
    "url": "…",
    "tags": "…"
   },
   "stats": {
    "uniqIPs": "…",
    "uniqCountries": "…",
    "dataLength": "…",
    "encodedDataLength": "…",
    "requests": "…"
   },
   "page": {
    "server": "…",
    "redirected": "…",
    "ip": "…",
    "apexDomainAgeDays": "…",
    "mimeType": "…",
    "title": "…",
    "url": "…",
    "tlsValidDays": "…",
    "tlsAgeDays": "…",
    "domainAgeDays": "…",
    "tlsValidFrom": "…",
    "domain": "…",
    "umbrellaRank": "…",
    "apexDomain": "…"
   },
   "labels": [],
   "_id": "01a25f9d-ea90-774f-9173-a61e1ebbf787",
   "_score": null,
   "sort": [
    "…"
   ],
   "result": "https://urlscan.io/api/v1/result/01a25f9d-
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
