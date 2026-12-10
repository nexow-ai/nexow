# RxNorm

Normalised drug names (NIH). Official API of nlm.nih.gov.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `drugs` — Drug products containing a name.

```
GET https://rxnav.nlm.nih.gov/REST/drugs.json?name={name}
```

- `name` (required) — Drug name. e.g. `paracetamol`

```js
const res = await ctx.data.http({ url: `https://rxnav.nlm.nih.gov/REST/drugs.json?name=${encodeURIComponent('paracetamol')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "drugGroup": {
  "name": null,
  "conceptGroup": [
   {
    "tty": "…",
    "conceptProperties": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
