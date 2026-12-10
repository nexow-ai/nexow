# Internet Archive

Books, audio, video and archived sites from the largest digital library. Official API of archive.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Internet Archive items (identifier, title, type, year).

```
GET https://archive.org/advancedsearch.php?q={query}&fl[]=identifier&fl[]=title&fl[]=mediatype&fl[]=year&rows=10&output=json
```

- `query` (required) — Search text. e.g. `apollo 11`

```js
const res = await ctx.data.http({ url: `https://archive.org/advancedsearch.php?q=${encodeURIComponent('apollo 11')}&fl[]=identifier&fl[]=title&fl[]=mediatype&fl[]=year&rows=10&output=json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "responseHeader": {
  "status": 0,
  "QTime": 101,
  "params": {
   "query": "((text:apollo OR text:apollo OR text__reviews:apollo)(tex…",
   "qin": "apollo 11",
   "fields": "identifier,title,mediatype,year",
   "wt": "json",
   "rows": 10,
   "start": 0
  }
 },
 "response": {
  "numFound": 12251,
  "start": 0,
  "docs": [
   {
    "identifier": "…",
    "mediatype": "…",
    "title": "…",
    "year": "…"
   }
  ]
 }
}
```

### `wayback` — Closest Wayback Machine snapshot of a URL.

```
GET https://archive.org/wayback/available?url={url}
```

- `url` (required) — The address. e.g. `example.com`

```js
const res = await ctx.data.http({ url: `https://archive.org/wayback/available?url=${encodeURIComponent('example.com')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "url": "example.com",
 "archived_snapshots": {
  "closest": {
   "status": "200",
   "available": true,
   "url": "http://web.archive.org/web/20261209200844/https://example…",
   "timestamp": "20261209200844"
  }
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
