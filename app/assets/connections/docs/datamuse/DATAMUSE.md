# Datamuse

Synonyms, rhymes and related words. Official API of datamuse.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `similar` — Words with a similar meaning (English).

```
GET https://api.datamuse.com/words?ml={word}&max=15
```

- `word` (required) — Word. e.g. `happy`

```js
const res = await ctx.data.http({ url: `https://api.datamuse.com/words?ml=${encodeURIComponent('happy')}&max=15`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "word": "blessed",
  "score": 51426,
  "tags": [
   "syn"
  ]
 }
]
```

### `rhymes` — Words that rhyme (English).

```
GET https://api.datamuse.com/words?rel_rhy={word}&max=15
```

- `word` (required) — Word. e.g. `night`

```js
const res = await ctx.data.http({ url: `https://api.datamuse.com/words?rel_rhy=${encodeURIComponent('night')}&max=15`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "word": "insight",
  "score": 70044,
  "numSyllables": 2
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
