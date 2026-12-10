# npm

Search JavaScript packages on npm. Official API of npmjs.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search npm packages (name, version, description).

```
GET https://registry.npmjs.org/-/v1/search?text={query}&size=8
```

- `query` (required) — Search text. e.g. `date picker`

```js
const res = await ctx.data.http({ url: `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent('date picker')}&size=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "objects": [
  {
   "downloads": {
    "monthly": "…",
    "weekly": "…"
   },
   "dependents": "5561",
   "updated": "2026-12-09T21:03:20.503Z",
   "searchScore": 733.94666,
   "package": {
    "name": "…",
    "keywords": "…",
    "version": "…",
    "description": "…",
    "sanitized_name": "…",
    "publisher": "…",
    "maintainers": "…",
    "license": "…",
    "date": "…",
    "links": "…"
   },
   "score": {
    "final": "…",
    "detail": "…"
   },
   "flags": {
    "insecure": "…"
   }
  }
 ],
 "total": 113632,
 "time": "2026-12-10T11:07:34.175Z"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
