# D&D 5e API

Dungeons & Dragons spells, monsters and rules. Official API of dnd5eapi.co.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `monster` — A D&D monster by index (lowercase with dashes).

```
GET https://www.dnd5eapi.co/api/2014/monsters/{index}
```

- `index` (required) — Monster index. e.g. `adult-red-dragon`

```js
const res = await ctx.data.http({ url: `https://www.dnd5eapi.co/api/2014/monsters/${encodeURIComponent('adult-red-dragon')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "index": "adult-red-dragon",
 "name": "Adult Red Dragon",
 "size": "Huge",
 "type": "dragon",
 "alignment": "chaotic evil",
 "armor_class": [
  {
   "type": "natural",
   "value": 19
  }
 ],
 "hit_points": 256,
 "hit_dice": "19d12",
 "hit_points_roll": "19d12+133",
 "speed": {
  "walk": "40 ft.",
  "climb": "40 ft.",
  "fly": "80 ft."
 },
 "strength": 27,
 "dexterity": 10,
 "constitution": 25,
 "intelligence": 16
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
