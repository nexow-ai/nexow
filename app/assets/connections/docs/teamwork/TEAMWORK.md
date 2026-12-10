# Teamwork.com

Teamwork.com projects and tasks. Official API of teamwork.com.

**Keyed, read-only.** The user connects their own Teamwork.com credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'teamwork', path, params })` — `path` is the REST path on `https://<account>.teamwork.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/projects/`…. Anything else is refused by the proxy (no writes).
`{account}` in a path is filled with the connection's site (xxx.teamwork.com) by the server — keep it literal.

## Endpoints

### `projects` — Projects.

```
GET /projects/api/v3/projects.json
```

```js
const data = await ctx.data.venueGet({ provider: 'teamwork', path: '/projects/api/v3/projects.json' })
```

### `tasks` — Tasks.

```
GET /projects/api/v3/tasks.json?pageSize=50
```

```js
const data = await ctx.data.venueGet({ provider: 'teamwork', path: '/projects/api/v3/tasks.json', params: { pageSize: '50' } })
```

## Notes

- Credentials: Site (xxx.teamwork.com) + API key. Get them at https://support.teamwork.com/projects/using-teamwork/locating-your-api-key
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
