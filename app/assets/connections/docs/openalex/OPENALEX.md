# OpenAlex

Over 250 million papers, authors and institutions. Official API of openalex.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `works` — Search scholarly works (title, year, citations, DOI).

```
GET https://api.openalex.org/works?search={query}&per-page=8&select=id,display_name,publication_year,cited_by_count,doi
```

- `query` (required) — Search text. e.g. `large language models`

```js
const res = await ctx.data.http({ url: `https://api.openalex.org/works?search=${encodeURIComponent('large language models')}&per-page=8&select=id,display_name,publication_year,cited_by_count,doi`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "meta": {
  "notice": "No API key, so this request shares one free daily budget …",
  "count": 6157899,
  "db_response_time_ms": 1818,
  "page": 1,
  "per_page": 8,
  "groups_count": null,
  "x_query": {
   "oql": "get works with (large language models) in the title, abst…",
   "x_new_oql": "get works with (large language models) in the title, abst…",
   "oqo": {
    "get_rows": "…",
    "filter_rows": "…"
   },
   "url": "/works?filter=fulltext.search:large language models&per_p…",
   "order": "best matches first",
   "order_default": true
  },
  "cost_usd": 0.001
 },
 "results": [
  {
   "id": "https://openalex.org/W4362515116",
   "display_name": "A Survey of Large Language Models",
   "publication_year": 2026,
   "cited_by_count": 9266,
   "doi": "https://doi.org/10.1007/s11704-026-60308-3"
  }
 ],
 "group_by": []
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
