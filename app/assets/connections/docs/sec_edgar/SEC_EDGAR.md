# SEC EDGAR

Official filings of US listed companies. Official API of sec.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `filings` — Company profile and latest filings by CIK.

```
GET https://data.sec.gov/submissions/CIK{cik}.json
```

- `cik` (required) — CIK with 10 digits. e.g. `0000320193`

```js
const res = await ctx.data.http({ url: `https://data.sec.gov/submissions/CIK${encodeURIComponent('0000320193')}.json`, headers: {"User-Agent":"Jarvis/1.0 (desktop assistant)"}, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "cik": "0000320193",
 "entityType": "operating",
 "sic": "3571",
 "sicDescription": "Electronic Computers",
 "ownerOrg": "06 Technology",
 "insiderTransactionForOwnerExists": 0,
 "insiderTransactionForIssuerExists": 1,
 "name": "Apple Inc.",
 "tickers": [
  "AAPL"
 ],
 "exchanges": [
  "Nasdaq"
 ],
 "ein": "942404110",
 "lei": null,
 "description": "",
 "website": ""
}
```

### `facts` — Reported financial facts (revenue, assets…).

```
GET https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json
```

- `cik` (required) — CIK with 10 digits. e.g. `0000320193`

```js
const res = await ctx.data.http({ url: `https://data.sec.gov/api/xbrl/companyfacts/CIK${encodeURIComponent('0000320193')}.json`, headers: {"User-Agent":"Jarvis/1.0 (desktop assistant)"}, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "cik": 320193,
 "entityName": "Apple Inc.",
 "facts": {
  "dei": {
   "EntityCommonStockSharesOutstanding": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "EntityPublicFloat": {
    "label": "…",
    "description": "…",
    "units": "…"
   }
  },
  "us-gaap": {
   "AccountsPayable": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "AccountsPayableCurrent": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "AccountsReceivableNetCurrent": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "AccruedIncomeTaxesCurrent": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "AccruedIncomeTaxesNoncurrent": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "AccruedLiabilities": {
    "label": "…",
    "description": "…",
    "units": "…"
   },
   "AccruedLiabilitiesCurrent": 
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
