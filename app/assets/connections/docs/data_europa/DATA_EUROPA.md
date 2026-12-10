# data.europa.eu

Open data portal of the European Union. Official API of data.europa.eu.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `datasets` — Search EU open datasets.

```
GET https://data.europa.eu/api/hub/search/search?q={query}&limit=8&filter=dataset
```

- `query` (required) — Search text. e.g. `energía renovable`

```js
const res = await ctx.data.http({ url: `https://data.europa.eu/api/hub/search/search?q=${encodeURIComponent('energía renovable')}&limit=8&filter=dataset`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "result": {
  "index": "dataset",
  "count": 39570,
  "results": [
   {
    "identifier": "…",
    "country": "…",
    "corporate-body-classification": "…",
    "keywords": "…",
    "resource": "…",
    "catalog": "…",
    "translation_meta": "…",
    "description": "…",
    "index": "…",
    "language": "…",
    "title": "…",
    "distributions": "…",
    "is_hvd": "…",
    "quality_meas": "…"
   }
  ],
  "facets": [
   {
    "id": "…",
    "title": "…",
    "items": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
