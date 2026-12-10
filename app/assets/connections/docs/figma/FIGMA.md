# Figma

Figma files, pages and comments. Official API of figma.com.

**Keyed, read-only.** The user connects their own Figma credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'figma', path, params })` — `path` is the REST path on `https://api.figma.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v1/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `me` — Your user.

```
GET /v1/me
```

```js
const data = await ctx.data.venueGet({ provider: 'figma', path: '/v1/me' })
```

### `files` — Files of a project.

```
GET /v1/projects/{project_id}/files
```

- `project_id` (required) — Project id. e.g. `123456`

```js
const data = await ctx.data.venueGet({ provider: 'figma', path: '/v1/projects/123456/files' })
```

### `file` — Pages and frames of a file.

```
GET /v1/files/{file_key}?depth=2
```

- `file_key` (required) — File key (from its URL). e.g. `FiGmAkEy123`

```js
const data = await ctx.data.venueGet({ provider: 'figma', path: '/v1/files/FiGmAkEy123', params: { depth: '2' } })
```

### `comments` — Comments on a file.

```
GET /v1/files/{file_key}/comments
```

- `file_key` (required) — File key. e.g. `FiGmAkEy123`

```js
const data = await ctx.data.venueGet({ provider: 'figma', path: '/v1/files/FiGmAkEy123/comments' })
```

## Notes

- Credentials: API key. Get them at https://help.figma.com/hc/en-us/articles/8085703771159
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
