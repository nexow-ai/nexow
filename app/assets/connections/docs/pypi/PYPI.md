# PyPI

Latest version and summary of a Python package on PyPI. Official API of pypi.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `package` — Latest version and summary of a Python package.

```
GET https://pypi.org/pypi/{name}/json
```

- `name` (required) — Package name. e.g. `fastapi`

```js
const res = await ctx.data.http({ url: `https://pypi.org/pypi/${encodeURIComponent('fastapi')}/json`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "info": {
  "author": null,
  "author_email": "Sebastián Ramírez <tiangolo@gmail.com>",
  "bugtrack_url": null,
  "classifiers": [
   "Development Status :: 4 - Beta"
  ],
  "description": "<p align=\"center\">\n  <a href=\"https://fastapi.tiangolo.co…",
  "description_content_type": "text/markdown",
  "docs_url": null,
  "download_url": null,
  "downloads": {
   "last_day": -1,
   "last_month": -1,
   "last_week": -1
  },
  "dynamic": null,
  "home_page": null,
  "keywords": null,
  "license": null,
  "license_expression": "MIT"
 },
 "last_serial": 44807518,
 "ownership": {
  "organization": null,
  "roles": [
   {
    "role": "…",
    "user": "…"
   }
  ]
 },
 "releases": {
  "0.1.0": [
   {
    "comment_text": "…",
    "core-metadata": "…",
    "digests": "…",
    "downloads": "…",
    "filename": "…",
    "has_sig": "…",
    "md5_digest": "…",
    "packagetype": "…",
    "python_v
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
