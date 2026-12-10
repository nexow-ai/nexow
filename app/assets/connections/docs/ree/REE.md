# Red Eléctrica

Electricity price and generation in Spain. Official API of ree.es.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `generation` — Spain's electricity generation by source over a date range (YYYY-MM-DD).

```
GET https://apidatos.ree.es/es/datos/generacion/estructura-generacion?start_date={start}T00:00&end_date={end}T23:59&time_trunc=day
```

- `start` (required) — Start date. e.g. `2025-06-01`
- `end` (required) — End date. e.g. `2025-06-02`

```js
const res = await ctx.data.http({ url: `https://apidatos.ree.es/es/datos/generacion/estructura-generacion?start_date=${encodeURIComponent('2025-06-01')}T00:00&end_date=${encodeURIComponent('2025-06-02')}T23:59&time_trunc=day`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "data": {
  "type": "Generación por tecnología",
  "id": "gen1",
  "attributes": {
   "title": "Generación por tecnología",
   "last-update": "2026-12-09T00:37:25.000+01:00",
   "description": null
  },
  "meta": {
   "cache-control": {
    "cache": "…"
   }
  }
 },
 "included": [
  {
   "type": "Hidráulica",
   "id": "10288",
   "groupId": "1",
   "attributes": {
    "title": "…",
    "description": "…",
    "color": "…",
    "icon": "…",
    "type": "…",
    "magnitude": "…",
    "composite": "…",
    "last-update": "…",
    "values": "…"
   }
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
