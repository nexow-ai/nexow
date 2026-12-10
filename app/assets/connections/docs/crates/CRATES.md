# crates.io

Search Rust packages (crates) on crates.io. Official API of crates.io.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Rust crates.

```
GET https://crates.io/api/v1/crates?q={query}&per_page=8
```

- `query` (required) — Search text. e.g. `serde`

```js
const res = await ctx.data.http({ url: `https://crates.io/api/v1/crates?q=${encodeURIComponent('serde')}&per_page=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "crates": [
  {
   "id": "serde",
   "name": "serde",
   "updated_at": "2026-12-08T22:29:31.624491Z",
   "versions": null,
   "keywords": null,
   "categories": null,
   "badges": [],
   "created_at": "2014-12-05T20:20:39.487502Z",
   "downloads": 1892669034,
   "recent_downloads": 510797626,
   "default_version": "1.0.230",
   "num_versions": 317,
   "yanked": false,
   "max_version": "1.0.230"
  }
 ],
 "meta": {
  "total": 27967,
  "next_page": "?q=serde&per_page=8&seek=W2ZhbHNlLDQuNzAwMDAwMyw3OTQ1OTA1…",
  "prev_page": null
 }
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
