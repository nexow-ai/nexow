# SWAPI

The whole Star Wars universe. Official API of swapi.dev.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `people` — Star Wars characters by name.

```
GET https://swapi.dev/api/people/?search={query}
```

- `query` (required) — Search text. e.g. `skywalker`

```js
const res = await ctx.data.http({ url: `https://swapi.dev/api/people/?search=${encodeURIComponent('skywalker')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "count": 3,
 "next": null,
 "previous": null,
 "results": [
  {
   "name": "Luke Skywalker",
   "height": "172",
   "mass": "77",
   "hair_color": "blond",
   "skin_color": "fair",
   "eye_color": "blue",
   "birth_year": "19BBY",
   "gender": "male",
   "homeworld": "https://swapi.dev/api/planets/1/",
   "films": [
    "…"
   ],
   "species": [],
   "vehicles": [
    "…"
   ],
   "starships": [
    "…"
   ],
   "created": "2014-12-09T13:50:51.644000Z"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
