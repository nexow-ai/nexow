# Free Dictionary

English definitions, pronunciation and synonyms. Official API of dictionaryapi.dev.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `define` — Definition of an English word.

```
GET https://api.dictionaryapi.dev/api/v2/entries/en/{word}
```

- `word` (required) — Word. e.g. `resilient`

```js
const res = await ctx.data.http({ url: `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent('resilient')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "word": "resilient",
  "phonetics": [
   {
    "audio": "…",
    "sourceUrl": "…",
    "license": "…"
   }
  ],
  "meanings": [
   {
    "partOfSpeech": "…",
    "definitions": "…",
    "synonyms": "…",
    "antonyms": "…"
   }
  ],
  "license": {
   "name": "CC BY-SA 3.0",
   "url": "https://creativecommons.org/licenses/by-sa/3.0"
  },
  "sourceUrls": [
   "https://en.wiktionary.org/wiki/resilient"
  ]
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
