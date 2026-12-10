# Open Food Facts

Ingredients, Nutri-Score and allergens of millions of products. Official API of openfoodfacts.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `product` — Product by barcode (name, brand, Nutri-Score, nutriments, allergens).

```
GET https://world.openfoodfacts.org/api/v2/product/{barcode}?fields=product_name,brands,nutriscore_grade,nutriments,allergens_tags,ingredients_text
```

- `barcode` (required) — Barcode. e.g. `3017624010701`

```js
const res = await ctx.data.http({ url: `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent('3017624010701')}?fields=product_name,brands,nutriscore_grade,nutriments,allergens_tags,ingredients_text`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": "3017624010701",
 "product": {
  "allergens_tags": [
   "en:nuts"
  ],
  "brands": "Ferrero",
  "ingredients_text": "sugar, palm oil, hazelnuts, skimmed milk powder, fat redu…",
  "nutriments": {
   "added-sugars": 0,
   "added-sugars_100g": 0,
   "added-sugars_modifier": "~",
   "added-sugars_unit": "g",
   "added-sugars_value": 0,
   "carbohydrates": 57.5,
   "carbohydrates_100g": 57.5,
   "carbohydrates_unit": "g",
   "carbohydrates_value": 57.5,
   "energy": 2228,
   "energy-kcal": 539,
   "energy-kcal_100g": 539,
   "energy-kcal_unit": "kcal",
   "energy-kcal_value": 539
  },
  "nutriscore_grade": "e",
  "nutrition_data": "on",
  "nutrition_data_prepared_per": "100g",
  "product_name": "Nutella"
 },
 "status": 1,
 "status_verbose": "product found"
}
```

### `search` — Search products by name.

```
GET https://search.openfoodfacts.org/search?q={query}&page_size=8&fields=code,product_name,brands,nutriscore_grade
```

- `query` (required) — Search text. e.g. `gazpacho`

```js
const res = await ctx.data.http({ url: `https://search.openfoodfacts.org/search?q=${encodeURIComponent('gazpacho')}&page_size=8&fields=code,product_name,brands,nutriscore_grade`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "hits": [
  {
   "code": "01636200",
   "nutriscore_grade": "unknown",
   "product_name": "Gazpacho",
   "_score": 13.691334
  }
 ],
 "aggregations": null,
 "facets": {},
 "charts": {},
 "page": 1,
 "page_size": 8,
 "page_count": 17,
 "debug": null,
 "took": 7,
 "timed_out": false,
 "count": 132,
 "is_count_exact": true,
 "warnings": null
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
