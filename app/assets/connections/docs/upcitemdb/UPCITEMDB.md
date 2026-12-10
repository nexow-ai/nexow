# UPCitemdb

Identify products by barcode (UPC/EAN) or search by name. Official API of upcitemdb.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `barcode` — Product by barcode (title, brand, images, offers).

```
GET https://api.upcitemdb.com/prod/trial/lookup?upc={code}
```

- `code` (required) — Barcode. e.g. `885909950805`

```js
const res = await ctx.data.http({ url: `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent('885909950805')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": "OK",
 "total": 1,
 "offset": 0,
 "items": [
  {
   "ean": "0885909950805",
   "title": "Apple iPhone 6, Space Gray, 64 GB (T-Mobile)",
   "description": "Display   Retina HD display 1334-by-750-pixel resolution …",
   "upc": "885909950805",
   "brand": "Apple",
   "model": "MG5A2LL/A",
   "color": "Space Gray",
   "size": "64GB",
   "dimension": "",
   "weight": "",
   "category": "Electronics > Communications > Telephony > Mobile Phones …",
   "currency": "",
   "lowest_recorded_price": 3.79,
   "highest_recorded_price": 8500
  }
 ]
}
```

### `search` — Search products by name.

```
GET https://api.upcitemdb.com/prod/trial/search?s={query}&match_mode=0&type=product
```

- `query` (required) — Search text. e.g. `iphone 15`

```js
const res = await ctx.data.http({ url: `https://api.upcitemdb.com/prod/trial/search?s=${encodeURIComponent('iphone 15')}&match_mode=0&type=product`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "code": "OK",
 "total": 341588,
 "offset": 5,
 "items": [
  {
   "ean": "0388240444915",
   "title": "for iPhone 15 Case  iPhone 15 Phone Case with Built in Ki…",
   "description": "Case is only compatible with iPhone 15 (6.1-inch) Perfect…",
   "upc": "388240444915",
   "brand": "YEYKX",
   "model": "For iPhone 15",
   "color": "Red",
   "size": "",
   "dimension": "",
   "weight": "",
   "category": "",
   "currency": "",
   "lowest_recorded_price": 12.99,
   "highest_recorded_price": 12.99
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
