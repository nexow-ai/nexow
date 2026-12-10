# iNaturalist

Plants and animals observed by the community. Official API of inaturalist.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `taxa` — Taxa by common or scientific name (with photo and observations).

```
GET https://api.inaturalist.org/v1/taxa?q={query}&per_page=6&locale=es
```

- `query` (required) — Search text. e.g. `encina`

```js
const res = await ctx.data.http({ url: `https://api.inaturalist.org/v1/taxa?q=${encodeURIComponent('encina')}&per_page=6&locale=es`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "total_results": 17,
 "page": 1,
 "per_page": 6,
 "results": [
  {
   "id": 861028,
   "rank": "subgenus",
   "rank_level": 15,
   "iconic_taxon_id": 47126,
   "ancestor_ids": [
    "…"
   ],
   "is_active": true,
   "name": "Cerris",
   "parent_id": 47851,
   "ancestry": "48460/47126/211194/47125/47124/47853/47852/47851",
   "extinct": false,
   "provisional": false,
   "default_photo": {
    "id": "…",
    "license_code": "…",
    "attribution": "…",
    "url": "…",
    "original_dimensions": "…",
    "flags": "…",
    "attribution_name": "…",
    "square_url": "…",
    "medium_url": "…"
   },
   "taxon_changes_count": 0,
   "taxon_schemes_count": 1
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
