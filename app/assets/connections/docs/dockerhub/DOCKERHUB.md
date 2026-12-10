# Docker Hub

Docker Hub container images. Official API of hub.docker.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search images.

```
GET https://hub.docker.com/v2/search/repositories/?query={query}&page_size=10
```

- `query` (required) — Search text. e.g. `postgres`

```js
const res = await ctx.data.http({ url: `https://hub.docker.com/v2/search/repositories/?query=${encodeURIComponent('postgres')}&page_size=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "count": 53778,
 "next": "https://hub.docker.com/v2/search/repositories/?page=2&pag…",
 "previous": "",
 "results": [
  {
   "repo_name": "postgres",
   "short_description": "The PostgreSQL object-relational database system provides…",
   "star_count": 15069,
   "pull_count": 13051254118,
   "repo_owner": "",
   "is_automated": false,
   "is_official": true
  }
 ]
}
```

### `tags` — Latest tags of an official image.

```
GET https://hub.docker.com/v2/repositories/library/{image}/tags?page_size=10
```

- `image` (required) — Official image name. e.g. `node`

```js
const res = await ctx.data.http({ url: `https://hub.docker.com/v2/repositories/library/${encodeURIComponent('node')}/tags?page_size=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "count": 9427,
 "next": "https://hub.docker.com/v2/repositories/library/node/tags?…",
 "previous": null,
 "results": [
  {
   "creator": 1156886,
   "id": 1194513129,
   "images": [
    "…"
   ],
   "last_updated": "2026-12-09T21:37:14.206151Z",
   "last_updater": 1156886,
   "last_updater_username": "doijanky",
   "name": "jod-alpine3.24",
   "repository": 21176,
   "full_size": 61519755,
   "v2": true,
   "tag_status": "active",
   "tag_last_pulled": "2026-12-10T11:03:21.974031445Z",
   "tag_last_pushed": "2026-12-09T21:37:14.206151Z",
   "media_type": "application/vnd.oci.image.index.v1+json"
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
