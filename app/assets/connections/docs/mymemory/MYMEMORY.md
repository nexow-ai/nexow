# MyMemory

Translation between over 100 languages. Official API of mymemory.translated.net.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `translate` — Translate a short text (pair like es|en).

```
GET https://api.mymemory.translated.net/get?q={text}&langpair={pair}
```

- `text` (required) — Text. e.g. `buenos días`
- `pair` (required) — source|target. e.g. `es|en`

```js
const res = await ctx.data.http({ url: `https://api.mymemory.translated.net/get?q=${encodeURIComponent('buenos días')}&langpair=${encodeURIComponent('es|en')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "responseData": {
  "translatedText": "good morning",
  "match": 0.99
 },
 "quotaFinished": false,
 "mtLangSupported": null,
 "responseDetails": "",
 "responseStatus": 200,
 "responderId": null,
 "exception_code": null,
 "matches": [
  {
   "id": "585581524",
   "segment": "buenos días",
   "translation": "good morning",
   "source": "es-ES",
   "target": "en-GB",
   "quality": 74,
   "reference": null,
   "usage-count": 2,
   "subject": "All",
   "created-by": "Public_Corpora",
   "last-updated-by": "Public_Corpora",
   "create-date": "2024-04-04 07:30:47",
   "last-update-date": "2024-04-04 07:30:47",
   "match": 0.99
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
