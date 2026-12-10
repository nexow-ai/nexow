# Project Gutenberg

Over 70,000 free public-domain books. Official API of gutenberg.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Project Gutenberg books (title, authors, download links).

```
GET https://gutendex.com/books/?search={query}
```

- `query` (required) — Search text. e.g. `dickens`

```js
const res = await ctx.data.http({ url: `https://gutendex.com/books/?search=${encodeURIComponent('dickens')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "count": 231,
 "next": "https://gutendex.com/books/?page=2&search=dickens",
 "previous": null,
 "results": [
  {
   "id": 98,
   "title": "A Tale of Two Cities",
   "authors": [
    "…"
   ],
   "summaries": [
    "…"
   ],
   "editors": [],
   "translators": [],
   "subjects": [
    "…"
   ],
   "bookshelves": [
    "…"
   ],
   "languages": [
    "…"
   ],
   "copyright": false,
   "media_type": "Text",
   "formats": {
    "text/html": "…",
    "application/epub+zip": "…",
    "application/x-mobipocket-ebook": "…",
    "application/rdf+xml": "…",
    "image/jpeg": "…",
    "application/octet-stream": "…",
    "text/plain; charset=utf-8": "…"
   },
   "download_count": 50704
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
