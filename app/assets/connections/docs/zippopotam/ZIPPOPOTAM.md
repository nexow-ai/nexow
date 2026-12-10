# Zippopotam.us

Places of a postal code in 60 countries. Official API of zippopotam.us.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `postal_code` — Places of a postal code.

```
GET https://api.zippopotam.us/{country}/{code}
```

- `country` (required) — Country code. e.g. `es`
- `code` (required) — Postal code. e.g. `28013`

```js
const res = await ctx.data.http({ url: `https://api.zippopotam.us/${encodeURIComponent('es')}/${encodeURIComponent('28013')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "country": "Spain",
 "country abbreviation": "ES",
 "post code": "28013",
 "places": [
  {
   "place name": "Madrid",
   "longitude": "-3.7041",
   "latitude": "40.4192",
   "state": "Madrid",
   "state abbreviation": "M"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
