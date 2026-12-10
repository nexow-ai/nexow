# cdnjs

JavaScript and CSS libraries served by cdnjs. Official API of cdnjs.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search libraries.

```
GET https://api.cdnjs.com/libraries?search={query}&fields=version,description&limit=10
```

- `query` (required) — Search text. e.g. `chart`

```js
const res = await ctx.data.http({ url: `https://api.cdnjs.com/libraries?search=${encodeURIComponent('chart')}&fields=version,description&limit=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "results": [
  {
   "name": "mermaid",
   "latest": "https://cdnjs.cloudflare.com/ajax/libs/mermaid/12.4.1/mer…",
   "version": "12.4.1",
   "description": "Markdownish syntax for generating flowcharts, sequence di…"
  }
 ],
 "total": 10,
 "available": 178
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
