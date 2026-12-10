# Al Quran Cloud

Quran verses with translation. Official API of alquran.cloud.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `ayah` — One ayah by surah:verse with an English translation.

```
GET https://api.alquran.cloud/v1/ayah/{reference}/en.asad
```

- `reference` (required) — surah:ayah. e.g. `2:255`

```js
const res = await ctx.data.http({ url: `https://api.alquran.cloud/v1/ayah/${encodeURIComponent('2:255')}/en.asad`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": 200,
 "status": "OK",
 "data": {
  "number": 262,
  "text": "GOD - there is no deity save Him, the Ever-Living, the Se…",
  "edition": {
   "identifier": "en.asad",
   "language": "en",
   "name": "Asad",
   "englishName": "Muhammad Asad",
   "format": "text",
   "type": "translation",
   "direction": "ltr"
  },
  "surah": {
   "number": 2,
   "name": "سُورَةُ البَقَرَةِ",
   "englishName": "Al-Baqara",
   "englishNameTranslation": "The Cow",
   "numberOfAyahs": 286,
   "revelationType": "Medinan"
  },
  "numberInSurah": 255,
  "juz": 3,
  "manzil": 1,
  "page": 42,
  "ruku": 35,
  "hizbQuarter": 17,
  "sajda": false
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
