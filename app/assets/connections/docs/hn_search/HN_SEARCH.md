# Hacker News Search

Search all of Hacker News history. Official API of hn.algolia.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search stories.

```
GET https://hn.algolia.com/api/v1/search?query={query}&tags=story&hitsPerPage=10
```

- `query` (required) — Search text. e.g. `local-first`

```js
const res = await ctx.data.http({ url: `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent('local-first')}&tags=story&hitsPerPage=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "exhaustive": {
  "nbHits": false,
  "typo": false
 },
 "exhaustiveNbHits": false,
 "exhaustiveTypo": false,
 "hits": [
  {
   "_highlightResult": {
    "author": "…",
    "title": "…",
    "url": "…"
   },
   "_tags": [
    "…"
   ],
   "author": "gasull",
   "children": [
    "…"
   ],
   "created_at": "2025-07-05T14:45:39Z",
   "created_at_i": 1751726739,
   "num_comments": 297,
   "objectID": "44473135",
   "points": 883,
   "story_id": 44473135,
   "title": "Local-first software (2019)",
   "updated_at": "2026-05-26T05:21:38Z",
   "url": "https://www.inkandswitch.com/essay/local-first/"
  }
 ],
 "hitsPerPage": 10,
 "nbHits": 1649,
 "nbPages": 100,
 "page": 0,
 "params": "query=local-first&tags=story&hitsPerPage=10&advancedSynta…",
 "processingTimeMS": 12,
 "processingTimingsMS": {
  "_request": {
   "queue": 10,
   "roundTrip": 24
  },
  "afterFetch": {
   "format": {
    "total"
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
