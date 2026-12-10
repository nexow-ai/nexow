# REST Countries

Capital, population, currency and languages of every country. Official API of restcountries.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `country` — Country facts by name.

```
GET https://restcountries.com/v3.1/name/{name}?fields=name,capital,population,currencies,languages,region,area,timezones,flags
```

- `name` (required) — Country name in English. e.g. `spain`

```js
const res = await ctx.data.http({ url: `https://restcountries.com/v3.1/name/${encodeURIComponent('spain')}?fields=name,capital,population,currencies,languages,region,area,timezones,flags`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "success": false,
 "data": null,
 "errors": [
  {
   "message": "This API version has been deprecated. Please visit https:…",
   "code": "countries.version_deprecated"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
