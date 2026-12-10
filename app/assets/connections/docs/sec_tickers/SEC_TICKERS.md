# SEC EDGAR Submissions

Filing history summary of a US listed company, from the SEC. Official API of sec.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `company_facts` — Filing history summary of a US company by CIK (10 digits, zero-padded).

```
GET https://data.sec.gov/submissions/CIK{cik}.json
```

- `cik` (required) — Company CIK, 10 digits (Apple is 0000320193). e.g. `0000320193`

```js
const res = await ctx.data.http({ url: `https://data.sec.gov/submissions/CIK${encodeURIComponent('0000320193')}.json`, cacheSeconds: 120 })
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

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
