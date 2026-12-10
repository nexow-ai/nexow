# Wiktionary

Word definitions in many languages. Official API of wiktionary.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `define` — Definitions of an English-language Wiktionary entry, grouped by language.

```
GET https://en.wiktionary.org/api/rest_v1/page/definition/{word}
```

- `word` (required) — The word. e.g. `serendipity`

```js
const res = await ctx.data.http({ url: `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent('serendipity')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "en": [
  {
   "partOfSpeech": "Noun",
   "language": "English",
   "definitions": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
