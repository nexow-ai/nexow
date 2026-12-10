# TheMealDB

Recipes from around the world with ingredients and steps. Official API of themealdb.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Recipes by dish name.

```
GET https://www.themealdb.com/api/json/v1/1/search.php?s={query}
```

- `query` (required) — Search text. e.g. `paella`

```js
const res = await ctx.data.http({ url: `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent('paella')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "meals": [
  {
   "idMeal": "53151",
   "strMeal": "Paella",
   "strMealAlternate": null,
   "strCategory": "Seafood",
   "strArea": "Spanish",
   "strCountry": "Spain",
   "strInstructions": "step 1\r\nHeat 1 tbsp of the oil in a wide, shallow pan. Ad…",
   "strMealThumb": "https://www.themealdb.com/images/media/meals/9bl20p176324…",
   "strTags": null,
   "strYoutube": "https://www.youtube.com/watch?v=vNBuXsTY15E",
   "strIngredient1": "Olive Oil",
   "strIngredient2": "Raw tiger prawns",
   "strIngredient3": "Parsley",
   "strIngredient4": "Dry sherry"
  }
 ]
}
```

### `random` — A random recipe.

```
GET https://www.themealdb.com/api/json/v1/1/random.php
```

```js
const res = await ctx.data.http({ url: `https://www.themealdb.com/api/json/v1/1/random.php`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "meals": [
  {
   "idMeal": "53484",
   "strMeal": "Simple heart of palm & tomato salad",
   "strMealAlternate": null,
   "strCategory": "Starter",
   "strArea": null,
   "strCountry": "Brazil",
   "strInstructions": "step 1\r\nMix together the hearts of palm, tomatoes and spr…",
   "strMealThumb": "https://www.themealdb.com/images/media/meals/7whfgi178267…",
   "strTags": null,
   "strYoutube": "",
   "strIngredient1": "Palm Hearts",
   "strIngredient2": "Cherry Tomatoes",
   "strIngredient3": "Spring Onions",
   "strIngredient4": "Sherry vinegar"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
