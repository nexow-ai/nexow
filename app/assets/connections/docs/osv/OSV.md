# OSV

Known vulnerabilities of a software package. Official API of osv.dev.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `package` — Vulnerabilities affecting a package (optionally a version).

```
POST https://api.osv.dev/v1/query
```

- `name` (required) — Package name. e.g. `lodash`
- `ecosystem` (required) — npm, PyPI, Maven, Go, crates.io…. e.g. `npm`

```js
const res = await ctx.data.http({ url: `https://api.osv.dev/v1/query`, method: 'POST', body: {"package":{"name":"lodash","ecosystem":"npm"}} })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "vulns": [
  {
   "id": "GHSA-29mw-wpgm-hmr9",
   "summary": "Regular Expression Denial of Service (ReDoS) in lodash",
   "details": "All versions of package lodash prior to 4.17.21 are vulne…",
   "aliases": [
    "…"
   ],
   "modified": "2025-09-29T21:12:31.102523Z",
   "published": "2022-01-06T20:30:46Z",
   "database_specific": {
    "nvd_published_at": "…",
    "cwe_ids": "…",
    "severity": "…",
    "github_reviewed": "…",
    "github_reviewed_at": "…"
   },
   "references": [
    "…"
   ],
   "affected": [
    "…"
   ],
   "schema_version": "1.9.0",
   "severity": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
