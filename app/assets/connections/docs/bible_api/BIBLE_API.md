# Bible API

Bible verses by reference. Official API of bible-api.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `verse` — Text of a Bible passage, e.g. "john 3:16".

```
GET https://bible-api.com/{reference}
```

- `reference` (required) — Book chapter:verse. e.g. `john 3:16`

```js
const res = await ctx.data.http({ url: `https://bible-api.com/${encodeURIComponent('john 3:16')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "reference": "John 3:16",
 "verses": [
  {
   "book_id": "JHN",
   "book_name": "John",
   "chapter": 3,
   "verse": 16,
   "text": "For God so loved the world, that he gave his one and only…"
  }
 ],
 "text": "For God so loved the world, that he gave his one and only…",
 "translation_id": "web",
 "translation_name": "World English Bible",
 "translation_note": "Public Domain"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
