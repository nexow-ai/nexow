# PoetryDB

Classic English poems by author or title. Official API of poetrydb.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `by_title` — Poems whose title contains the text.

```
GET https://poetrydb.org/title/{title}
```

- `title` (required) — Words of the title. e.g. `Ozymandias`

```js
const res = await ctx.data.http({ url: `https://poetrydb.org/title/${encodeURIComponent('Ozymandias')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "title": "Ozymandias",
  "author": "Percy Bysshe Shelley",
  "lines": [
   "I met a traveller from an antique land"
  ],
  "linecount": "14"
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
