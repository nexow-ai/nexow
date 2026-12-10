# Openverse

Over 800 million openly licensed images. Official API of openverse.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `images` — Openly licensed images (url, creator, license).

```
GET https://api.openverse.org/v1/images/?q={query}&page_size=8
```

- `query` (required) — Search text. e.g. `lighthouse`

```js
const res = await ctx.data.http({ url: `https://api.openverse.org/v1/images/?q=${encodeURIComponent('lighthouse')}&page_size=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "result_count": 240,
 "page_count": 30,
 "page_size": 8,
 "page": 1,
 "results": [
  {
   "id": "ca2f84d6-b8e1-42d5-b269-2ea488282840",
   "title": "Wollongong Breakwater Lighthouse",
   "indexed_on": "2020-04-17T06:40:21.338837Z",
   "foreign_landing_url": "https://www.flickr.com/photos/53368913@N05/6038356446",
   "url": "https://live.staticflickr.com/6149/6038356446_164f13867f_…",
   "creator": "Pandora's Perspective",
   "creator_url": "https://www.flickr.com/photos/53368913@N05",
   "license": "by-nc-sa",
   "license_version": "2.0",
   "license_url": "https://creativecommons.org/licenses/by-nc-sa/2.0/",
   "provider": "flickr",
   "source": "flickr",
   "category": null,
   "filesize": null
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
