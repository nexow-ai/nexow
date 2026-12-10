# deps.dev

Versions, licenses and dependencies of packages (npm, PyPI, Maven, Go, Cargo…). Official API of deps.dev.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `package` — Versions of a package.

```
GET https://api.deps.dev/v3/systems/{system}/packages/{name}
```

- `system` (required) — npm, pypi, maven, go, cargo or nuget. e.g. `npm`
- `name` (required) — Package name. e.g. `react`

```js
const res = await ctx.data.http({ url: `https://api.deps.dev/v3/systems/${encodeURIComponent('npm')}/packages/${encodeURIComponent('react')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "packageKey": {
  "system": "NPM",
  "name": "react"
 },
 "versions": [
  {
   "versionKey": {
    "system": "…",
    "name": "…",
    "version": "…"
   },
   "publishedAt": "2021-03-15T16:12:35Z",
   "isDefault": false,
   "isDeprecated": false,
   "deprecatedReason": ""
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
