# CIMA (AEMPS)

Medicines authorized in Spain: leaflet, data sheet and prescription status. Official API of aemps.gob.es.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search medicines by name.

```
GET https://cima.aemps.es/cima/rest/medicamentos?nombre={query}&pagesize=10
```

- `query` (required) — Search text. e.g. `ibuprofeno`

```js
const res = await ctx.data.http({ url: `https://cima.aemps.es/cima/rest/medicamentos?nombre=${encodeURIComponent('ibuprofeno')}&pagesize=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "totalFilas": 137,
 "pagina": 1,
 "tamanioPagina": 10,
 "resultados": [
  {
   "nregistro": "80298",
   "nombre": "GRIPPOSTAD CON IBUPROFENO 200 MG/5 MG COMPRIMIDOS RECUBIE…",
   "labtitular": "Laboratorio Stada S.L.",
   "labcomercializador": "Laboratorio Stada S.L.",
   "cpresc": "Sin Receta",
   "estado": {
    "aut": "…",
    "rev": "…"
   },
   "comerc": false,
   "receta": false,
   "generico": false,
   "conduc": true,
   "triangulo": false,
   "huerfano": false,
   "biosimilar": false,
   "nosustituible": {
    "id": "…",
    "nombre": "…"
   }
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
