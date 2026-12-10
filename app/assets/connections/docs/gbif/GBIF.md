# GBIF

The planet's species and where they live. Official API of gbif.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `species` — Search species (scientific name, kingdom, family).

```
GET https://api.gbif.org/v1/species/search?q={query}&limit=8
```

- `query` (required) — Search text. e.g. `lince ibérico`

```js
const res = await ctx.data.http({ url: `https://api.gbif.org/v1/species/search?q=${encodeURIComponent('lince ibérico')}&limit=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "offset": 0,
 "limit": 8,
 "endOfRecords": false,
 "count": 10,
 "results": [
  {
   "key": 176685179,
   "datasetKey": "19491596-35ae-4a91-9a98-85cf505f1bd3",
   "nubKey": 2435261,
   "parentKey": 342422047,
   "parent": "Lynx",
   "kingdom": "ANIMALIA",
   "phylum": "CHORDATA",
   "order": "CARNIVORA",
   "family": "FELIDAE",
   "genus": "Lynx",
   "species": "Lynx pardinus",
   "kingdomKey": 342413975,
   "phylumKey": 342414157,
   "classKey": 342421406
  }
 ],
 "facets": []
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
