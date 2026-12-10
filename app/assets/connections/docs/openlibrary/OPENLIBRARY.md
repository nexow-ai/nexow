# Open Library

Open catalog of millions of books: authors, editions and covers. Official API of openlibrary.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search books (title, author, first publish year, editions).

```
GET https://openlibrary.org/search.json?q={query}&limit=8
```

- `query` (required) — Search text. e.g. `cien años de soledad`

```js
const res = await ctx.data.http({ url: `https://openlibrary.org/search.json?q=${encodeURIComponent('cien años de soledad')}&limit=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "numFound": 196,
 "start": 0,
 "numFoundExact": true,
 "num_found": 196,
 "documentation_url": "https://openlibrary.org/dev/docs/api/search",
 "q": "cien años de soledad",
 "offset": null,
 "docs": [
  {
   "author_key": [
    "…"
   ],
   "author_name": [
    "…"
   ],
   "cover_edition_key": "OL37050600M",
   "cover_height": 1024,
   "cover_i": 12627383,
   "cover_width": 673,
   "ebook_access": "borrowable",
   "edition_count": 209,
   "first_publish_year": 1967,
   "has_fulltext": true,
   "ia": [
    "…"
   ],
   "ia_collection": [
    "…"
   ],
   "key": "/works/OL274505W",
   "language": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
