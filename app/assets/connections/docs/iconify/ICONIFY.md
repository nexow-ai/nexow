# Iconify

200,000+ open icons, official brand logos included. Official API of iconify.design.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search icons.

```
GET https://api.iconify.design/search?query={query}&limit=32
```

- `query` (required) — Search text. e.g. `warehouse`

```js
const res = await ctx.data.http({ url: `https://api.iconify.design/search?query=${encodeURIComponent('warehouse')}&limit=32`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "icons": [
  "material-symbols:warehouse"
 ],
 "total": 32,
 "limit": 32,
 "start": 0,
 "collections": {
  "material-symbols": {
   "name": "Material Symbols",
   "total": 15816,
   "author": {
    "name": "…",
    "url": "…"
   },
   "license": {
    "title": "…",
    "spdx": "…",
    "url": "…"
   },
   "samples": [
    "…"
   ],
   "height": 24,
   "category": "Material",
   "tags": [
    "…"
   ],
   "palette": false
  },
  "material-symbols-light": {
   "name": "Material Symbols Light",
   "total": 15881,
   "author": {
    "name": "…",
    "url": "…"
   },
   "license": {
    "title": "…",
    "spdx": "…",
    "url": "…"
   },
   "samples": [
    "…"
   ],
   "height": 24,
   "category": "Material",
   "tags": [
    "…"
   ],
   "palette": false
  },
  "ic": {
   "name": "Google Material Icons",
   "total": 10955,
   "version": "1.0.32",
   "author": {
    "name": "…",
    "url"
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
