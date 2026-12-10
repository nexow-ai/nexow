# Open Beauty Facts

Cosmetics by barcode: ingredients and brand. Official API of openbeautyfacts.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `barcode` — Cosmetic product by barcode.

```
GET https://world.openbeautyfacts.org/api/v2/product/{code}.json
```

- `code` (required) — Barcode. e.g. `6001374035784`

```js
const res = await ctx.data.http({ url: `https://world.openbeautyfacts.org/api/v2/product/${encodeURIComponent('6001374035784')}.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": "6001374035784",
 "product": {
  "_id": "6001374035784",
  "_keywords": [
   "anti-perspirant"
  ],
  "added_countries_tags": [],
  "brands": "Shower to Shower",
  "brands_tags": [
   "Shower to Shower"
  ],
  "checkers_tags": [],
  "code": "6001374035784",
  "codes_tags": [
   "code-13"
  ],
  "complete": 0,
  "completeness": 0.383333333333333,
  "correctors_tags": [],
  "countries": "France",
  "countries_hierarchy": [
   "en:france"
  ],
  "countries_lc": "en"
 },
 "status": 1,
 "status_verbose": "product found"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
