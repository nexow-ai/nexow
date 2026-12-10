# Packagist

Search PHP Composer packages on Packagist. Official API of packagist.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search packages.

```
GET https://packagist.org/search.json?q={query}&per_page=10
```

- `query` (required) — Search text. e.g. `laravel`

```js
const res = await ctx.data.http({ url: `https://packagist.org/search.json?q=${encodeURIComponent('laravel')}&per_page=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "results": [
  {
   "name": "laravel/framework",
   "description": "The Laravel Framework.",
   "url": "https://packagist.org/packages/laravel/framework",
   "repository": "https://github.com/laravel/framework",
   "downloads": 649805350,
   "favers": 35903
  }
 ],
 "total": 100679,
 "next": "https://packagist.org/search.json?q=laravel&page=2&per_pa…"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
