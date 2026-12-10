# CISA KEV

Vulnerabilities being exploited now. Official API of cisa.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `catalog` — Known exploited vulnerabilities catalog (newest last).

```
GET https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json
```

```js
const res = await ctx.data.http({ url: `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "title": "CISA Catalog of Known Exploited Vulnerabilities",
 "catalogVersion": "2026.12.09",
 "dateReleased": "2026-12-09T20:16:27.4496Z",
 "count": 1821,
 "vulnerabilities": [
  {
   "cveID": "CVE-2026-23871",
   "vendorProject": "Meta Platforms",
   "product": "WhatsApp",
   "vulnerabilityName": "Meta Platforms WhatsApp Improper Input Validation Vulnera…",
   "dateAdded": "2026-12-09",
   "shortDescription": "Meta Platforms WhatsApp contains an improper input valida…",
   "requiredAction": "Apply mitigations in accordance with vendor instructions,…",
   "dueDate": "2026-12-23",
   "knownRansomwareCampaignUse": "Unknown",
   "forensicTriage": "No",
   "notes": "https://www.whatsapp.com/security/advisories/2026 ; BOD 2…",
   "cwes": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
