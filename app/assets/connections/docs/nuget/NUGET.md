# NuGet

Search .NET packages on NuGet. Official API of nuget.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search packages.

```
GET https://azuresearch-usnc.nuget.org/query?q={query}&take=10
```

- `query` (required) — Search text. e.g. `serilog`

```js
const res = await ctx.data.http({ url: `https://azuresearch-usnc.nuget.org/query?q=${encodeURIComponent('serilog')}&take=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "@context": {
  "@vocab": "http://schema.nuget.org/schema#",
  "@base": "https://api.nuget.org/v3/registration5-semver1/"
 },
 "totalHits": 2429,
 "data": [
  {
   "@id": "https://api.nuget.org/v3/registration5-semver1/serilog/in…",
   "@type": "Package",
   "registration": "https://api.nuget.org/v3/registration5-semver1/serilog/in…",
   "id": "Serilog",
   "version": "4.4.2",
   "description": "Simple .NET logging with fully-structured events",
   "summary": "",
   "title": "Serilog",
   "iconUrl": "https://api.nuget.org/v3-flatcontainer/serilog/4.4.2/icon",
   "licenseUrl": "https://www.nuget.org/packages/Serilog/4.4.2/license",
   "projectUrl": "https://serilog.net/",
   "tags": [
    "…"
   ],
   "authors": [
    "…"
   ],
   "owners": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
