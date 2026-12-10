# BORME

Spanish Commercial Register Gazette: incorporations and appointments of the day. Official API of boe.es.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `summary` — Summary of one day (YYYYMMDD).

```
GET https://www.boe.es/datosabiertos/api/borme/sumario/{date}
```

- `date` (required) — Date YYYYMMDD. e.g. `20251201`

```js
const res = await ctx.data.http({ url: `https://www.boe.es/datosabiertos/api/borme/sumario/${encodeURIComponent('20251201')}`, headers: {"Accept":"application/json"}, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "status": {
  "code": "200",
  "text": "ok"
 },
 "data": {
  "sumario": {
   "metadatos": {
    "publicacion": "…",
    "fecha_publicacion": "…"
   },
   "diario": [
    "…"
   ]
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
