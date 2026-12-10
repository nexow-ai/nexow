# PokéAPI

Every Pokémon with its types and stats. Official API of pokeapi.co.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `pokemon` — A Pokémon by name or number.

```
GET https://pokeapi.co/api/v2/pokemon/{name}
```

- `name` (required) — Name or number. e.g. `pikachu`

```js
const res = await ctx.data.http({ url: `https://pokeapi.co/api/v2/pokemon/${encodeURIComponent('pikachu')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "id": 25,
 "name": "pikachu",
 "base_experience": 112,
 "height": 4,
 "is_default": true,
 "order": 35,
 "weight": 60,
 "abilities": [
  {
   "is_hidden": false,
   "slot": 1,
   "ability": {
    "name": "…",
    "url": "…"
   }
  }
 ],
 "past_abilities": [
  {
   "generation": {
    "name": "…",
    "url": "…"
   },
   "abilities": [
    "…"
   ]
  }
 ],
 "forms": [
  {
   "name": "pikachu",
   "url": "https://pokeapi.co/api/v2/pokemon-form/25/"
  }
 ],
 "game_indices": [
  {
   "game_index": 84,
   "version": {
    "name": "…",
    "url": "…"
   }
  }
 ],
 "held_items": [
  {
   "item": {
    "name": "…",
    "url": "…"
   },
   "version_details": [
    "…"
   ]
  }
 ],
 "location_area_encounters": "https://pokeapi.co/api/v2/pokemon/25/encounters",
 "moves": [
  {
   "move": {
    "name": "…",
    "url": "…"
   },
   "version_group_details": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
