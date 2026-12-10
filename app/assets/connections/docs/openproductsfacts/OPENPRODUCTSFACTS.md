# Open Products Facts

Everyday products by barcode. Official API of openproductsfacts.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `barcode` — Product by barcode.

```
GET https://world.openproductsfacts.org/api/v2/product/{code}.json
```

- `code` (required) — Barcode. e.g. `8905950000709`

```js
const res = await ctx.data.http({ url: `https://world.openproductsfacts.org/api/v2/product/${encodeURIComponent('8905950000709')}.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": "8905950000709",
 "product": {
  "_id": "8905950000709",
  "_keywords": [],
  "added_countries_tags": [],
  "checkers_tags": [],
  "code": "8905950000709",
  "codes_tags": [
   "code-13"
  ],
  "complete": 0,
  "completeness": 0,
  "correctors_tags": [],
  "countries": "India",
  "countries_hierarchy": [
   "en:india"
  ],
  "countries_lc": "en",
  "countries_tags": [
   "en:india"
  ],
  "created_t": 1796891728
 },
 "status": 1,
 "status_verbose": "product found"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
