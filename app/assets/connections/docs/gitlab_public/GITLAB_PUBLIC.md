# GitLab (public)

Search public projects on GitLab.com. Official API of gitlab.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search public projects.

```
GET https://gitlab.com/api/v4/projects?search={query}&order_by=star_count&per_page=10&simple=true
```

- `query` (required) — Search text. e.g. `inkscape`

```js
const res = await ctx.data.http({ url: `https://gitlab.com/api/v4/projects?search=${encodeURIComponent('inkscape')}&order_by=star_count&per_page=10&simple=true`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "id": 3472737,
  "description": "Inkscape vector image editor",
  "name": "inkscape",
  "name_with_namespace": "Inkscape / inkscape",
  "path": "inkscape",
  "path_with_namespace": "inkscape/inkscape",
  "created_at": "2017-06-09T14:16:35.615Z",
  "default_branch": "master",
  "tag_list": [
   "C++"
  ],
  "topics": [
   "C++"
  ],
  "ssh_url_to_repo": "git@gitlab.com:inkscape/inkscape.git",
  "http_url_to_repo": "https://gitlab.com/inkscape/inkscape.git",
  "web_url": "https://gitlab.com/inkscape/inkscape",
  "readme_url": "https://gitlab.com/inkscape/inkscape/-/blob/master/README.md"
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
