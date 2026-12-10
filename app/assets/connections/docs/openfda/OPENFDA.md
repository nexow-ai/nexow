# openFDA

Drug labels and adverse events (FDA). Official API of fda.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `drug_label` — Drug label (indications, warnings, dosage) by brand or generic name.

```
GET https://api.fda.gov/drug/label.json?search=openfda.generic_name:"{name}"&limit=1
```

- `name` (required) — Drug name in English. e.g. `ibuprofen`

```js
const res = await ctx.data.http({ url: `https://api.fda.gov/drug/label.json?search=openfda.generic_name:"${encodeURIComponent('ibuprofen')}"&limit=1`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "meta": {
  "disclaimer": "Do not rely on openFDA to make decisions regarding medica…",
  "terms": "https://open.fda.gov/terms/",
  "license": "https://open.fda.gov/license/",
  "last_updated": "2026-12-09",
  "results": {
   "skip": 0,
   "limit": 1,
   "total": 1179
  }
 },
 "results": [
  {
   "spl_product_data_elements": [
    "…"
   ],
   "active_ingredient": [
    "…"
   ],
   "purpose": [
    "…"
   ],
   "indications_and_usage": [
    "…"
   ],
   "warnings": [
    "…"
   ],
   "do_not_use": [
    "…"
   ],
   "ask_doctor": [
    "…"
   ],
   "ask_doctor_or_pharmacist": [
    "…"
   ],
   "when_using": [
    "…"
   ],
   "stop_use": [
    "…"
   ],
   "pregnancy_or_breast_feeding": [
    "…"
   ],
   "keep_out_of_reach_of_children": [
    "…"
   ],
   "dosage_and_administration": [
    "…"
   ],
   "storage_and_handling": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
