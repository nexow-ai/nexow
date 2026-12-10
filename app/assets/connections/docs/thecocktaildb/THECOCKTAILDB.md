# TheCocktailDB

Cocktails with ingredients and preparation. Official API of thecocktaildb.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Cocktails by name.

```
GET https://www.thecocktaildb.com/api/json/v1/1/search.php?s={query}
```

- `query` (required) — Search text. e.g. `mojito`

```js
const res = await ctx.data.http({ url: `https://www.thecocktaildb.com/api/json/v1/1/search.php?s=${encodeURIComponent('mojito')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "drinks": [
  {
   "idDrink": "11000",
   "strDrink": "Mojito",
   "strDrinkAlternate": null,
   "strTags": "IBA,ContemporaryClassic,Alcoholic,USA,Asia,Vegan,Citrus,B…",
   "strVideo": null,
   "strCategory": "Cocktail",
   "strIBA": "Contemporary Classics",
   "strAlcoholic": "Alcoholic",
   "strGlass": "Highball glass",
   "strInstructions": "Muddle mint leaves with sugar and lime juice. Add a splas…",
   "strInstructionsES": "Mezcle las hojas de menta con el azúcar y el zumo de lima…",
   "strInstructionsDE": "Minzblätter mit Zucker und Limettensaft verrühren. Füge e…",
   "strInstructionsFR": "Mélanger les feuilles de menthe avec le sucre et le jus d…",
   "strInstructionsIT": "Pestare le foglie di menta con lo zucchero e il succo di …"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
