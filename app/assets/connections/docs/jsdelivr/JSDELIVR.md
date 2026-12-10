# jsDelivr

Package versions and downloads on the CDN. Official API of jsdelivr.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `package` — Versions of an npm package on jsDelivr.

```
GET https://data.jsdelivr.com/v1/packages/npm/{name}
```

- `name` (required) — Package. e.g. `vue`

```js
const res = await ctx.data.http({ url: `https://data.jsdelivr.com/v1/packages/npm/${encodeURIComponent('vue')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "type": "npm",
 "name": "vue",
 "tags": {
  "csp": "1.0.28-csp",
  "legacy": "2.7.16",
  "v2-latest": "2.7.16",
  "alpha": "3.6.0-alpha.7",
  "beta": "3.6.0-beta.17",
  "rc": "3.6.0-rc.18",
  "latest": "3.5.47"
 },
 "versions": [
  {
   "version": "3.6.0-rc.18",
   "links": {
    "self": "…",
    "entrypoints": "…",
    "stats": "…"
   }
  }
 ],
 "links": {
  "stats": "https://data.jsdelivr.com/v1/stats/packages/npm/vue"
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
