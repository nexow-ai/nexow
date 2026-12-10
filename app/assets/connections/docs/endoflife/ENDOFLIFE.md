# endoflife.date

Until when each version of a product is supported. Official API of endoflife.date.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `product` — Release cycles and end-of-life dates of a product (e.g. nodejs, python, windows).

```
GET https://endoflife.date/api/{product}.json
```

- `product` (required) — Product id. e.g. `nodejs`

```js
const res = await ctx.data.http({ url: `https://endoflife.date/api/${encodeURIComponent('nodejs')}.json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "cycle": "26",
  "releaseDate": "2026-05-05",
  "lts": "2026-10-28",
  "eol": "2029-04-30",
  "latest": "26.15.0",
  "latestReleaseDate": "2026-12-09",
  "support": "2027-10-27",
  "extendedSupport": false
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
