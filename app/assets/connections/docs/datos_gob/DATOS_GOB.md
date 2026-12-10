# datos.gob.es

Open data catalog of Spanish public administrations. Official API of datos.gob.es.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search datasets by title.

```
GET https://datos.gob.es/apidata/catalog/dataset/title/{query}?_pageSize=10
```

- `query` (required) — Search text. e.g. `turismo`

```js
const res = await ctx.data.http({ url: `https://datos.gob.es/apidata/catalog/dataset/title/${encodeURIComponent('turismo')}?_pageSize=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "format": "linked-data-api",
 "version": "0.2",
 "result": {
  "_about": "http://datos.gob.es/apidata/catalog/dataset/title/turismo…",
  "definition": "http://datos.gob.es/apidata/catalog/meta/dataset/title/_v…",
  "extendedMetadataVersion": "http://datos.gob.es/apidata/catalog/dataset/title/turismo…",
  "first": "http://datos.gob.es/apidata/catalog/dataset/title/turismo…",
  "isPartOf": {
   "_about": "http://datos.gob.es/apidata/catalog/dataset/title/turismo…",
   "definition": "http://datos.gob.es/apidata/catalog/meta/dataset/title/_v…",
   "hasPart": "http://datos.gob.es/apidata/catalog/dataset/title/turismo…",
   "type": "http://purl.org/linked-data/api/vocab#ListEndpoint"
  },
  "items": [
   {
    "_about": "…",
    "accrualPeriodicity": "…",
    "description": "…",
    "distribution": "…",
    "identifier": "…",
    "issued": "…",
    "keyword": "…",
    "license": "…",
    "m
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
