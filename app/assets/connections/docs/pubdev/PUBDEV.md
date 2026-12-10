# pub.dev

Dart and Flutter packages. Official API of pub.dev.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search packages.

```
GET https://pub.dev/api/search?q={query}
```

- `query` (required) — Search text. e.g. `http`

```js
const res = await ctx.data.http({ url: `https://pub.dev/api/search?q=${encodeURIComponent('http')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "packages": [
  {
   "package": "http"
  }
 ],
 "next": "https://pub.dev/api/search?q=http&page=2"
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
