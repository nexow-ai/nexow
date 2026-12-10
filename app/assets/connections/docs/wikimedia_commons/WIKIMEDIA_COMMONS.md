# Wikimedia Commons

Wikipedia's free photos and files. Official API of commons.wikimedia.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search files on Wikimedia Commons.

```
GET https://commons.wikimedia.org/w/api.php?action=query&list=search&srsearch={query}&srnamespace=6&srlimit=8&format=json&origin=*
```

- `query` (required) — Search text. e.g. `Alhambra`

```js
const res = await ctx.data.http({ url: `https://commons.wikimedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent('Alhambra')}&srnamespace=6&srlimit=8&format=json&origin=*`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "batchcomplete": "",
 "continue": {
  "sroffset": 8,
  "continue": "-||"
 },
 "query": {
  "searchinfo": {
   "totalhits": 23221
  },
  "search": [
   {
    "ns": "…",
    "title": "…",
    "pageid": "…",
    "size": "…",
    "wordcount": "…",
    "snippet": "…",
    "timestamp": "…"
   }
  ]
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
